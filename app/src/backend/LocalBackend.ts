// LocalBackend: the REAL migration SQL running in the browser on PGlite (Postgres in WASM),
// with the same Supabase stand-ins the database tests use (supabase/tests/supabase-stubs.sql),
// two built-in users (David, Pau) and a user switcher. Every call runs in a transaction as
// the `authenticated` role with the JWT subject set, exactly like PostgREST does, so RLS,
// triggers, guards and the audit log behave as in production.
//
// Persistence: IndexedDB (`idb://presupuesto-local`) in the browser, memory in tests.
// Migrations are applied in file order and remembered in local_meta.applied_migrations,
// so a migration added later is applied on the next load. The seed runs once.
// One browser tab at a time: PGlite's IndexedDB storage is not shared between tabs.
import {
  BackendError,
  BudgetKeys,
  type BaseExpensePatch,
  type ExpensePatch,
  type ExtraIncomePatch,
  type MonthPatch,
  type User
} from "#domain/Budget"
import { PGlite, type Transaction } from "@electric-sql/pglite"
import { Context, Effect, Layer, Option, PubSub, Stream, SubscriptionRef } from "effect"
import { Reactivity } from "effect/reactivity"
import { type AssistantEndpoint, complete } from "#assistant/model"
import { assistantSettingsColumns, toAssistantConversation, toAssistantMemory, toAssistantStatus } from "./assistantRows.ts"
import { Backend, type BackendShape, type ChangeNotice } from "./Backend.ts"
import {
  type Row,
  toBackendError,
  toBaseExpense,
  toBaseImpact,
  toBaseUpdateCount,
  toColumns,
  expenseEditColumns,
  toComparisonRow,
  toExpense,
  toExtraBalance,
  toExtraIncome,
  toHistoryEntry,
  toMonthListItem,
  toMonthSummary,
  toPayPeriod
} from "./rows.ts"
import {
  addToListParams,
  createListParams,
  finishListParams,
  groceryColumns,
  toExpenseLists,
  toFinishTarget,
  toPayPeriodChoice,
  toProductSuggestion,
  toGroceryStore,
  toStoreSpending,
  toShoppingList,
  toShoppingListDetail,
  toShoppingOverview,
  toUsualList
} from "./groceryRows.ts"
import { noteColumns, noteEditColumns, toNote, toNoteBoard } from "./noteRows.ts"
import { exposeInspector } from "./inspector.ts"
import type { SqlSources } from "./sql.ts"

/** The two household members of local mode. Ids match supabase/tests/harness.mjs. */
export const LOCAL_USERS = [
  { id: "00000000-0000-4000-8000-00000000da71", name: "David", email: "david@local.test" },
  { id: "00000000-0000-4000-8000-0000000000a0", name: "Pau", email: "pau@local.test" }
] as const

export interface KeyStore {
  readonly get: (key: string) => string | null
  readonly set: (key: string, value: string | null) => void
}

export const memoryKeyStore = (): KeyStore => {
  const map = new Map<string, string>()
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => (value === null ? map.delete(key) : map.set(key, value), undefined)
  }
}

export const localStorageKeyStore: KeyStore = {
  get: (key) => globalThis.localStorage?.getItem(key) ?? null,
  set: (key, value) =>
    value === null ? globalThis.localStorage?.removeItem(key) : globalThis.localStorage?.setItem(key, value)
}

export interface LocalBackendOptions {
  readonly sql: SqlSources
  /** PGlite data dir: "idb://name" in the browser, undefined for memory. */
  readonly dataDir?: string | undefined
  /** Where the signed-in local user id is kept. */
  readonly keyStore?: KeyStore | undefined
  /** Clock for paid_at / closed_at / deleted_at (tests can fix it). */
  readonly now?: (() => Date) | undefined
  /**
   * Browser local mode only: put a small inspection hook on `window.__presupuestoLocal`
   * (see LocalInspector) so the e2e tests can read database state and call Backend methods.
   */
  readonly exposeInspector?: boolean | undefined
  /**
   * Where model calls go. The demo has no assistant function, so this is normally undefined
   * and the assistant says it is not connected; the e2e tests point it at a scripted server.
   */
  readonly assistantEndpoint?: AssistantEndpoint | undefined
}

/**
 * `window.__presupuestoLocal` in local mode (never in Supabase mode). Used by the e2e tests
 * to assert on database state behind the screen:
 *   - `sql(query, params)`: runs SQL as the database owner and returns the rows (read state;
 *     a write here bypasses the app, which is how a test simulates "someone else changed it").
 *   - `call(method, ...args)`: runs a Backend method as the signed-in user, like the app does
 *     (the app refreshes).
 * The data is the local demo database in this browser only; it exposes nothing remote.
 */
export interface LocalInspector {
  readonly sql: (query: string, params?: ReadonlyArray<unknown>) => Promise<ReadonlyArray<Record<string, unknown>>>
  readonly call: (method: string, ...args: ReadonlyArray<unknown>) => Promise<unknown>
  /**
   * A Backend method run as ANOTHER local user (by name, "David" / "Pau") without switching the
   * signed-in user and without the app's own refresh: the open screens hear about it only
   * through the local realtime path (the NOTIFY on public.changes), as with a write made on
   * the other person's phone. Used to prove live updates end to end.
   */
  readonly callAs: (userName: string, method: string, ...args: ReadonlyArray<unknown>) => Promise<unknown>
  /**
   * Waits until everything written so far is in IndexedDB (the database runs with relaxed
   * durability, so a reload right after a write can otherwise lose it). For tests that reload.
   */
  readonly persist: () => Promise<void>
}

