// SupabaseBackend: supabase-js against the tables, views and RPC functions in
// supabase/migrations. It mirrors LocalBackend call for call (same views, same functions,
// same row mappers in rows.ts), so behaviour proven with LocalBackend carries over.
//
// STATUS: NOT YET RUN AGAINST THE LIVE PROJECT. This build machine cannot reach Supabase.
// What is tested here: unit tests with a fake supabase-js client (SupabaseBackend.test.ts:
// auth errors, session restore, realtime channel lifecycle, offline cache) and an e2e run of
// the production build against a fake Supabase HTTP API served by Playwright
// (e2e/phase-5-supabase.spec.ts: sign-in screens, offline read-only month). The real project
// (Auth emails, RLS through PostgREST, Realtime delivery) is checked with the owner's
// checklist in docs/SETUP.md.
//
// Project settings this code expects:
//   - Auth: email provider on, public sign-ups OFF (invite-only), the two emails in
//     public.allowed_emails, redirect URL = the deployed origin. The email template
//     should include {{ .Token }} so the 6-digit code works inside an installed PWA
//     (a magic link opens in the browser, not in the installed app).
//   - Realtime: public.changes in the supabase_realtime publication (migration 20261201000900).
import {
  BackendError,
  BudgetKeys,
  type BaseExpensePatch,
  type ExpensePatch,
  type ExtraIncomePatch,
  type MonthPatch,
  type User
} from "#domain/Budget"
import { createClient, type RealtimeChannel, type Session, type SupabaseClient } from "@supabase/supabase-js"
import { Effect, Layer, Option, PubSub, Queue, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { applyPendingTicks, type PendingTicks, type ShoppingListDetail } from "#domain/Groceries"
import { complete } from "#assistant/model"
import { assistantSettingsColumns, toAssistantConversation, toAssistantMemory, toAssistantStatus } from "./assistantRows.ts"
import { Backend, type BackendShape, type ChangeNotice } from "./Backend.ts"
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
import { indexedDbSnapshotStore, makeOfflineCache, type SnapshotStore } from "./OfflineCache.ts"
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

export interface SupabaseBackendOptions {
  readonly url: string
  readonly publishableKey: string
  readonly now?: (() => Date) | undefined
  /** Offline copies of the last loaded month (IndexedDB in the browser; memory in tests). */
  readonly snapshots?: SnapshotStore | undefined
  /** navigator.onLine (tests pass their own). */
  readonly browserOnline?: (() => boolean) | undefined
  /**
   * Session tokens taken from an invite link's address (`#access_token=...&refresh_token=...`).
   * supabase-js does not accept that link shape with PKCE, so the session is set by hand.
   */
  readonly linkSession?: { readonly accessToken: string; readonly refreshToken: string } | null | undefined
}

/** The Realtime channel name; one per signed-in session. */
export const REALTIME_CHANNEL = "budget-changes"

/**
 * Auth errors (supabase-js AuthError: `status`, `code` = GoTrue's error_code) to BackendError.
 * Covers the cases the sign-in screen distinguishes; see SignInPage.
 */
export const toAuthError = (cause: unknown): BackendError => {
  if (cause instanceof BackendError) return cause
  const e = (cause ?? {}) as { readonly status?: unknown; readonly code?: unknown; readonly message?: unknown; readonly name?: unknown }
  const status = typeof e.status === "number" ? e.status : 0
  const code = typeof e.code === "string" ? e.code : ""
  const message = typeof e.message === "string" ? e.message : String(cause)
  const reason = status === 429 || /rate_limit|rate limit/i.test(`${code} ${message}`) ? "rate_limited"
    : code === "weak_password" ? "invalid"
    : code === "otp_expired" || /expired|invalid/i.test(message) && /token|otp|link|code/i.test(message) ? "expired"
    : code === "otp_disabled" || code === "signup_disabled" || code === "user_not_found" || /signups not allowed/i.test(message)
    ? "not_allowed"
    : e.name === "AuthRetryableFetchError" || /fetch|network/i.test(message) ? "network"
    : "auth"
  return new BackendError({ reason, message: code !== "" ? `${code}: ${message}` : message })
}

/** The shape every supabase-js builder resolves to. */
interface PgResult<A> {
  readonly data?: A | null | undefined
  readonly error: { readonly code?: string | undefined; readonly message: string } | null
  readonly count?: number | null | undefined
}

const run = <A>(f: () => PromiseLike<PgResult<A>>): Effect.Effect<A, BackendError> =>
  Effect.tryPromise({
    try: async () => {
      const { data, error } = await f()
      if (error !== null) throw error
      return data as A
    },
    catch: toBackendError
  })

/** An update that must hit exactly one visible row (RLS hides others): fails not_found otherwise. */
const expectRow = (rows: ReadonlyArray<unknown> | null, what: string): Effect.Effect<void, BackendError> =>
  rows !== null && rows.length > 0
    ? Effect.void
    : Effect.fail(new BackendError({ reason: "not_found", message: `${what} not found` }))

export const makeSupabaseBackend = (client: SupabaseClient, options: SupabaseBackendOptions) =>
  Effect.gen(function*() {
    const reactivity = yield* Reactivity.Reactivity
    const now = options.now ?? (() => new Date())
    const nowIso = () => now().toISOString()
    const changesHub = yield* PubSub.unbounded<ChangeNotice>()

    const notify = (notice: ChangeNotice) =>
      Effect.andThen(PubSub.publish(changesHub, notice), reactivity.invalidate(BudgetKeys))
    // Every write: refused while offline (never queued), announced when it worked.
    const write = <A>(table: string, effect: Effect.Effect<A, BackendError>) =>
      cache.guardWrite.pipe(Effect.andThen(effect), Effect.tap(() => notify({ source: "self", table })))

    const cache = yield* makeOfflineCache({
      store: options.snapshots ?? indexedDbSnapshotStore(),
      now,
      browserOnline: options.browserOnline
    })

    const userOf = (session: Session | null): Effect.Effect<Option.Option<User>, BackendError> =>
      session === null
        ? Effect.succeed(Option.none())
        : cache.browserOffline()
        ? Effect.flatMap(cache.rememberedUser(session.user.id), (user) =>
          Option.isSome(user) ? Effect.succeed(user) : Effect.fail(new BackendError({ reason: "network", message: "offline" })))
        : run<{ id: string; name: string } | null>(() =>
          client.from("profiles").select("id, name").eq("id", session.user.id).maybeSingle()
        ).pipe(
          Effect.flatMap((profile) =>
            profile === null
              ? Effect.fail(new BackendError({ reason: "not_allowed", message: "no household profile for this account" }))
              : Effect.succeed({ id: profile.id, name: profile.name, email: session.user.email ?? null })
          ),
          Effect.tap(cache.rememberUser),
          Effect.map(Option.some),
          // Offline: the session is stored on the phone, the profile is not reachable. Use the
          // user remembered from the last online read of this same account.
          Effect.catchIf(cache.isNetwork, (error) =>
            Effect.flatMap(cache.rememberedUser(session.user.id), (user) => Option.isSome(user) ? Effect.succeed(user) : Effect.fail(error)))
        )

    const currentSession = run(() => client.auth.getSession().then(({ data, error }) => ({ data: data.session, error })))

    // ---- Realtime ----
    // Every insert into public.changes is a change somewhere (RLS applies to Realtime, so the
    // channel must carry the user's JWT: supabase-js passes it with realtime.setAuth on
    // INITIAL_SESSION / SIGNED_IN / TOKEN_REFRESHED). The channel lives only while signed in:
    // opened on a session, removed on SIGNED_OUT and when the Layer closes. realtime-js rejoins
    // by itself after CHANNEL_ERROR / TIMED_OUT / a dropped socket; every SUBSCRIBED refreshes
    // the queries once, so changes missed while disconnected show up.
    let signedInUserId: string | null = null
    let channel: RealtimeChannel | null = null

    const onChangeInserted = (payload: { readonly new: unknown }) => {
      const row = (payload.new ?? {}) as Row
      const changedBy = typeof row.changed_by === "string" ? row.changed_by : null
      // Our own writes were announced already by `write`.
      if (changedBy !== null && changedBy === signedInUserId) return
      Effect.runFork(notify({
        source: "remote",
        table: typeof row.table_name === "string" ? row.table_name : undefined,
        monthId: typeof row.month_id === "string" ? row.month_id : null,
        changeId: typeof row.id === "number" ? row.id : row.id === undefined || row.id === null ? undefined : Number(row.id),
        changedBy
      }))
    }
    const onGroceryChanged = (table: string) => () => {
      Effect.runFork(notify({ source: "remote", table }))
    }
    const openChannel = () => {
      if (channel !== null) return
      channel = client
        .channel(REALTIME_CHANNEL)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "changes" }, onChangeInserted)
        // The grocery tables are not in `changes`: any change to them refreshes the screens
        // (no "Actualizado" notice: there is no history row to describe it).
        .on("postgres_changes", { event: "*", schema: "public", table: "grocery_trip_items" }, onGroceryChanged("grocery_trip_items"))
        .on("postgres_changes", { event: "*", schema: "public", table: "grocery_trips" }, onGroceryChanged("grocery_trips"))
        .on("postgres_changes", { event: "*", schema: "public", table: "grocery_items" }, onGroceryChanged("grocery_items"))
        .subscribe((status) => {
          if (status === "SUBSCRIBED") Effect.runFork(reactivity.invalidate(BudgetKeys))
        })
    }
    const closeChannel = () => {
      const current = channel
      channel = null
      if (current !== null) void client.removeChannel(current)
    }
    // The session lives in this browser's storage. Ask the browser not to evict it under
    // storage pressure (best effort; installed apps usually get it without asking).
    let askedToPersist = false
    const keepStorage = () => {
      if (askedToPersist) return
      askedToPersist = true
      void globalThis.navigator?.storage?.persist?.().catch(() => false)
    }
    const authListener = client.auth.onAuthStateChange((event, session) => {
      if (session !== null && event !== "SIGNED_OUT") {
        keepStorage()
        if (signedInUserId !== null && signedInUserId !== session.user.id) closeChannel()
        signedInUserId = session.user.id
        openChannel()
      } else {
        signedInUserId = null
        closeChannel()
      }
    })
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        authListener.data.subscription.unsubscribe()
        closeChannel()
      })
    )
    // Back online (browser event): refresh, which also leaves the offline state.
    if (typeof globalThis.addEventListener === "function") {
      const onOnline = () =>
        Effect.runFork(Effect.andThen(cache.retry, Effect.andThen(Effect.ignore(flushTicks), reactivity.invalidate(BudgetKeys))))
      globalThis.addEventListener("online", onOnline)
      yield* Effect.addFinalizer(() => Effect.sync(() => globalThis.removeEventListener("online", onOnline)))
    }

    const update = (table: string, id: string, columns: Record<string, unknown>, guard?: (q: any) => any) =>
      write(
        table,
        run<ReadonlyArray<{ id: string }>>(() => {
          let q = client.from(table).update(columns).eq("id", id)
          if (guard !== undefined) q = guard(q)
          return q.select("id")
        }).pipe(Effect.flatMap((rows) => expectRow(rows, `${table} ${id}`)))
      )

    const getExpense = (expenseId: string) =>
      run<Row>(() => client.from("month_expenses").select("*").eq("id", expenseId).single()).pipe(Effect.map(toExpense))

    const historySummary = (monthId: string) =>
      Effect.tryPromise({
        try: async () => {
          const { data, error, count } = await client
            .from("change_history")
            .select("changed_at, changed_by_name", { count: "exact" })
            .eq("month_id", monthId)
            .eq("in_overview", true)
            .order("changed_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(1)
          if (error !== null) throw error
          const deleted = await Promise.all(["expenses", "extra_income", "notes"].map((table) =>
            client.from(table).select("id", { count: "exact", head: true }).eq("month_id", monthId).not("deleted_at", "is", null)
          ))
          for (const d of deleted) if (d.error !== null) throw d.error
          const last = (data ?? [])[0] as Row | undefined
          return {
            count: count ?? 0,
            deletedCount: deleted.reduce((n, d) => n + (d.count ?? 0), 0),
            lastChangedAt: typeof last?.changed_at === "string" ? last.changed_at : null,
            lastChangedByName: typeof last?.changed_by_name === "string" ? last.changed_by_name : null
          }
        },
        catch: toBackendError
      })

    const monthSummary = (monthId: string) =>
      run<Row>(() => client.from("month_summary").select("*").eq("month_id", monthId).single()).pipe(Effect.map(toMonthSummary))
    const payPeriods = (monthId: string) =>
      run<ReadonlyArray<Row>>(() =>
        client.from("pay_period_summary").select("*").eq("month_id", monthId).order("sort_order")
      ).pipe(Effect.map((rows) => rows.map(toPayPeriod)))
    const expenses = (monthId: string, includeDeleted: boolean) =>
      run<ReadonlyArray<Row>>(() => {
        let q = client.from("month_expenses").select("*").eq("month_id", monthId)
        if (!includeDeleted) q = q.is("deleted_at", null)
        return q.order("slot", { ascending: false }).order("sort_order").order("created_at")
      }).pipe(Effect.map((rows) => rows.map(toExpense)))
    const extraBalance = (monthId: string) =>
      run<Row>(() => client.from("extra_balance").select("*").eq("month_id", monthId).single()).pipe(Effect.map(toExtraBalance))

    // ---- groceries ----
    // Ticks made without signal wait here (and on the device) until they can be sent. It is the
    // only write the app queues: losing a tick in the supermarket would defeat the list.
    const TICKS = "grocery-pending-ticks"
    let ticks: Record<string, boolean> | undefined
    const loadTicks: Effect.Effect<Record<string, boolean>> = Effect.suspend(() =>
      ticks !== undefined
        ? Effect.succeed(ticks)
        : Effect.map(cache.kept<PendingTicks>(TICKS), (saved) => (ticks = { ...saved })))
    const saveTicks = Effect.suspend(() => cache.keep(TICKS, { ...ticks }))
    const sendTick = (tripItemId: string, checked: boolean) =>
      run<ReadonlyArray<{ id: string }>>(() =>
        client.from("grocery_trip_items").update({ checked_at: checked ? nowIso() : null }).eq("id", tripItemId).select("id")
      ).pipe(Effect.flatMap((rows) => expectRow(rows, `grocery_trip_items ${tripItemId}`)))
    /** Sends the waiting ticks, oldest first. A network failure keeps the rest; any other refusal drops that tick. */
    const flushTicks: Effect.Effect<void, BackendError> = Effect.gen(function*() {
      const waiting = yield* loadTicks
      for (const [id, checked] of Object.entries(waiting)) {
        const sent = yield* Effect.result(sendTick(id, checked))
        if (sent._tag === "Failure" && cache.isNetwork(sent.failure)) return
        delete waiting[id]
        yield* saveTicks
      }
    })
    /** Whenever the browser has a connection, the waiting ticks go first (a failed send keeps them). */
    const sendWaiting = Effect.suspend(() => (cache.browserOffline() ? Effect.void : Effect.ignore(flushTicks)))
    const myName = Effect.orElseSucceed(Effect.flatMap(currentSession, userOf), () => Option.none<User>())
      .pipe(Effect.map(Option.match({ onNone: () => null, onSome: (u: User) => u.name })))
    // "v3": copies kept before have no per-supermarket split, or no amount paid in it.
    const listCopy = (listId: string) => `shopping-list:v3:${listId}`
    const readShoppingList = (listId: string) =>
      Effect.all({
        list: run<Row>(() => client.from("grocery_lists").select("*").eq("list_id", listId).single()),
        lines: run<ReadonlyArray<Row>>(() =>
          client.from("grocery_trip_list").select("*").eq("trip_id", listId).order("sort_order").order("created_at")),
        stores: run<ReadonlyArray<Row>>(() => client.from("grocery_trip_by_store").select("*").eq("trip_id", listId))
      }, { concurrency: "unbounded" }).pipe(Effect.map(({ lines, list, stores }) => toShoppingListDetail(list, lines, stores)))
    const readShoppingOverview = Effect.gen(function*() {
      const { last, open, summary } = yield* Effect.all({
        open: run<ReadonlyArray<Row>>(() => client.from("grocery_lists").select("*").eq("state", "open").order("list_position")),
        last: run<ReadonlyArray<Row>>(() =>
          client.from("grocery_lists").select("*").eq("state", "finished").order("list_position").limit(1)),
        summary: run<ReadonlyArray<Row>>(() => client.from("grocery_lists_summary").select("*"))
      }, { concurrency: "unbounded" })
      // Every open list is kept on the device with its lines, so any of them opens (and ticks)
      // in a store without signal, even one that was not opened before.
      if (open.length > 0) {
        yield* Effect.ignore(Effect.gen(function*() {
          const ids = open.map((l) => l.list_id)
          const { lines, stores } = yield* Effect.all({
            lines: run<ReadonlyArray<Row>>(() =>
              client.from("grocery_trip_list").select("*").in("trip_id", ids).order("sort_order").order("created_at")),
            stores: run<ReadonlyArray<Row>>(() => client.from("grocery_trip_by_store").select("*").in("trip_id", ids))
          }, { concurrency: "unbounded" })
          const of = (all: ReadonlyArray<Row>, l: Row) => all.filter((r) => r.trip_id === l.list_id)
          for (const l of open) {
            yield* cache.keep(listCopy(String(l.list_id)), toShoppingListDetail(l, of(lines, l), of(stores, l)))
          }
        }))
      }
      return toShoppingOverview(open, last[0], summary[0])
    })

    const service: BackendShape = {
      mode: "supabase",

      // ---- auth ----
      currentUser: Effect.flatMap(currentSession, userOf),
      authChanges: Stream.callback<Option.Option<User>>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            client.auth.onAuthStateChange((_event, session) => {
              Effect.runFork(
                userOf(session).pipe(
                  Effect.orElseSucceed(() => Option.none<User>()),
                  Effect.flatMap((user) => Queue.offer(queue, user))
                )
              )
            })
          ),
          ({ data }) => Effect.sync(() => data.subscription.unsubscribe())
        )
      ),
      localUsers: Effect.succeed([]),
      signInAs: () => Effect.fail(new BackendError({ reason: "unsupported", message: "local users only in local mode" })),
      // An address that may not sign in (not invited / not allowlisted: GoTrue answers
      // "Signups not allowed for otp") is treated exactly like a sent email, so the screen
      // never tells whether an address has an account.
      sendMagicLink: (email, redirectTo) =>
        Effect.tryPromise({
          try: async () => {
            const { error } = await client.auth.signInWithOtp({
              email: email.trim(),
              options: { emailRedirectTo: redirectTo, shouldCreateUser: false }
            })
            if (error !== null) throw error
          },
          catch: toAuthError
        }).pipe(Effect.catchIf((e) => e.reason === "not_allowed", () => Effect.void)),
      verifyEmailCode: (email, code) =>
        Effect.tryPromise({
          try: async () => {
            const { data, error } = await client.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email" })
            if (error !== null) throw error
            return data
          },
          catch: toAuthError
        }).pipe(
          // A wrong code and an unknown address read the same: "expired or not valid".
          Effect.mapError((e) => (e.reason === "not_allowed" ? new BackendError({ reason: "expired", message: e.message }) : e)),
          Effect.flatMap((data) => userOf(data.session)),
          Effect.flatMap((user) =>
            Option.match(user, {
              onNone: () => Effect.fail(new BackendError({ reason: "auth", message: "no session after verifyOtp" })),
              onSome: Effect.succeed
            })
          ),
          Effect.tap(() => reactivity.invalidate(BudgetKeys))
        ),
      // A wrong password and an unknown address read the same ("auth"): the screen says
      // "correo o contraseña incorrectos" for both.
      signInWithPassword: (email, password) =>
        Effect.tryPromise({
          try: async () => {
            const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password })
            if (error !== null) throw error
            return data
          },
          catch: toAuthError
        }).pipe(
          Effect.mapError((e) => (e.reason === "not_allowed" || e.reason === "expired" ? new BackendError({ reason: "auth", message: e.message }) : e)),
          Effect.flatMap((data) => userOf(data.session)),
          Effect.flatMap((user) =>
            Option.match(user, {
              onNone: () => Effect.fail(new BackendError({ reason: "auth", message: "no session after signInWithPassword" })),
              onSome: Effect.succeed
            })
          ),
          Effect.tap(() => reactivity.invalidate(BudgetKeys))
        ),
      // has_password in the user's own metadata: only tells the app whether to offer "Crear contraseña".
      setPassword: (password) =>
        Effect.andThen(
          cache.guardWrite,
          Effect.tryPromise({
            try: async () => {
              const { error } = await client.auth.updateUser({ password, data: { has_password: true } })
              // "same_password": it already is that password, which is what was asked for.
              if (error !== null && (error as { code?: unknown }).code !== "same_password") throw error
              if (error !== null) {
                const again = await client.auth.updateUser({ data: { has_password: true } })
                if (again.error !== null) throw again.error
              }
            },
            catch: toAuthError
          })
        ).pipe(Effect.tap(() => reactivity.invalidate(BudgetKeys))),
      hasPassword: Effect.map(
        currentSession,
        (session) => session === null || (session.user.user_metadata as { has_password?: unknown } | undefined)?.has_password === true
      ),
      // Local scope: works offline too (the session is removed from this device; other devices stay signed in).
      signOut: run(() => client.auth.signOut({ scope: "local" })).pipe(
        Effect.asVoid,
        Effect.ensuring(Effect.andThen(cache.forget, Effect.sync(() => {
          ticks = undefined
          closeChannel()
        })))
      ),

      // ---- months ----
      listMonths: cache.cached(
        "months",
        run<ReadonlyArray<Row>>(() =>
          client.from("month_summary").select("id:month_id, label, period_start, closed_at, remaining")
            .order("period_start", { ascending: false })
        ).pipe(Effect.map((rows) => rows.map(toMonthListItem)))
      ),
      getMonthSummary: monthSummary,
      getPayPeriods: payPeriods,
      getMonthView: (monthId) =>
        cache.cached(
          `month-view:${monthId}`,
          Effect.all({
            summary: monthSummary(monthId),
            payPeriods: payPeriods(monthId),
            expenses: expenses(monthId, false),
            extra: extraBalance(monthId),
            history: historySummary(monthId)
          }, { concurrency: "unbounded" })
        ),
      createMonthFromBase: (input) =>
        write(
          "months",
          run<string>(() =>
            client.rpc("create_month_from_base", {
              p_label: input.label,
              p_period_start: input.periodStart,
              p_salary_usd: input.salaryUsd,
              p_exchange_rate: input.exchangeRate,
              p_rate_date: input.rateDate,
              p_pay_date_30: input.payDate30,
              p_pay_date_15: input.payDate15,
              p_exclude_base_ids: [...input.excludeBaseIds]
            })
          )
        ),
      previewSalaryCrc: (salaryUsd, exchangeRate) =>
        run<number>(() => client.rpc("salary_crc", { p_salary_usd: salaryUsd, p_rate: exchangeRate })).pipe(Effect.map(Number)),
      updateMonth: (monthId, patch: MonthPatch) => update("months", monthId, toColumns(patch)),
      closeMonth: (monthId) => update("months", monthId, { closed_at: nowIso() }, (q) => q.is("closed_at", null)),
      reopenMonth: (monthId) => update("months", monthId, { closed_at: null }, (q) => q.not("closed_at", "is", null)),
      updatePayDate: (payPeriodId, payDate) => update("pay_periods", payPeriodId, { pay_date: payDate }),
      updateMonthDetails: (monthId, input) =>
        write(
          "months",
          run<unknown>(() =>
            client.rpc("update_month_details", {
              p_month_id: monthId,
              p_label: input.label,
              p_salary_usd: input.salaryUsd,
              p_exchange_rate: input.exchangeRate,
              p_rate_date: input.rateDate,
              p_subs_usd: input.subsUsd,
              p_pay_date_30: input.payDate30,
              p_pay_date_15: input.payDate15,
              p_period_start: input.periodStart
            })
          ).pipe(Effect.asVoid)
        ),

      // ---- expenses ----
      listExpenses: (monthId, opts) => expenses(monthId, opts?.includeDeleted === true),
      getExpense,
      addExpense: (input) =>
        write(
          "expenses",
          run<string>(() =>
            client.rpc("add_expense", {
              p_pay_period_id: input.payPeriodId,
              p_name: input.name,
              p_amount_crc: input.amountCrc,
              p_funded_by: input.fundedBy,
              p_note: input.note,
              p_repeat: input.repeatMonthly
            })
          )
        ),
      updateExpense: (expenseId, patch: ExpensePatch) => update("expenses", expenseId, toColumns(patch)),
      saveExpense: (expenseId, edit) =>
        Effect.flatMap(Effect.andThen(cache.guardWrite, getExpense(expenseId)), (current) => {
          const columns = expenseEditColumns(current, edit, nowIso())
          return Object.keys(columns).length === 0 ? Effect.void : update("expenses", expenseId, columns)
        }),
      setExpensePaid: (expenseId, paid, actualAmountCrc) =>
        Effect.flatMap(Effect.andThen(cache.guardWrite, getExpense(expenseId)), (current) => {
          if (!paid) {
            return current.paidAt === null ? Effect.void : update("expenses", expenseId, { paid_at: null })
          }
          const columns: Record<string, unknown> = current.paidAt === null ? { paid_at: nowIso() } : {}
          if (actualAmountCrc !== undefined) columns.actual_amount_crc = actualAmountCrc
          return Object.keys(columns).length === 0 ? Effect.void : update("expenses", expenseId, columns)
        }),
      setExpenseActualAmount: (expenseId, actualAmountCrc) =>
        update("expenses", expenseId, { actual_amount_crc: actualAmountCrc }),
      deleteExpense: (expenseId) => update("expenses", expenseId, { deleted_at: nowIso() }, (q) => q.is("deleted_at", null)),
      restoreExpense: (expenseId) =>
        update("expenses", expenseId, { deleted_at: null }, (q) => q.not("deleted_at", "is", null)),

      // ---- extra income ----
      getExtraBalance: extraBalance,
      listExtraIncome: (monthId, opts) =>
        cache.cached(
          `extras:${monthId}:${opts?.includeDeleted === true ? "all" : "live"}`,
          run<ReadonlyArray<Row>>(() => {
            let q = client.from("extra_income").select("*").eq("month_id", monthId)
            if (opts?.includeDeleted !== true) q = q.is("deleted_at", null)
            return q.order("created_at")
          }).pipe(Effect.map((rows) => rows.map(toExtraIncome)))
        ),
      addExtraIncome: (input) =>
        write(
          "extra_income",
          run<{ id: string }>(() =>
            client
              .from("extra_income")
              .insert({
                month_id: input.monthId,
                name: input.name.trim(),
                amount_crc: input.amountCrc,
                received_on: input.receivedOn,
                note: input.note
              })
              .select("id")
              .single()
          ).pipe(Effect.map((r) => r.id))
        ),
      updateExtraIncome: (id, patch: ExtraIncomePatch) => update("extra_income", id, toColumns(patch)),
      deleteExtraIncome: (id) => update("extra_income", id, { deleted_at: nowIso() }, (q) => q.is("deleted_at", null)),
      restoreExtraIncome: (id) => update("extra_income", id, { deleted_at: null }, (q) => q.not("deleted_at", "is", null)),

      // ---- base expenses ----
      listBaseExpenses: (opts) =>
        run<ReadonlyArray<Row>>(() => {
          let q = client.from("base_expenses").select("*")
          if (opts?.includeInactive !== true) q = q.eq("active", true)
          return q.order("period_slot", { ascending: false }).order("sort_order").order("name")
        }).pipe(Effect.map((rows) => rows.map(toBaseExpense))),
      addBaseExpense: (input) =>
        write(
          "base_expenses",
          Effect.gen(function*() {
            // sort_order: after the last one of the split (LocalBackend does the same in SQL).
            const last = yield* run<ReadonlyArray<{ sort_order: number }>>(() =>
              client.from("base_expenses").select("sort_order").eq("period_slot", input.periodSlot)
                .order("sort_order", { ascending: false }).limit(1)
            )
            const created = yield* run<{ id: string }>(() =>
              client
                .from("base_expenses")
                .insert({
                  name: input.name.trim(),
                  default_amount_crc: input.defaultAmountCrc,
                  period_slot: input.periodSlot,
                  note: input.note,
                  sort_order: (last[0]?.sort_order ?? 0) + 1
                })
                .select("id")
                .single()
            )
            return created.id
          })
        ),
      updateBaseExpense: (id, patch: BaseExpensePatch) => update("base_expenses", id, toColumns(patch)),
      saveBaseExpense: (id, input) =>
        write(
          "base_expenses",
          run<ReadonlyArray<Row>>(() =>
            client.rpc("update_base_expense", {
              p_id: id,
              p_name: input.name,
              p_default_amount_crc: input.defaultAmountCrc,
              p_period_slot: input.periodSlot,
              p_note: input.note
            })
          ).pipe(Effect.map((rows) => rows.map(toBaseUpdateCount)))
        ),
      getBaseExpenseImpact: (id) =>
        run<ReadonlyArray<Row>>(() => client.rpc("base_expense_impact", { p_base_id: id })).pipe(
          Effect.map((rows) => rows.map(toBaseImpact))
        ),
      makeExpenseRepeat: (expenseId) =>
        write("expenses", run<string>(() => client.rpc("make_expense_repeat", { p_expense_id: expenseId })).pipe(Effect.map(String))),

      // ---- history ----
      getMonthHistory: (monthId) =>
        cache.cached(
          `history:${monthId}`,
          run<ReadonlyArray<Row>>(() => client.rpc("month_history", { p_month_id: monthId })).pipe(
            Effect.map((rows) => rows.map(toHistoryEntry))
          )
        ),
      getHistorySummary: historySummary,
      getChange: (changeId) =>
        run<Row>(() => client.from("change_history").select("*").eq("id", changeId).single()).pipe(Effect.map(toHistoryEntry)),
      getBaseHistory: run<ReadonlyArray<Row>>(() =>
        client
          .from("change_history")
          .select("*")
          .eq("table_name", "base_expenses")
          .order("changed_at", { ascending: false })
          .order("id", { ascending: false })
      ).pipe(Effect.map((rows) => rows.map(toHistoryEntry))),
      undoChange: (changeId) =>
        write("changes", run<number>(() => client.rpc("undo_change", { p_change_id: changeId })).pipe(Effect.map(Number))),

      // ---- comparison ----
      getMonthComparison: (monthId) =>
        cache.cached(
          `comparison:${monthId}`,
          run<ReadonlyArray<Row>>(() => client.rpc("month_comparison", { p_month_id: monthId })).pipe(
            Effect.map((rows) => rows.map(toComparisonRow))
          )
        ),
      previewMonthComparison: (periodStart, excludeBaseIds) =>
        run<ReadonlyArray<Row>>(() =>
          client.rpc("month_comparison_preview", { p_period_start: periodStart, p_exclude_base_ids: [...excludeBaseIds] })
        ).pipe(Effect.map((rows) => rows.map(toComparisonRow))),

      // ---- groceries ----
      getShoppingOverview: Effect.gen(function*() {
        yield* sendWaiting
        const overview = yield* cache.cached("shopping-overview", readShoppingOverview)
        const waiting = yield* loadTicks
        if (Object.keys(waiting).length === 0) return overview
        // Offline: each card shows its list as the ticks on this device left it.
        const open = yield* Effect.forEach(overview.open, (list) =>
          Effect.map(cache.kept<ShoppingListDetail>(listCopy(list.id)), (detail) =>
            detail === undefined ? list : applyPendingTicks({ ...detail, list }, waiting, null, nowIso()).list))
        return { ...overview, open }
      }),
      listShoppingLists: (state) =>
        cache.cached(
          `shopping-lists:${state}`,
          run<ReadonlyArray<Row>>(() => client.from("grocery_lists").select("*").eq("state", state).order("list_position"))
            .pipe(Effect.map((rows) => rows.map(toShoppingList)))
        ),
      listMonthShoppingLists: (monthId) =>
        cache.cached(
          `month-shopping-lists:${monthId}`,
          run<ReadonlyArray<Row>>(() => client.rpc("month_grocery_lists", { p_month_id: monthId }))
            .pipe(Effect.map((rows) => rows.map(toShoppingList)))
        ),
      getShoppingList: (listId) =>
        Effect.gen(function*() {
          yield* sendWaiting
          const detail = yield* cache.cached(listCopy(listId), readShoppingList(listId))
          return applyPendingTicks(detail, yield* loadTicks, yield* myName, nowIso())
        }),
      listPayPeriodChoices: run<ReadonlyArray<Row>>(() =>
        client.from("grocery_pay_period_choices").select("*").order("choice_position")
      ).pipe(Effect.map((rows) => rows.map(toPayPeriodChoice))),
      createShoppingList: (input) =>
        write("grocery_trips", run<string>(() => client.rpc("grocery_create_list", createListParams(input))).pipe(Effect.map(String))),
      updateShoppingList: (listId, input) =>
        update("grocery_trips", listId, { name: input.name.trim(), pay_period_id: input.payPeriodId }),
      deleteShoppingList: (listId) => update("grocery_trips", listId, { deleted_at: nowIso() }, (q) => q.is("deleted_at", null)),
      restoreShoppingList: (listId) =>
        update("grocery_trips", listId, { deleted_at: null }, (q) => q.not("deleted_at", "is", null)),
      suggestProducts: (listId, query) =>
        run<ReadonlyArray<Row>>(() => client.rpc("grocery_suggestions", { p_list_id: listId, p_query: query }))
          .pipe(Effect.map((rows) => rows.map(toProductSuggestion))),
      addToShoppingList: (listId, input, always) =>
        write(
          "grocery_trip_items",
          run<string>(() => client.rpc("grocery_add_to_list", addToListParams(listId, input, always))).pipe(Effect.map(String))
        ),
      updateShoppingLine: (lineId, input) => update("grocery_trip_items", lineId, groceryColumns(input)),
      removeShoppingLine: (lineId) =>
        update("grocery_trip_items", lineId, { removed_at: nowIso() }, (q) => q.is("removed_at", null)),
      restoreShoppingLine: (lineId) =>
        update("grocery_trip_items", lineId, { removed_at: null }, (q) => q.not("removed_at", "is", null)),
      // Online: sent at once. No signal (or the request fails for lack of network): kept and shown.
      setLineChecked: (lineId, checked) =>
        Effect.gen(function*() {
          const waiting = yield* loadTicks
          const queue = Effect.suspend(() => {
            waiting[lineId] = checked
            return saveTicks
          })
          if (yield* cache.offlineNow) {
            yield* queue
          } else {
            delete waiting[lineId]
            yield* sendTick(lineId, checked).pipe(Effect.catchIf(cache.isNetwork, () => queue))
          }
          yield* notify({ source: "self", table: "grocery_trip_items" })
        }),
      listFinishTargets: (listId, paidCrc) =>
        run<ReadonlyArray<Row>>(() =>
          client.rpc("grocery_finish_targets", { p_list_id: listId, p_paid_crc: paidCrc }).order("target_position")
        ).pipe(Effect.map((rows) => rows.map(toFinishTarget))),
      getExpenseLists: (expenseId) =>
        cache.cached(
          `expense-lists:${expenseId}`,
          Effect.all({
            lists: run<ReadonlyArray<Row>>(() => client.rpc("expense_grocery_lists", { p_expense_id: expenseId })),
            notes: run<ReadonlyArray<Row>>(() => client.from("expense_grocery_notes").select("*").eq("expense_id", expenseId))
          }, { concurrency: "unbounded" }).pipe(Effect.map(({ lists, notes }) => toExpenseLists(lists, notes[0])))
        ),
      // Waiting ticks go first, so the finished list has them.
      finishShoppingList: (listId, input) =>
        write(
          "grocery_trips",
          Effect.andThen(flushTicks, run<unknown>(() => client.rpc("grocery_finish_list", finishListParams(listId, input))).pipe(Effect.asVoid))
        ),
      getUsualList: cache.cached(
        "usual-list:v2",
        Effect.all({
          items: run<ReadonlyArray<Row>>(() =>
            client.from("grocery_list_items").select("*").eq("active", true).order("sort_order").order("created_at")),
          summary: run<ReadonlyArray<Row>>(() => client.from("grocery_lists_summary").select("*")),
          stores: run<ReadonlyArray<Row>>(() => client.from("grocery_list_by_store").select("*"))
        }, { concurrency: "unbounded" }).pipe(Effect.map(({ items, stores, summary }) => toUsualList(items, summary[0], stores)))
      ),
      listStoreSpending: run<ReadonlyArray<Row>>(() =>
        client.from("grocery_store_spending").select("*").order("month", { ascending: false }).order("sort_order"))
        .pipe(Effect.map((rows) => rows.map(toStoreSpending))),
      listGroceryStores: cache.cached(
        "grocery-stores:all",
        run<ReadonlyArray<Row>>(() => client.from("grocery_stores").select("*").order("sort_order").order("name"))
          .pipe(Effect.map((rows) => rows.map(toGroceryStore)))
      ),
      addGroceryStore: (input) =>
        write(
          "grocery_stores",
          Effect.gen(function*() {
            const last = yield* run<ReadonlyArray<{ sort_order: number }>>(() =>
              client.from("grocery_stores").select("sort_order").order("sort_order", { ascending: false }).limit(1)
            )
            const created = yield* run<{ id: string }>(() =>
              client.from("grocery_stores").insert({ name: input.name.trim(), color: input.color, sort_order: (last[0]?.sort_order ?? 0) + 1 })
                .select("id").single()
            )
            return created.id
          })
        ),
      updateGroceryStore: (storeId, input) => update("grocery_stores", storeId, { name: input.name.trim(), color: input.color }),
      setGroceryStoreActive: (storeId, active) => update("grocery_stores", storeId, { active }),
      addUsualProduct: (input) =>
        write(
          "grocery_items",
          Effect.gen(function*() {
            const last = yield* run<ReadonlyArray<{ sort_order: number }>>(() =>
              client.from("grocery_items").select("sort_order").order("sort_order", { ascending: false }).limit(1)
            )
            const created = yield* run<{ id: string }>(() =>
              client.from("grocery_items").insert({ ...groceryColumns(input), sort_order: (last[0]?.sort_order ?? 0) + 1 })
                .select("id").single()
            )
            return created.id
          })
        ),
      updateUsualProduct: (itemId, input) => update("grocery_items", itemId, groceryColumns(input)),
      setUsualProductActive: (itemId, active) => update("grocery_items", itemId, { active }),

      // ---- notes ----
      // Reads are saved for offline like the month; every note write is refused offline
      // (cache.guardWrite in `write` / `update`), as on the Mes screen. Only grocery ticks queue.
      getNoteBoard: (scope) =>
        cache.cached(
          `notes:${scope.kind === "month" ? `month:${scope.monthId}` : `trip:${scope.tripId}`}`,
          Effect.all({
            notes: run<ReadonlyArray<Row>>(() =>
              scope.kind === "month"
                ? client.rpc("month_notes", { p_month_id: scope.monthId })
                : client.rpc("trip_notes", { p_trip_id: scope.tripId })
            ),
            info: run<ReadonlyArray<Row>>(() =>
              client.rpc("note_board_info", {
                p_month_id: scope.kind === "month" ? scope.monthId : null,
                p_trip_id: scope.kind === "trip" ? scope.tripId : null
              })
            )
          }, { concurrency: "unbounded" }).pipe(Effect.map(({ info, notes }) => toNoteBoard(notes, info[0])))
        ),
      getNote: (noteId) =>
        cache.cached(
          `note:${noteId}`,
          run<Row>(() => client.from("note_list").select("*").eq("id", noteId).single()).pipe(Effect.map(toNote))
        ),
      getNoteHistory: (noteId) =>
        cache.cached(
          `note-history:${noteId}`,
          run<ReadonlyArray<Row>>(() => client.rpc("note_history", { p_note_id: noteId })).pipe(
            Effect.map((rows) => rows.map(toHistoryEntry))
          )
        ),
      addNote: (scope, input) =>
        write(
          "notes",
          run<{ id: string }>(() =>
            client
              .from("notes")
              .insert({
                ...noteColumns(input),
                month_id: scope.kind === "month" ? scope.monthId : null,
                grocery_trip_id: scope.kind === "trip" ? scope.tripId : null
              })
              .select("id")
              .single()
          ).pipe(Effect.map((r) => r.id))
        ),
      updateNote: (noteId, input) =>
        Effect.flatMap(
          Effect.andThen(cache.guardWrite, run<Row>(() => client.from("note_list").select("*").eq("id", noteId).single())),
          (row) => {
            const columns = noteEditColumns(toNote(row), input)
            return Object.keys(columns).length === 0 ? Effect.void : update("notes", noteId, columns)
          }
        ),
      // Idempotent: already "lista" keeps its time (database rule), already open stays open.
      setNoteDone: (noteId, done) => update("notes", noteId, { done_at: done ? nowIso() : null }),
      deleteNote: (noteId) => update("notes", noteId, { deleted_at: nowIso() }, (q) => q.is("deleted_at", null)),
      restoreNote: (noteId) => update("notes", noteId, { deleted_at: null }, (q) => q.not("deleted_at", "is", null)),

      // ---- assistant ----
      // Never from the offline copy: a conversation needs the connection anyway.
      getAssistantConversation: run<string>(() => client.rpc("assistant_current_conversation")).pipe(
        Effect.flatMap((id) => run<Row>(() => client.from("assistant_conversations").select("*").eq("id", id).single())),
        Effect.map(toAssistantConversation)
      ),
      saveAssistantConversation: (conversationId, messages, descriptions) =>
        update("assistant_conversations", conversationId, { messages, descriptions }),
      startAssistantConversation: write("assistant_conversations", run<string>(() => client.rpc("assistant_new_conversation"))),
      listAssistantMemory: run<ReadonlyArray<Row>>(() =>
        client.from("assistant_memory").select("*").is("deleted_at", null).order("created_at").order("id")
      ).pipe(Effect.map((rows) => rows.map(toAssistantMemory))),
      addAssistantMemory: (content) =>
        write(
          "assistant_memory",
          run<{ id: string }>(() => client.from("assistant_memory").insert({ content: content.trim() }).select("id").single())
            .pipe(Effect.map((r) => r.id))
        ),
      deleteAssistantMemory: (memoryId) =>
        update("assistant_memory", memoryId, { deleted_at: nowIso() }, (q) => q.is("deleted_at", null)),
      getAssistantStatus: run<ReadonlyArray<Row>>(() => client.from("assistant_status").select("*")).pipe(
        Effect.map((rows) => toAssistantStatus(rows[0]))
      ),
      updateAssistantSettings: (patch) => {
        const columns = assistantSettingsColumns(patch)
        return Object.keys(columns).length === 0
          ? Effect.void
          : write(
            "assistant_settings",
            run<ReadonlyArray<{ id: boolean }>>(() => client.from("assistant_settings").update(columns).eq("id", true).select("id"))
              .pipe(Effect.flatMap((rows) => expectRow(rows, "assistant_settings")))
          )
      },
      assistantComplete: (request) =>
        Effect.flatMap(Effect.andThen(cache.guardWrite, currentSession), (session) =>
          session === null
            ? Effect.fail(new BackendError({ reason: "auth", message: "not signed in" }))
            : Effect.tryPromise({
              try: () =>
                complete(
                  {
                    baseURL: options.url + "/functions/v1/assistant",
                    headers: { Authorization: "Bearer " + session.access_token, apikey: options.publishableKey }
                  },
                  request
                ),
              catch: toBackendError
            })),

      // ---- live updates ----
      changes: Stream.fromPubSub(changesHub),
      connection: cache.connection
    }
    return service
  })

export const layer = (options: SupabaseBackendOptions): Layer.Layer<Backend, never, Reactivity.Reactivity> =>
  Layer.effect(
    Backend,
    Effect.gen(function*() {
      const client = createClient(options.url, options.publishableKey, {
        auth: {
          flowType: "pkce",          // ?code= in the query string, so it does not clash with hash routes
          detectSessionInUrl: true,
          persistSession: true,
          autoRefreshToken: true
        }
      })
      const link = options.linkSession
      if (link !== undefined && link !== null) {
        // A refused or expired token just leaves the person on the sign-in screen.
        yield* Effect.promise(() =>
          client.auth.setSession({ access_token: link.accessToken, refresh_token: link.refreshToken }).then(() => undefined, () => undefined)
        )
      }
      return yield* makeSupabaseBackend(client, options)
    })
  )