const USER_KEY = "presupuesto.localUser"

const SETUP_META = `
  create schema if not exists local_meta;
  create table if not exists local_meta.applied_migrations (name text primary key, applied_at timestamptz not null default now());
  create table if not exists local_meta.flags (name text primary key);
`

/**
 * Local stand-in for Supabase Realtime (which streams inserts into public.changes, see
 * migration 20261201000900_realtime.sql): an AFTER INSERT trigger on public.changes that
 * NOTIFYs the new row's id, table, month and author. Installed by LocalBackend only (this is
 * not a migration: Supabase has the real thing). A session can opt out with the
 * transaction-local setting presupuesto.quiet = 'on' (the inspector's raw sql does, so tests
 * can still simulate a change the screen has NOT heard about yet).
 */
export const LOCAL_REALTIME_CHANNEL = "presupuesto_changes"
const SETUP_REALTIME = `
  create or replace function local_meta.notify_change() returns trigger
  language plpgsql security definer set search_path = '' as $$
  begin
    if coalesce(current_setting('presupuesto.quiet', true), '') <> 'on' then
      perform pg_notify('${LOCAL_REALTIME_CHANNEL}', json_build_object(
        'id', new.id, 'table_name', new.table_name, 'month_id', new.month_id, 'changed_by', new.changed_by)::text);
    end if;
    return null;
  end $$;
  drop trigger if exists zz_local_realtime on public.changes;
  create trigger zz_local_realtime after insert on public.changes
    for each row execute function local_meta.notify_change();

  -- The grocery tables are not in public.changes: Supabase publishes them themselves, so here
  -- each statement on them says which table and who (no history row, so no id).
  create or replace function local_meta.notify_grocery() returns trigger
  language plpgsql security definer set search_path = '' as $$
  begin
    if coalesce(current_setting('presupuesto.quiet', true), '') <> 'on' then
      perform pg_notify('${LOCAL_REALTIME_CHANNEL}', json_build_object('table_name', tg_table_name, 'changed_by', auth.uid())::text);
    end if;
    return null;
  end $$;
  do $$
  declare t text;
  begin
    foreach t in array array['grocery_items', 'grocery_trips', 'grocery_trip_items'] loop
      if to_regclass('public.' || t) is not null then
        execute format('drop trigger if exists zz_local_realtime on public.%I', t);
        execute format('create trigger zz_local_realtime after insert or update on public.%I for each statement execute function local_meta.notify_grocery()', t);
      end if;
    end loop;
  end $$;
`

/** Who a Backend call acts as, when it is not the signed-in user (inspector `callAs`). */
const ActingUser = Context.Reference<Option.Option<User>>("budget/LocalBackend/ActingUser", {
  defaultValue: () => Option.none()
})

/** Opens (and if needed creates / migrates) the local database. */
export const openLocalDatabase = async (options: Pick<LocalBackendOptions, "sql" | "dataDir">): Promise<PGlite> => {
  const db = options.dataDir === undefined ? new PGlite() : new PGlite(options.dataDir, { relaxedDurability: true })
  await db.waitReady
  const hasAuth = await db.query<{ ok: boolean }>(`select to_regnamespace('auth') is not null as ok`)
  if (hasAuth.rows[0]?.ok !== true) {
    await db.exec(options.sql.stubs)
  }
  await db.exec(SETUP_META)
  const applied = new Set(
    (await db.query<{ name: string }>("select name from local_meta.applied_migrations")).rows.map((r) => r.name)
  )
  for (const migration of options.sql.migrations) {
    if (applied.has(migration.name)) continue
    await db.transaction(async (tx) => {
      try {
        await tx.exec(migration.sql)
      } catch (e) {
        throw new Error(`migration ${migration.name} failed: ${(e as Error).message}`)
      }
      await tx.query("insert into local_meta.applied_migrations (name) values ($1)", [migration.name])
    })
  }
  const seeded = await db.query("select 1 from local_meta.flags where name = 'seeded'")
  if (seeded.rows.length === 0) {
    await db.transaction(async (tx) => {
      await tx.exec(options.sql.seed)
      // Local household: allowlisted, then created as auth users (the trigger makes the profiles).
      for (const u of LOCAL_USERS) {
        await tx.query("insert into public.allowed_emails (email, name) values ($1, $2) on conflict do nothing", [u.email, u.name])
        await tx.query(
          "insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3) on conflict do nothing",
          [u.id, u.email, JSON.stringify({ name: u.name })]
        )
      }
      await tx.query("insert into local_meta.flags (name) values ('seeded')")
    })
  }
  await db.exec(SETUP_REALTIME)
  return db
}

type Tx = Transaction

const json = async (tx: Tx, sql: string, params: ReadonlyArray<unknown> = []): Promise<ReadonlyArray<Row>> =>
  (await tx.query<{ j: Row }>(sql, params as Array<unknown>)).rows.map((r) => r.j)

const jsonOne = async (tx: Tx, sql: string, params: ReadonlyArray<unknown> = []): Promise<Row> => {
  const rows = await json(tx, sql, params)
  const first = rows[0]
  if (first === undefined) throw new BackendError({ reason: "not_found", message: "row not found" })
  return first
}

const scalar = async <A>(tx: Tx, sql: string, params: ReadonlyArray<unknown> = []): Promise<A> => {
  const r = await tx.query<{ v: A }>(sql, params as Array<unknown>)
  return r.rows[0]?.v as A
}

/** select public.<fn>(name => value, ...): the same parameters by name PostgREST gets. */
const STORES_OF_LIST = "select to_jsonb(s) as j from public.grocery_trip_by_store s where s.trip_id = $1"

const callByName = <A = unknown>(tx: Tx, fn: string, params: Record<string, unknown>): Promise<A> =>
  scalar<A>(tx, `select public.${fn}(${Object.keys(params).map((k, i) => `${k} => $${i + 1}`).join(", ")}) as v`, Object.values(params))

/** update <table> set <patch> where id = $1 returning id; fails not_found when RLS hides the row. */
const updateById = async (tx: Tx, table: string, id: string, columns: Record<string, unknown>, extraWhere = "") => {
  const entries = Object.entries(columns)
  if (entries.length === 0) return
  const set = entries.map(([column], i) => `"${column}" = $${i + 2}`).join(", ")
  const r = await tx.query(
    `update public.${table} set ${set} where id = $1 ${extraWhere} returning id`,
    [id, ...entries.map(([, v]) => v)]
  )
  if (r.rows.length === 0) throw new BackendError({ reason: "not_found", message: `${table} ${id} not found` })
}

export const makeLocalBackend = (db: PGlite, options: LocalBackendOptions) =>
  Effect.gen(function*() {
    const reactivity = yield* Reactivity.Reactivity
    const keyStore = options.keyStore ?? memoryKeyStore()
    const now = options.now ?? (() => new Date())
    const changesHub = yield* PubSub.unbounded<ChangeNotice>()

    const readUser = async (id: string | null): Promise<Option.Option<User>> => {
      if (id === null) return Option.none()
      const r = await db.query<{ id: string; name: string; email: string | null }>(
        "select p.id, p.name, u.email from public.profiles p join auth.users u on u.id = p.id where p.id = $1",
        [id]
      )
      const row = r.rows[0]
      return row === undefined ? Option.none() : Option.some({ id: row.id, name: row.name, email: row.email })
    }

    const initialUser = yield* Effect.promise(() => readUser(keyStore.get(USER_KEY)))
    const userRef = yield* SubscriptionRef.make<Option.Option<User>>(initialUser)

    const promise = <A>(f: () => Promise<A>): Effect.Effect<A, BackendError> =>
      Effect.tryPromise({ try: f, catch: toBackendError })

    /** Runs fn in a transaction as the signed-in user (role authenticated + JWT subject). */
    const asUser = <A>(fn: (tx: Tx) => Promise<A>): Effect.Effect<A, BackendError> =>
      Effect.flatMap(
        Effect.flatMap(ActingUser.useSync((u) => u), (acting) => Option.isSome(acting) ? Effect.succeed(acting) : SubscriptionRef.get(userRef)),
        (user) =>
        Option.isNone(user)
          ? Effect.fail(new BackendError({ reason: "auth", message: "not signed in" }))
          : promise(() =>
            db.transaction(async (tx) => {
              await tx.exec("set local role authenticated")
              await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user.value.id])
              return fn(tx)
            })
          ))

    const notify = (notice: ChangeNotice) =>
      Effect.andThen(PubSub.publish(changesHub, notice), reactivity.invalidate(BudgetKeys))

    /**
     * A write: runs as the user, then tells every query and listener. A write made as another
     * user (inspector callAs) is announced only by the realtime NOTIFY, like a remote one.
     */
    const write = <A>(table: string, fn: (tx: Tx) => Promise<A>): Effect.Effect<A, BackendError> =>
      Effect.tap(asUser(fn), () =>
        Effect.flatMap(ActingUser.useSync((u) => u), (acting) => Option.isSome(acting) ? Effect.void : notify({ source: "self", table })))

    // Local realtime: every insert into public.changes NOTIFYs (SETUP_REALTIME). A change by
    // someone other than the signed-in user is a remote change: refresh and tell listeners.
    // The signed-in user's own writes were already announced by `write`.
    const onNotify = (payload: string) => {
      let row: { id?: unknown; table_name?: unknown; month_id?: unknown; changed_by?: unknown }
      try {
        row = JSON.parse(payload)
      } catch {
        return
      }
      Effect.runFork(Effect.gen(function*() {
        const me = yield* SubscriptionRef.get(userRef)
        const changedBy = typeof row.changed_by === "string" ? row.changed_by : null
        if (Option.isSome(me) && changedBy === me.value.id) return
        yield* notify({
          source: "remote",
          table: typeof row.table_name === "string" ? row.table_name : undefined,
          monthId: typeof row.month_id === "string" ? row.month_id : null,
          // A grocery change has no history row: refresh, with nothing to announce.
          changeId: row.id === undefined || row.id === null ? undefined : Number(row.id),
          changedBy
        })
      }))
    }
    // Lives as long as the database (closed with the Layer's scope, which drops the listener).
    yield* Effect.promise(() => db.listen(LOCAL_REALTIME_CHANNEL, onNotify))

    const nowIso = () => now().toISOString()

    const monthSummary = (tx: Tx, monthId: string) =>
      jsonOne(tx, "select to_jsonb(s) as j from public.month_summary s where s.month_id = $1", [monthId])
        .then(toMonthSummary)
    const payPeriods = (tx: Tx, monthId: string) =>
      json(tx, "select to_jsonb(p) as j from public.pay_period_summary p where p.month_id = $1 order by p.sort_order", [monthId])
        .then((rows) => rows.map(toPayPeriod))
    const expenses = (tx: Tx, monthId: string, includeDeleted: boolean) =>
      json(
        tx,
        `select to_jsonb(e) as j from public.month_expenses e
         where e.month_id = $1 ${includeDeleted ? "" : "and e.deleted_at is null"}
         order by e.slot desc, e.sort_order, e.created_at`,
        [monthId]
      ).then((rows) => rows.map(toExpense))
    const extraBalance = (tx: Tx, monthId: string) =>
      jsonOne(tx, "select to_jsonb(b) as j from public.extra_balance b where b.month_id = $1", [monthId])
        .then(toExtraBalance)
    const historySummary = async (tx: Tx, monthId: string) => {
      const r = await tx.query<{ n: number; d: number; changed_at: string | null; changed_by_name: string | null }>(
        `select (select count(*)::int from public.change_history where month_id = $1 and in_overview) as n,
                (select count(*)::int from public.expenses where month_id = $1 and deleted_at is not null)
                  + (select count(*)::int from public.extra_income where month_id = $1 and deleted_at is not null)
                  + (select count(*)::int from public.notes where month_id = $1 and deleted_at is not null) as d,
                to_jsonb(h.changed_at) #>> '{}' as changed_at, h.changed_by_name
         from (select 1) one
         left join lateral (
           select changed_at, changed_by_name from public.change_history
           where month_id = $1 and in_overview order by changed_at desc, id desc limit 1) h on true`,
        [monthId]
      )
      const row = r.rows[0]
      return {
        count: Number(row?.n ?? 0),
        deletedCount: Number(row?.d ?? 0),
        lastChangedAt: row?.changed_at ?? null,
        lastChangedByName: row?.changed_by_name ?? null
      }
    }

    const service: BackendShape = {
      mode: "local",

      // ---- auth ----
      currentUser: SubscriptionRef.get(userRef),
      authChanges: SubscriptionRef.changes(userRef),
      localUsers: promise(async () => {
        const r = await db.query<{ id: string; name: string; email: string | null }>(
          "select p.id, p.name, u.email from public.profiles p join auth.users u on u.id = p.id order by p.name"
        )
        return r.rows.map((u) => ({ id: u.id, name: u.name, email: u.email }))
      }),
      signInAs: (userId) =>
        Effect.gen(function*() {
          const user = yield* promise(() => readUser(userId))
          if (Option.isNone(user)) {
            return yield* Effect.fail(new BackendError({ reason: "auth", message: `no local user ${userId}` }))
          }
          keyStore.set(USER_KEY, userId)
          yield* SubscriptionRef.set(userRef, user)
          yield* reactivity.invalidate(BudgetKeys)
          return user.value
        }),
      sendMagicLink: () =>
        Effect.fail(new BackendError({ reason: "unsupported", message: "magic links need Supabase" })),
      verifyEmailCode: () =>
        Effect.fail(new BackendError({ reason: "unsupported", message: "email codes need Supabase" })),
      signInWithPassword: () =>
        Effect.fail(new BackendError({ reason: "unsupported", message: "passwords need Supabase" })),
      setPassword: () =>
        Effect.fail(new BackendError({ reason: "unsupported", message: "passwords need Supabase" })),
      hasPassword: Effect.succeed(true),
      signOut: Effect.gen(function*() {
        keyStore.set(USER_KEY, null)
        yield* SubscriptionRef.set(userRef, Option.none())
      }),

      // ---- months ----
      listMonths: asUser((tx) =>
        json(
          tx,
          `select to_jsonb(m) as j from (select month_id as id, label, period_start, closed_at, remaining
             from public.month_summary) m order by m.period_start desc`
        )
          .then((rows) => rows.map(toMonthListItem))
      ),
      getMonthSummary: (monthId) => asUser((tx) => monthSummary(tx, monthId)),
      getPayPeriods: (monthId) => asUser((tx) => payPeriods(tx, monthId)),
      getMonthView: (monthId) =>
        asUser(async (tx) => ({
          summary: await monthSummary(tx, monthId),
          payPeriods: await payPeriods(tx, monthId),
          expenses: await expenses(tx, monthId, false),
          extra: await extraBalance(tx, monthId),
          history: await historySummary(tx, monthId)
        })),
      createMonthFromBase: (input) =>
        write("months", (tx) =>
          scalar<string>(
            tx,
            "select public.create_month_from_base($1, $2::date, $3, $4, $5::date, $6::date, $7::date, $8::uuid[]) as v",
            [
              input.label,
              input.periodStart,
              input.salaryUsd,
              input.exchangeRate,
              input.rateDate,
              input.payDate30,
              input.payDate15,
              input.excludeBaseIds
            ]
          )),
      previewSalaryCrc: (salaryUsd, exchangeRate) =>
        asUser((tx) => scalar<number | string>(tx, "select public.salary_crc($1, $2) as v", [salaryUsd, exchangeRate]))
          .pipe(Effect.map(Number)),
      updateMonth: (monthId, patch: MonthPatch) =>
        write("months", (tx) => updateById(tx, "months", monthId, toColumns(patch))),
      closeMonth: (monthId) =>
        write("months", (tx) => updateById(tx, "months", monthId, { closed_at: nowIso() }, "and closed_at is null")),
      reopenMonth: (monthId) =>
        write("months", (tx) => updateById(tx, "months", monthId, { closed_at: null }, "and closed_at is not null")),
      updatePayDate: (payPeriodId, payDate) =>
        write("pay_periods", (tx) => updateById(tx, "pay_periods", payPeriodId, { pay_date: payDate })),
      updateMonthDetails: (monthId, input) =>
        write("months", async (tx) => {
          await tx.query("select public.update_month_details($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
            monthId,
            input.label,
            input.salaryUsd,
            input.exchangeRate,
            input.rateDate,
            input.subsUsd,
            input.payDate30,
            input.payDate15,
            input.periodStart
          ])
        }),

      // ---- expenses ----
      listExpenses: (monthId, opts) => asUser((tx) => expenses(tx, monthId, opts?.includeDeleted === true)),
      getExpense: (expenseId) =>
        asUser((tx) => jsonOne(tx, "select to_jsonb(e) as j from public.month_expenses e where e.id = $1", [expenseId]))
          .pipe(Effect.map(toExpense)),
      addExpense: (input) =>
        write("expenses", (tx) =>
          scalar<string>(tx, "select public.add_expense($1, $2, $3, $4, $5, $6) as v", [
            input.payPeriodId,
            input.name,
            input.amountCrc,
            input.fundedBy,
            input.note,
            input.repeatMonthly
          ])),
      updateExpense: (expenseId, patch: ExpensePatch) =>
        write("expenses", (tx) => updateById(tx, "expenses", expenseId, toColumns(patch))),
      saveExpense: (expenseId, edit) =>
        write("expenses", async (tx) => {
          const current = toExpense(
            await jsonOne(tx, "select to_jsonb(e) as j from public.month_expenses e where e.id = $1", [expenseId])
          )
          const columns = expenseEditColumns(current, edit, nowIso())
          if (Object.keys(columns).length > 0) await updateById(tx, "expenses", expenseId, columns)
        }),
      setExpensePaid: (expenseId, paid, actualAmountCrc) =>
        write("expenses", async (tx) => {
          const current = toExpense(
            await jsonOne(tx, "select to_jsonb(e) as j from public.month_expenses e where e.id = $1", [expenseId])
          )
          if (!paid) {
            if (current.paidAt !== null) await updateById(tx, "expenses", expenseId, { paid_at: null })
            return
          }
          const columns: Record<string, unknown> = current.paidAt === null ? { paid_at: nowIso() } : {}
          if (actualAmountCrc !== undefined) columns.actual_amount_crc = actualAmountCrc
          await updateById(tx, "expenses", expenseId, columns)
        }),
      setExpenseActualAmount: (expenseId, actualAmountCrc) =>
        write("expenses", (tx) => updateById(tx, "expenses", expenseId, { actual_amount_crc: actualAmountCrc })),
      deleteExpense: (expenseId) =>
        write("expenses", (tx) =>
          updateById(tx, "expenses", expenseId, { deleted_at: nowIso() }, "and deleted_at is null")),
      restoreExpense: (expenseId) =>
        write("expenses", (tx) =>
          updateById(tx, "expenses", expenseId, { deleted_at: null }, "and deleted_at is not null")),

      // ---- extra income ----
      getExtraBalance: (monthId) => asUser((tx) => extraBalance(tx, monthId)),
      listExtraIncome: (monthId, opts) =>
        asUser((tx) =>
          json(
            tx,
            `select to_jsonb(x) as j from public.extra_income x where x.month_id = $1
             ${opts?.includeDeleted === true ? "" : "and x.deleted_at is null"} order by x.created_at`,
            [monthId]
          ).then((rows) => rows.map(toExtraIncome))
        ),
      addExtraIncome: (input) =>
        write("extra_income", (tx) =>
          scalar<string>(
            tx,
            `insert into public.extra_income (month_id, name, amount_crc, received_on, note)
             values ($1, $2, $3, $4::date, $5) returning id as v`,
            [input.monthId, input.name.trim(), input.amountCrc, input.receivedOn, input.note]
          )),
      updateExtraIncome: (id, patch: ExtraIncomePatch) =>
        write("extra_income", (tx) => updateById(tx, "extra_income", id, toColumns(patch))),
      deleteExtraIncome: (id) =>
        write("extra_income", (tx) => updateById(tx, "extra_income", id, { deleted_at: nowIso() }, "and deleted_at is null")),
      restoreExtraIncome: (id) =>
        write("extra_income", (tx) => updateById(tx, "extra_income", id, { deleted_at: null }, "and deleted_at is not null")),

      // ---- base expenses ----
      listBaseExpenses: (opts) =>
        asUser((tx) =>
          json(
            tx,
            `select to_jsonb(b) as j from public.base_expenses b
             ${opts?.includeInactive === true ? "" : "where b.active"} order by b.period_slot desc, b.sort_order, b.name`
          ).then((rows) => rows.map(toBaseExpense))
        ),
      addBaseExpense: (input) =>
        write("base_expenses", (tx) =>
          scalar<string>(
            tx,
            `insert into public.base_expenses (name, default_amount_crc, period_slot, note, sort_order)
             values ($1, $2, $3, $4, coalesce((select max(sort_order) + 1 from public.base_expenses where period_slot = $3), 1))
             returning id as v`,
            [input.name.trim(), input.defaultAmountCrc, input.periodSlot, input.note]
          )),
      updateBaseExpense: (id, patch: BaseExpensePatch) =>
        write("base_expenses", (tx) => updateById(tx, "base_expenses", id, toColumns(patch))),
      saveBaseExpense: (id, input) =>
        write("base_expenses", (tx) =>
          json(
            tx,
            "select to_jsonb(r) as j from public.update_base_expense($1, $2, $3, $4::smallint, $5) r",
            [id, input.name, input.defaultAmountCrc, input.periodSlot, input.note]
          ).then((rows) => rows.map(toBaseUpdateCount))),
      getBaseExpenseImpact: (id) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(r) as j from public.base_expense_impact($1) r", [id]).then((rows) => rows.map(toBaseImpact))
        ),
      makeExpenseRepeat: (expenseId) =>
        write("expenses", (tx) => scalar<string>(tx, "select public.make_expense_repeat($1) as v", [expenseId])),

      // ---- history ----
      getMonthHistory: (monthId) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(h) as j from public.month_history($1) h", [monthId])
            .then((rows) => rows.map(toHistoryEntry))
        ),
      getHistorySummary: (monthId) => asUser((tx) => historySummary(tx, monthId)),
      getChange: (changeId) =>
        asUser((tx) => jsonOne(tx, "select to_jsonb(h) as j from public.change_history h where h.id = $1", [changeId]))
          .pipe(Effect.map(toHistoryEntry)),
      getBaseHistory: asUser((tx) =>
        json(
          tx,
          `select to_jsonb(h) as j from public.change_history h where h.table_name = 'base_expenses'
           order by h.changed_at desc, h.id desc`
        ).then((rows) => rows.map(toHistoryEntry))
      ),
      undoChange: (changeId) =>
        write("changes", (tx) => scalar<number | string>(tx, "select public.undo_change($1) as v", [changeId]))
          .pipe(Effect.map(Number)),

      // ---- comparison ----
      getMonthComparison: (monthId) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(c) as j from public.month_comparison($1) c", [monthId])
            .then((rows) => rows.map(toComparisonRow))
        ),
      previewMonthComparison: (periodStart, excludeBaseIds) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(c) as j from public.month_comparison_preview($1::date, $2::uuid[]) c", [
            periodStart,
            [...excludeBaseIds]
          ]).then((rows) => rows.map(toComparisonRow))
        ),

      // ---- groceries ----
      getShoppingOverview: asUser(async (tx) => {
        const lists = (where: string) =>
          json(tx, `select to_jsonb(l) as j from public.grocery_lists l where ${where} order by l.list_position`)
        const open = await lists("l.state = 'open'")
        const last = await lists("l.state = 'finished' and l.list_position = 1")
        const summary = await json(tx, "select to_jsonb(s) as j from public.grocery_lists_summary s")
        return toShoppingOverview(open, last[0], summary[0])
      }),
      listShoppingLists: (state) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(l) as j from public.grocery_lists l where l.state = $1 order by l.list_position", [state])
            .then((rows) => rows.map(toShoppingList))
        ),
      listMonthShoppingLists: (monthId) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(l) as j from public.month_grocery_lists($1) l", [monthId]).then((rows) => rows.map(toShoppingList))
        ),
      getShoppingList: (listId) =>
        asUser(async (tx) =>
          toShoppingListDetail(
            await jsonOne(tx, "select to_jsonb(l) as j from public.grocery_lists l where l.list_id = $1", [listId]),
            await json(
              tx,
              "select to_jsonb(i) as j from public.grocery_trip_list i where i.trip_id = $1 order by i.sort_order, i.created_at",
              [listId]
            ),
            await json(tx, STORES_OF_LIST, [listId])
          )
        ),
      listPayPeriodChoices: asUser((tx) =>
        json(tx, "select to_jsonb(c) as j from public.grocery_pay_period_choices c order by c.choice_position")
          .then((rows) => rows.map(toPayPeriodChoice))
      ),
      createShoppingList: (input) =>
        write("grocery_trips", (tx) => callByName<string>(tx, "grocery_create_list", createListParams(input))),
      updateShoppingList: (listId, input) =>
        write("grocery_trips", (tx) =>
          updateById(tx, "grocery_trips", listId, { name: input.name.trim(), pay_period_id: input.payPeriodId })),
      deleteShoppingList: (listId) =>
        write("grocery_trips", (tx) => updateById(tx, "grocery_trips", listId, { deleted_at: nowIso() }, "and deleted_at is null")),
      restoreShoppingList: (listId) =>
        write("grocery_trips", (tx) => updateById(tx, "grocery_trips", listId, { deleted_at: null }, "and deleted_at is not null")),
      suggestProducts: (listId, query) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(s) as j from public.grocery_suggestions($1, $2) s", [listId, query])
            .then((rows) => rows.map(toProductSuggestion))
        ),
      addToShoppingList: (listId, input, always) =>
        write("grocery_trip_items", (tx) => callByName<string>(tx, "grocery_add_to_list", addToListParams(listId, input, always))),
      updateShoppingLine: (lineId, input) =>
        write("grocery_trip_items", (tx) => updateById(tx, "grocery_trip_items", lineId, groceryColumns(input))),
      removeShoppingLine: (lineId) =>
        write("grocery_trip_items", (tx) =>
          updateById(tx, "grocery_trip_items", lineId, { removed_at: nowIso() }, "and removed_at is null")),
      restoreShoppingLine: (lineId) =>
        write("grocery_trip_items", (tx) =>
          updateById(tx, "grocery_trip_items", lineId, { removed_at: null }, "and removed_at is not null")),
      setLineChecked: (lineId, checked) =>
        write("grocery_trip_items", (tx) =>
          updateById(tx, "grocery_trip_items", lineId, { checked_at: checked ? nowIso() : null })),
      listFinishTargets: (listId, paidCrc) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(t) as j from public.grocery_finish_targets($1, $2) t order by t.target_position", [listId, paidCrc])
            .then((rows) => rows.map(toFinishTarget))
        ),
      getExpenseLists: (expenseId) =>
        asUser(async (tx) =>
          toExpenseLists(
            await json(tx, "select to_jsonb(l) as j from public.expense_grocery_lists($1) l", [expenseId]),
            (await json(tx, "select to_jsonb(n) as j from public.expense_grocery_notes n where n.expense_id = $1", [expenseId]))[0]
          )
        ),
      finishShoppingList: (listId, input) =>
        write("grocery_trips", (tx) => callByName(tx, "grocery_finish_list", finishListParams(listId, input))).pipe(Effect.asVoid),
      getUsualList: asUser(async (tx) =>
        toUsualList(
          await json(tx, "select to_jsonb(g) as j from public.grocery_list_items g where g.active order by g.sort_order, g.created_at"),
          (await json(tx, "select to_jsonb(s) as j from public.grocery_lists_summary s"))[0],
          await json(tx, "select to_jsonb(s) as j from public.grocery_list_by_store s")
        )
      ),
      listStoreSpending: asUser((tx) =>
        json(tx, "select to_jsonb(s) as j from public.grocery_store_spending s order by s.month desc, s.sort_order").then((rows) =>
          rows.map(toStoreSpending)
        )
      ),
      listGroceryStores: asUser((tx) =>
        json(tx, "select to_jsonb(s) as j from public.grocery_stores s order by s.sort_order, s.name").then((rows) =>
          rows.map(toGroceryStore)
        )
      ),
      addGroceryStore: (input) =>
        write("grocery_stores", (tx) =>
          scalar<string>(
            tx,
            `insert into public.grocery_stores (name, color, sort_order)
             values ($1, $2, coalesce((select max(sort_order) + 1 from public.grocery_stores), 1)) returning id as v`,
            [input.name.trim(), input.color]
          )),
      updateGroceryStore: (storeId, input) =>
        write("grocery_stores", (tx) => updateById(tx, "grocery_stores", storeId, { name: input.name.trim(), color: input.color })),
      setGroceryStoreActive: (storeId, active) =>
        write("grocery_stores", (tx) => updateById(tx, "grocery_stores", storeId, { active })),
      addUsualProduct: (input) => {
        const c = groceryColumns(input)
        return write("grocery_items", (tx) =>
          scalar<string>(
            tx,
            `insert into public.grocery_items (name, quantity, unit_price_crc, note, store_id, sort_order)
             values ($1, $2, $3, $4, $5, coalesce((select max(sort_order) + 1 from public.grocery_items), 1)) returning id as v`,
            [c.name, c.quantity, c.unit_price_crc, c.note, c.store_id ?? null]
          ))
      },
      updateUsualProduct: (itemId, input) =>
        write("grocery_items", (tx) => updateById(tx, "grocery_items", itemId, groceryColumns(input))),
      setUsualProductActive: (itemId, active) =>
        write("grocery_items", (tx) => updateById(tx, "grocery_items", itemId, { active })),

      // ---- notes ----
      getNoteBoard: (scope) =>
        asUser(async (tx) => {
          const [monthId, tripId] = scope.kind === "month" ? [scope.monthId, null] : [null, scope.tripId]
          const notes = await json(
            tx,
            scope.kind === "month"
              ? "select to_jsonb(n) as j from public.month_notes($1) n"
              : "select to_jsonb(n) as j from public.trip_notes($1) n",
            [scope.kind === "month" ? scope.monthId : scope.tripId]
          )
          const info = await json(tx, "select to_jsonb(i) as j from public.note_board_info($1, $2) i", [monthId, tripId])
          return toNoteBoard(notes, info[0])
        }),
      getNote: (noteId) =>
        asUser((tx) => jsonOne(tx, "select to_jsonb(n) as j from public.note_list n where n.id = $1", [noteId]))
          .pipe(Effect.map(toNote)),
      getNoteHistory: (noteId) =>
        asUser((tx) =>
          json(tx, "select to_jsonb(h) as j from public.note_history($1) h", [noteId]).then((rows) => rows.map(toHistoryEntry))
        ),
      addNote: (scope, input) => {
        const c = noteColumns(input)
        return write("notes", (tx) =>
          scalar<string>(
            tx,
            "insert into public.notes (month_id, grocery_trip_id, body, color) values ($1, $2, $3, $4) returning id as v",
            [scope.kind === "month" ? scope.monthId : null, scope.kind === "trip" ? scope.tripId : null, c.body, c.color]
          ))
      },
      updateNote: (noteId, input) =>
        write("notes", async (tx) => {
          const current = toNote(await jsonOne(tx, "select to_jsonb(n) as j from public.note_list n where n.id = $1", [noteId]))
          const columns = noteEditColumns(current, input)
          if (Object.keys(columns).length > 0) await updateById(tx, "notes", noteId, columns)
        }),
      setNoteDone: (noteId, done) =>
        write("notes", (tx) =>
          // Idempotent: already "lista" keeps its time (database rule), already open stays open.
          updateById(tx, "notes", noteId, { done_at: done ? nowIso() : null })),
      deleteNote: (noteId) =>
        write("notes", (tx) => updateById(tx, "notes", noteId, { deleted_at: nowIso() }, "and deleted_at is null")),
      restoreNote: (noteId) =>
        write("notes", (tx) => updateById(tx, "notes", noteId, { deleted_at: null }, "and deleted_at is not null")),

      // ---- assistant ----
      getAssistantConversation: asUser(async (tx) => {
        // Two statements: a conversation created by the first is not visible inside it.
        const id = await scalar<string>(tx, "select public.assistant_current_conversation() as v")
        return jsonOne(tx, "select to_jsonb(c) as j from public.assistant_conversations c where c.id = $1", [id])
      }).pipe(Effect.map(toAssistantConversation)),
      saveAssistantConversation: (conversationId, messages, descriptions) =>
        write("assistant_conversations", (tx) =>
          updateById(tx, "assistant_conversations", conversationId, {
            messages: JSON.stringify(messages),
            descriptions: JSON.stringify(descriptions)
          })),
      startAssistantConversation: write("assistant_conversations", (tx) =>
        scalar<string>(tx, "select public.assistant_new_conversation() as v")),
      listAssistantMemory: asUser((tx) =>
        json(tx, "select to_jsonb(m) as j from public.assistant_memory m where m.deleted_at is null order by m.created_at, m.id")
      ).pipe(Effect.map((rows) => rows.map(toAssistantMemory))),
      addAssistantMemory: (content) =>
        write("assistant_memory", (tx) =>
          scalar<string>(tx, "insert into public.assistant_memory (content) values ($1) returning id as v", [content.trim()])),
      deleteAssistantMemory: (memoryId) =>
        write("assistant_memory", (tx) => updateById(tx, "assistant_memory", memoryId, { deleted_at: nowIso() }, "and deleted_at is null")),
      getAssistantStatus: asUser((tx) => json(tx, "select to_jsonb(s) as j from public.assistant_status s"))
        .pipe(Effect.map((rows) => toAssistantStatus(rows[0]))),
      updateAssistantSettings: (patch) =>
        write("assistant_settings", async (tx) => {
          const entries = Object.entries(assistantSettingsColumns(patch))
          if (entries.length === 0) return
          const set = entries.map(([column], i) => '"' + column + '" = $' + (i + 1)).join(", ")
          await tx.query("update public.assistant_settings set " + set, entries.map(([, v]) => v))
        }),
      assistantComplete: (request) => {
        const endpoint = options.assistantEndpoint
        return endpoint === undefined
          ? Effect.fail(new BackendError({ reason: "unavailable", message: "the demo has no assistant function" }))
          : promise(() => complete(endpoint, request))
      },

      // ---- live updates ----
      changes: Stream.fromPubSub(changesHub),
      connection: Stream.make({ online: true, cachedAt: null })
    }
    if (options.exposeInspector === true) {
      const effectOf = (method: string, args: ReadonlyArray<unknown>) => {
        const member = (service as unknown as Record<string, unknown>)[method]
        const effect = typeof member === "function" ? member(...args) : member
        return Effect.isEffect(effect) ? (effect as Effect.Effect<unknown, BackendError>) : undefined
      }
      const inspector: LocalInspector = {
        // Quiet: a raw write here is NOT announced (a change the screen has not heard about yet).
        sql: (query, params = []) =>
          db.transaction(async (tx) => {
            await tx.query("select set_config('presupuesto.quiet', 'on', true)")
            return (await tx.query<Record<string, unknown>>(query, params as Array<unknown>)).rows
          }),
        call: (method, ...args) => {
          const effect = effectOf(method, args)
          return effect === undefined ? Promise.reject(new Error(`not a Backend method: ${method}`)) : Effect.runPromise(effect)
        },
        callAs: async (userName, method, ...args) => {
          const local = LOCAL_USERS.find((u) => u.name === userName)
          const user = local === undefined ? Option.none() : await readUser(local.id)
          if (Option.isNone(user)) throw new Error(`no local user ${userName}`)
          const effect = effectOf(method, args)
          if (effect === undefined) throw new Error(`not a Backend method: ${method}`)
          return Effect.runPromise(effect.pipe(Effect.provideService(ActingUser, user)))
        },
        persist: async () => {
          await db.syncToFs()
          await db.fs?.syncToFs(false)
        }
      }
      exposeInspector(inspector, "local")
    }
    return service
  })

/**
 * The Layer. Needs Reactivity (provide the same instance the app's query cache sees).
 * The database is opened when the Layer is built and closed with its Scope.
 */
export const layer = (options: LocalBackendOptions): Layer.Layer<Backend, BackendError, Reactivity.Reactivity> =>
  Layer.effect(
    Backend,
    Effect.gen(function*() {
      const db = yield* Effect.acquireRelease(
        Effect.tryPromise({ try: () => openLocalDatabase(options), catch: toBackendError }),
        (db) => Effect.promise(() => db.close())
      )
      return yield* makeLocalBackend(db, options)
    })
  )
