// SupabaseBackend against a FAKE supabase-js client (testing/FakeSupabase.ts). What this proves:
// the Backend's own logic (auth error mapping, session restore, the Realtime channel's life
// cycle, the offline cache and the write guard). What it cannot prove: the real Supabase
// project (GoTrue, PostgREST, Realtime); see docs/SETUP.md › Verification checklist.
import { applyPendingTicks, type ShoppingList } from "#domain/Groceries"
import { toShoppingListDetail } from "./groceryRows.ts"
import { BudgetKeys } from "#domain/Budget"
import { Effect, Exit, Fiber, Option, Scope, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { describe, expect, it } from "vitest"
import type { BackendShape, ChangeNotice, ConnectionState } from "./Backend.ts"
import { memorySnapshotStore, type SnapshotStore } from "./OfflineCache.ts"
import { makeSupabaseBackend, REALTIME_CHANNEL, toAuthError } from "./SupabaseBackend.ts"
import { type FakeQuery, type FakeResult, type FakeSession, makeFakeSupabase, settle } from "./testing/FakeSupabase.ts"

const DAVID = { id: "00000000-0000-4000-8000-00000000da71", name: "David", email: "david@example.test" }
const PAU_ID = "00000000-0000-4000-8000-0000000000a0"
const MONTH = "11111111-1111-4111-8111-111111111111"
const session = (user = DAVID): FakeSession => ({ access_token: "jwt", user: { id: user.id, email: user.email } })

/** A tiny PostgREST: enough rows for the Mes view of one month. */
const handle = (overrides: Partial<Record<string, FakeResult>> = {}) => (q: FakeQuery): FakeResult => {
  const override = overrides[`${q.kind}:${q.table}`]
  if (override !== undefined) return override
  if (q.kind === "update") return { data: [{ id: "x" }] }
  switch (q.table) {
    case "profiles":
      return { data: { id: DAVID.id, name: DAVID.name } }
    case "month_summary":
      return q.single
        ? { data: { month_id: MONTH, label: "Diciembre 2026", period_start: "2026-12-01", salary_crc: 1733100, remaining: 676300 } }
        : { data: [{ id: MONTH, label: "Diciembre 2026", period_start: "2026-12-01", closed_at: null, remaining: 676300 }] }
    case "pay_period_summary":
      return { data: [{ pay_period_id: "p30", month_id: MONTH, slot: 30, pay_date: "2026-11-30" }] }
    case "month_expenses":
      return q.single
        ? { data: { id: "e1", month_id: MONTH, pay_period_id: "p30", slot: 30, name: "Agua", amount_crc: 8000, paid_at: null } }
        : { data: [{ id: "e1", month_id: MONTH, pay_period_id: "p30", slot: 30, name: "Agua", amount_crc: 8000, paid_at: null }] }
    case "extra_balance":
      return { data: { month_id: MONTH, carried_in: 0, received: 0, used: 0, available: 0 } }
    case "change_history":
      return q.single
        ? { data: { id: 42, month_id: MONTH, table_name: "expenses", action: "updated", row_name: "Agua", changed_by: PAU_ID, changed_by_name: "Pau", changed_at: "2026-11-30T21:41:00Z", fields: [] } }
        : { data: [], count: 3 }
    default:
      return { data: [], count: 0 }
  }
}

interface Harness {
  readonly backend: BackendShape
  readonly fake: ReturnType<typeof makeFakeSupabase>
  readonly invalidations: () => number
  readonly scope: Scope.Closeable
  readonly online: { value: boolean }
}

const harness = async (
  options: Partial<Parameters<typeof makeFakeSupabase>[0]> = {},
  extra: { readonly store?: SnapshotStore; readonly online?: boolean } = {}
): Promise<Harness> => {
  const fake = makeFakeSupabase({ session: session(), handle: handle(), ...options })
  const scope = await Effect.runPromise(Scope.make())
  const online = { value: extra.online ?? true }
  if (!online.value) fake.network.down = true
  let count = 0
  const backend = await Effect.runPromise(
    Effect.gen(function*() {
      const reactivity = yield* Reactivity.Reactivity
      reactivity.registerUnsafe(BudgetKeys, () => count++)
      return yield* makeSupabaseBackend(fake.client, {
        url: "https://fake.supabase.test",
        publishableKey: "fake",
        snapshots: extra.store ?? memorySnapshotStore(),
        browserOnline: () => online.value
      })
    }).pipe(Effect.provide(Reactivity.layer), Scope.provide(scope))
  )
  await settle()
  return { backend, fake, invalidations: () => count, scope, online }
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const failure = async <A, E>(effect: Effect.Effect<A, E>) => {
  const exit = await Effect.runPromiseExit(effect)
  if (Exit.isSuccess(exit)) throw new Error("expected a failure")
  return exit.cause.reasons.find((r) => r._tag === "Fail")?.error as { reason: string }
}
const collect = <A>(stream: Stream.Stream<A>, n: number) => Effect.runFork(Stream.runCollect(Stream.take(stream, n)))

describe("SupabaseBackend auth (fake supabase-js client)", () => {
  it("restores a stored session on start: currentUser reads the household profile", async () => {
    const { backend } = await harness()
    const user = await run(backend.currentUser)
    expect(Option.getOrThrow(user)).toEqual({ id: DAVID.id, name: "David", email: DAVID.email })
  })

  it("no stored session: signed out", async () => {
    const { backend } = await harness({ session: null })
    expect(Option.isNone(await run(backend.currentUser))).toBe(true)
  })

  it("an account without a household profile is refused (not_allowed)", async () => {
    const { backend } = await harness({ handle: handle({ "select:profiles": { data: null } }) })
    expect((await failure(backend.currentUser)).reason).toBe("not_allowed")
  })

  it("magic link: a refused address looks exactly like a sent email; rate limits and offline are told apart", async () => {
    const otp = (email: string) =>
      email === "nadie@example.test"
        ? { name: "AuthApiError", message: "Signups not allowed for otp", status: 422, code: "otp_disabled" }
        : email === "rapido@example.test"
        ? { name: "AuthApiError", message: "email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" }
        : null
    const { backend, fake } = await harness({ session: null, otp })
    await run(backend.sendMagicLink("david@example.test", "https://app.test/"))
    await run(backend.sendMagicLink("nadie@example.test", "https://app.test/")) // no error: nothing revealed
    expect((await failure(backend.sendMagicLink("rapido@example.test", "https://app.test/"))).reason).toBe("rate_limited")
    fake.network.down = true
    expect((await failure(backend.sendMagicLink("david@example.test", "https://app.test/"))).reason).toBe("network")
  })

  it("6-digit code: an expired or wrong code is 'expired'; a good code signs in and refreshes", async () => {
    const verify = (_email: string, token: string) =>
      token === "123456"
        ? { session: session() }
        : { name: "AuthApiError", message: "Token has expired or is invalid", status: 403, code: "otp_expired" }
    const { backend, invalidations } = await harness({ session: null, verify })
    expect((await failure(backend.verifyEmailCode("david@example.test", "000000"))).reason).toBe("expired")
    const before = invalidations()
    expect(await run(backend.verifyEmailCode("david@example.test", " 123456 "))).toMatchObject({ name: "David" })
    expect(invalidations()).toBeGreaterThan(before)
  })

  it("password: a wrong password and an unknown address both read 'auth'; a good one signs in and refreshes", async () => {
    const password = (email: string, pw: string) =>
      email === "david@example.test" && pw === "una clave larga"
        ? { session: session() }
        : { name: "AuthApiError", message: "Invalid login credentials", status: 400, code: "invalid_credentials" }
    const { backend, fake, invalidations } = await harness({ session: null, password })
    expect((await failure(backend.signInWithPassword("david@example.test", "otra"))).reason).toBe("auth")
    expect((await failure(backend.signInWithPassword("nadie@example.test", "una clave larga"))).reason).toBe("auth")
    const before = invalidations()
    // The address is trimmed, the password is not.
    expect(await run(backend.signInWithPassword(" david@example.test ", "una clave larga"))).toMatchObject({ name: "David" })
    expect(invalidations()).toBeGreaterThan(before)
    expect(Option.isSome(await run(backend.currentUser))).toBe(true)
    fake.network.down = true
    expect((await failure(backend.signInWithPassword("david@example.test", "una clave larga"))).reason).toBe("network")
  })

  it("hasPassword and setPassword: offered until one is set; a weak one is 'invalid'; nothing is sent offline", async () => {
    const updateUser = (attributes: { readonly password?: string }) =>
      attributes.password === "12345678"
        ? { name: "AuthWeakPasswordError", message: "Password is too weak", status: 422, code: "weak_password" }
        : null
    const { backend, fake, online } = await harness({ updateUser })
    expect(await run(backend.hasPassword)).toBe(false)
    expect((await failure(backend.setPassword("12345678"))).reason).toBe("invalid")
    expect(await run(backend.hasPassword)).toBe(false)
    await run(backend.setPassword("una clave larga"))
    expect(fake.updateUserCalls.at(-1)).toEqual({ password: "una clave larga", data: { has_password: true } })
    expect(await run(backend.hasPassword)).toBe(true)
    online.value = false
    const calls = fake.updateUserCalls.length
    expect((await failure(backend.setPassword("otra clave larga"))).reason).toBe("offline")
    expect(fake.updateUserCalls).toHaveLength(calls)
    // Signed out: nothing to offer.
    const signedOut = await harness({ session: null })
    expect(await run(signedOut.backend.hasPassword)).toBe(true)
  })

  it("toAuthError maps GoTrue errors", () => {
    expect(toAuthError({ code: "weak_password", message: "Password is too weak" }).reason).toBe("invalid")
    expect(toAuthError({ code: "invalid_credentials", message: "Invalid login credentials", status: 400 }).reason).toBe("auth")
    expect(toAuthError({ status: 429, message: "x" }).reason).toBe("rate_limited")
    expect(toAuthError({ code: "otp_expired", message: "Email link is invalid or has expired" }).reason).toBe("expired")
    expect(toAuthError({ code: "otp_disabled", message: "Signups not allowed for otp" }).reason).toBe("not_allowed")
    expect(toAuthError({ name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 }).reason).toBe("network")
    expect(toAuthError({ message: "something else" }).reason).toBe("auth")
  })

  it("sign-out removes the session on this device only (works offline too)", async () => {
    const { backend, fake } = await harness()
    await run(backend.signOut)
    expect(fake.signOutCalls).toEqual([{ scope: "local" }])
    expect(Option.isNone(await run(backend.currentUser))).toBe(true)
  })
})

describe("SupabaseBackend realtime (fake supabase-js client)", () => {
  it("opens one channel on public.changes INSERT while signed in, and removes it on sign-out", async () => {
    const { backend, fake } = await harness()
    expect(fake.open()).toHaveLength(1)
    const channel = fake.open()[0]!
    expect(channel.name).toBe(REALTIME_CHANNEL)
    expect(channel.bindings.map((b) => [b.type, b.filter])).toEqual([
      ["postgres_changes", { event: "INSERT", schema: "public", table: "changes" }],
      // The grocery tables are not in `changes`: they are listened to themselves.
      ["postgres_changes", { event: "*", schema: "public", table: "grocery_trip_items" }],
      ["postgres_changes", { event: "*", schema: "public", table: "grocery_trips" }],
      ["postgres_changes", { event: "*", schema: "public", table: "grocery_items" }]
    ])
    await run(backend.signOut)
    await settle()
    expect(fake.open()).toHaveLength(0)
    // Signing in again opens a fresh one.
    fake.setSession(session(), "SIGNED_IN")
    await settle()
    expect(fake.open()).toHaveLength(1)
  })

  it("no session at start: no channel until SIGNED_IN", async () => {
    const { fake } = await harness({ session: null })
    expect(fake.open()).toHaveLength(0)
    fake.setSession(session(), "SIGNED_IN")
    await settle()
    expect(fake.open()).toHaveLength(1)
    // A token refresh keeps the same channel (supabase-js passes the new JWT to Realtime itself).
    fake.setSession(session(), "TOKEN_REFRESHED")
    await settle()
    expect(fake.channels).toHaveLength(1)
  })

  it("a change by the other person is a remote notice with its change id; our own is not repeated", async () => {
    const { backend, fake, invalidations } = await harness()
    const notices = collect(backend.changes, 1)
    await settle()
    const before = invalidations()
    fake.insertChange({ id: 41, table_name: "expenses", month_id: MONTH, changed_by: DAVID.id })
    fake.insertChange({ id: 42, table_name: "expenses", month_id: MONTH, changed_by: PAU_ID })
    const [notice] = await run(Fiber.join(notices))
    expect(notice).toEqual<ChangeNotice>({ source: "remote", table: "expenses", monthId: MONTH, changeId: 42, changedBy: PAU_ID })
    expect(invalidations()).toBe(before + 1)
    // The "Actualizado" notice reads that row from change_history.
    expect(await run(backend.getChange(42))).toMatchObject({ id: 42, changedByName: "Pau", rowName: "Agua" })
  })

  it("every (re)SUBSCRIBED refreshes the screens, so changes missed while disconnected show up", async () => {
    const { fake, invalidations } = await harness()
    const before = invalidations()
    fake.status("CHANNEL_ERROR")
    fake.status("SUBSCRIBED")
    expect(invalidations()).toBe(before + 1)
  })

  it("closing the Layer's scope unsubscribes from auth and removes the channel", async () => {
    const { fake, scope } = await harness()
    expect(fake.open()).toHaveLength(1)
    await run(Scope.close(scope, Exit.void))
    expect(fake.open()).toHaveLength(0)
    fake.setSession(session(), "SIGNED_IN")
    await settle()
    expect(fake.open()).toHaveLength(0)
  })
})

describe("SupabaseBackend offline reading (fake supabase-js client, network failure simulated)", () => {
  it("serves the last loaded month read-only and refuses every write without sending it", async () => {
    const { backend, fake, online } = await harness()
    const connection: Array<ConnectionState> = []
    Effect.runFork(Stream.runForEach(backend.connection, (c) => Effect.sync(() => connection.push(c))))
    // Online: load the month (saved as a snapshot).
    await run(backend.currentUser)
    const view = await run(backend.getMonthView(MONTH))
    const months = await run(backend.listMonths)
    expect(view.summary.label).toBe("Diciembre 2026")

    // The network goes away.
    fake.network.down = true
    online.value = false
    const sent = fake.queries.length
    expect(await run(backend.getMonthView(MONTH))).toEqual(view)
    expect(await run(backend.listMonths)).toEqual(months)
    expect(connection.at(-1)?.online).toBe(false)
    expect(connection.at(-1)?.cachedAt).not.toBeNull()

    // Writes: refused up front with "offline", nothing reaches the client (no silent queueing).
    const queriesBeforeWrites = fake.queries.length
    expect((await failure(backend.setExpensePaid("e1", true))).reason).toBe("offline")
    expect((await failure(backend.updateMonth(MONTH, { subsUsd: 1 }))).reason).toBe("offline")
    expect((await failure(backend.addExpense({
      payPeriodId: "p30", name: "Pan", amountCrc: 1000, fundedBy: "salary", note: null, repeatMonthly: false
    }))).reason).toBe("offline")
    expect(fake.queries.length).toBe(queriesBeforeWrites)
    expect(fake.queries.slice(sent).every((q) => q.kind === "select" || q.kind === "rpc")).toBe(true)

    // A month never loaded is not invented.
    expect((await failure(backend.getMonthView("another-month"))).reason).toBe("offline")

    // Reopening the app offline: the session is on the phone, the profile is not reachable.
    expect(Option.getOrThrow(await run(backend.currentUser)).name).toBe("David")

    // Back online: the next read is live again.
    fake.network.down = false
    online.value = true
    await run(backend.getMonthView(MONTH))
    expect(connection.at(-1)).toEqual({ online: true, cachedAt: null })
    await run(backend.setExpensePaid("e1", true))
    expect(fake.queries.at(-1)).toMatchObject({ kind: "update", table: "expenses" })
  })

  it("the app reopened with the phone offline: remembered user and saved month at once, no network wait", async () => {
    const store = memorySnapshotStore()
    const first = await harness({}, { store })
    await run(first.backend.currentUser)
    const view = await run(first.backend.getMonthView(MONTH))
    const months = await run(first.backend.listMonths)

    const again = await harness({}, { store, online: false })
    const sent = again.fake.queries.length
    expect(Option.getOrThrow(await run(again.backend.currentUser)).name).toBe("David")
    expect(await run(again.backend.listMonths)).toEqual(months)
    expect(await run(again.backend.getMonthView(MONTH))).toEqual(view)
    expect(again.fake.queries.length).toBe(sent) // served from the saved copy without trying the network
    expect((await failure(again.backend.closeMonth(MONTH))).reason).toBe("offline")
  })

  it("sign-out forgets the saved copies", async () => {
    const { backend, fake } = await harness()
    await run(backend.currentUser)
    await run(backend.getMonthView(MONTH))
    await run(backend.signOut)
    fake.setSession(session(), "SIGNED_IN")
    fake.network.down = true
    expect((await failure(backend.getMonthView(MONTH))).reason).toBe("network")
  })
})

describe("SupabaseBackend groceries (fake supabase-js client)", () => {
  /** A tiny grocery database behind the fake client: two open lists, ticks applied when an update arrives. */
  const groceries = () => {
    const checked: Record<string, string | null> = { a: null, b: null, c: null }
    const all = [
      { id: "a", trip_id: "t1", item_id: "g1", name: "Arroz", quantity: "2 kg", unit_price_crc: 3200, price_crc: 3200, sort_order: 1 },
      { id: "b", trip_id: "t1", item_id: null, name: "Pollo", quantity: null, unit_price_crc: 9000, price_crc: 9000, sort_order: 2 },
      { id: "c", trip_id: "t2", item_id: null, name: "Queque", quantity: null, unit_price_crc: 5000, price_crc: 5000, sort_order: 1 }
    ]
    const lines = (ids: ReadonlyArray<unknown>) =>
      all.filter((l) => ids.includes(l.trip_id)).map((l) => ({ ...l, checked_at: checked[l.id], checked_by_name: checked[l.id] ? "David" : null }))
    const sum = (rows: ReadonlyArray<{ price_crc: number }>) => rows.reduce((n, r) => n + r.price_crc, 0)
    const list = (id: string, name: string, position: number) => {
      const mine = lines([id])
      const inCart = mine.filter((l) => l.checked_at !== null)
      return {
        list_id: id, name, state: "open", started_at: "2026-11-30T21:00:00Z", list_position: position, item_count: mine.length, checked_count: inCart.length,
        unpriced_count: 0, total_estimated: sum(mine), in_cart: sum(inCart), left_to_buy: sum(mine) - sum(inCart)
      }
    }
    const lists = () => [list("t1", "Quincena", 1), list("t2", "Fiesta", 2)]
    const fallback = handle()
    return (q: FakeQuery): FakeResult => {
      const filter = (column: string) => q.filters.find(([c]) => c === column)?.[2]
      if (q.table === "grocery_trip_list") return { data: lines([filter("trip_id")].flat()) }
      if (q.table === "grocery_lists" && q.single) return { data: lists().find((l) => l.list_id === filter("list_id")) ?? null }
      if (q.table === "grocery_lists") return { data: filter("state") === "open" ? lists() : [] }
      if (q.table === "expense_grocery_notes") return { data: [{ expense_id: filter("expense_id"), real_crc: 10400, hand_crc: 400 }] }
      if (q.kind === "rpc" && q.table === "expense_grocery_lists") return { data: [] }
      if (q.table === "grocery_lists_summary") return { data: [{ open_count: 2, finished_count: 0, deleted_count: 0, usual_count: 0, usual_unpriced_count: 0, usual_total: 0 }] }
      if (q.kind === "update" && q.table === "grocery_trip_items") {
        const id = String(filter("id"))
        if (id === "gone") return { data: [], error: { message: "this shopping trip is finished", code: "23514" } }
        checked[id] = (q.values as { checked_at: string | null }).checked_at
        return { data: [{ id }] }
      }
      if (q.kind === "rpc" && /^grocery_(create_list|add_to_list|finish_list)$/.test(q.table)) return { data: "new-id" }
      return fallback(q)
    }
  }
  const tickUpdates = (fake: Harness["fake"]) =>
    fake.queries.filter((q) => q.kind === "update" && q.table === "grocery_trip_items").map((q) => String(q.filters.find(([c]) => c === "id")?.[2]))
  const figures = (l: ShoppingList) => [l.name, l.checkedCount, l.inCart, l.leftToBuy]

  it("online: reading creates nothing; a tick is sent at once and the totals come from the database", async () => {
    const { backend, fake, invalidations } = await harness({ handle: groceries() })
    expect((await run(backend.getShoppingOverview)).open.map(figures)).toEqual([["Quincena", 0, 0, 12200], ["Fiesta", 0, 0, 5000]])
    expect(fake.queries.filter((q) => q.kind !== "select")).toEqual([])
    const before = invalidations()
    await run(backend.setLineChecked("a", true))
    expect(tickUpdates(fake)).toEqual(["a"])
    expect(invalidations()).toBe(before + 1)
    const detail = await run(backend.getShoppingList("t1"))
    expect([figures(detail.list), detail.pendingSync]).toEqual([["Quincena", 1, 3200, 9000], 0])
    expect(detail.items.map((i) => [i.name, i.checkedAt !== null, i.checkedByName])).toEqual([["Arroz", true, "David"], ["Pollo", false, null]])
  })

  it("no signal: ticks on two lists are kept on the device and shown on each; back online they are sent in order", async () => {
    const store = memorySnapshotStore()
    const { backend, fake, online } = await harness({ handle: groceries() }, { store })
    await run(backend.currentUser)
    // Only the overview was seen: both lists were kept with their lines, so either one opens offline.
    await run(backend.getShoppingOverview)
    online.value = false
    fake.network.down = true
    await run(backend.setLineChecked("b", true))
    await run(backend.setLineChecked("c", true))
    await run(backend.setLineChecked("a", true))
    await run(backend.setLineChecked("a", false))
    expect(tickUpdates(fake)).toEqual([])
    const [one, two] = [await run(backend.getShoppingList("t1")), await run(backend.getShoppingList("t2"))]
    expect([figures(one.list), one.pendingSync, figures(two.list), two.pendingSync]).toEqual([["Quincena", 1, 9000, 3200], 2, ["Fiesta", 1, 5000, 0], 1])
    expect(one.items.map((i) => [i.name, i.checkedAt !== null, i.checkedByName])).toEqual([["Arroz", false, null], ["Pollo", true, "David"]])
    expect((await run(backend.getShoppingOverview)).open.map(figures)).toEqual([["Quincena", 1, 9000, 3200], ["Fiesta", 1, 5000, 0]])
    // Every other grocery write is refused as usual: nothing else is queued.
    const product = { name: "Sal", quantity: null, unitPriceCrc: null, note: null }
    for (const write of [
      backend.addToShoppingList("t1", product, false),
      backend.createShoppingList({ name: null, payPeriodId: null, from: "empty", copyOf: null }),
      backend.updateShoppingList("t1", { name: "x", payPeriodId: null }),
      backend.deleteShoppingList("t1"),
      backend.finishShoppingList("t1", { paidCrc: null, expenseId: null, newExpense: null })
    ]) expect((await failure(write as typeof backend.signOut)).reason).toBe("offline")

    // A new start of the app while still offline: the waiting ticks survive (they are on the device).
    const again = await harness({ handle: groceries() }, { store, online: false })
    await run(again.backend.currentUser)
    expect((await run(again.backend.getShoppingList("t2"))).pendingSync).toBe(1)

    online.value = true
    fake.network.down = false
    expect((await run(backend.getShoppingOverview)).open.map(figures)).toEqual([["Quincena", 1, 9000, 3200], ["Fiesta", 1, 5000, 0]])
    expect(tickUpdates(fake)).toEqual(["b", "c", "a"])
    expect((await run(backend.getShoppingList("t1"))).pendingSync).toBe(0)
  })

  it("a waiting tick the database refuses (the list was finished meanwhile) is dropped, not retried forever", async () => {
    const { backend, fake, online } = await harness({ handle: groceries() })
    await run(backend.currentUser)
    await run(backend.getShoppingOverview)
    online.value = false
    await run(backend.setLineChecked("gone", true))
    online.value = true
    await run(backend.getShoppingOverview)
    await run(backend.getShoppingList("t1"))
    expect(tickUpdates(fake)).toEqual(["gone"])
  })

  it("the operations: the functions and columns, by name", async () => {
    const { backend, fake } = await harness({ handle: groceries() })
    const sent = (table: string) => fake.queries.filter((q) => q.table === table && q.kind !== "select").map((q) => q.values)
    expect(await run(backend.createShoppingList({ name: "Fiesta", payPeriodId: "p15", from: "copy", copyOf: "t1" }))).toBe("new-id")
    expect(sent("grocery_create_list")).toEqual([{ p_name: "Fiesta", p_pay_period_id: "p15", p_from: "copy", p_copy_of: "t1" }])
    await run(backend.addToShoppingList("t1", { name: " Leche ", quantity: " ", unitPriceCrc: 5400, note: " sin lactosa " }, true))
    expect(sent("grocery_add_to_list")).toEqual([
      { p_list_id: "t1", p_name: "Leche", p_quantity: null, p_unit_price_crc: 5400, p_note: "sin lactosa", p_always: true, p_store_id: null, p_use_known_store: true }
    ])
    await run(backend.finishShoppingList("t1", { paidCrc: 100, expenseId: null, newExpense: { name: "Súper", payPeriodId: "p15" } }))
    expect(sent("grocery_finish_list")).toEqual([
      { p_list_id: "t1", p_paid_crc: 100, p_expense_id: null, p_new_expense_name: "Súper", p_new_pay_period_id: "p15", p_paid_by_store: null }
    ])
    await run(backend.suggestProducts("t1", "ca"))
    await run(backend.listMonthShoppingLists(MONTH))
    await run(backend.listFinishTargets("t1", 7500))
    expect([sent("grocery_suggestions"), sent("month_grocery_lists"), sent("grocery_finish_targets")])
      .toEqual([[{ p_list_id: "t1", p_query: "ca" }], [{ p_month_id: MONTH }], [{ p_list_id: "t1", p_paid_crc: 7500 }]])
    expect(await run(backend.getExpenseLists("e1"))).toEqual({ lists: [], realCrc: 10400, handCrc: 400 })
    expect(sent("expense_grocery_lists")).toEqual([{ p_expense_id: "e1" }])
  })

  it("notes on a list: sent with their list; refused offline like any other write", async () => {
    const { backend, fake, online } = await harness({ handle: groceries() })
    await run(backend.addNote({ kind: "trip", tripId: "t1" }, { body: "  pasar por la farmacia ", color: "pink" }))
    expect(fake.queries.filter((q) => q.kind === "insert" && q.table === "notes").map((q) => q.values)).toEqual([
      { body: "pasar por la farmacia", color: "pink", month_id: null, grocery_trip_id: "t1" }
    ])
    online.value = false
    const sent = fake.queries.length
    expect((await failure(backend.addNote({ kind: "trip", tripId: "t1" }, { body: "otra", color: "pink" }))).reason).toBe("offline")
    expect(fake.queries.length).toBe(sent)
  })

  it("a change to a grocery table on the other phone refreshes the screens, with no history notice", async () => {
    const { backend, fake, invalidations } = await harness({ handle: groceries() })
    const notices = collect(backend.changes, 1)
    await settle()
    const before = invalidations()
    fake.changeTable("grocery_trip_items")
    const [notice] = await run(Fiber.join(notices))
    expect(notice).toEqual<ChangeNotice>({ source: "remote", table: "grocery_trip_items" })
    expect(invalidations()).toBe(before + 1)
  })

  it("applyPendingTicks redoes the counts and sums from the lines, only for the ticks of that list", () => {
    const line = (id: string, sortOrder: number, priceCrc: number | null, checkedByName: string | null, storeId: string | null = null) =>
      ({ id, listId: "t", itemId: null, name: id, quantity: null, note: null, storeId, storeName: storeId === null ? null : "PriceSmart", storeColor: storeId === null ? null : "blue", unitPriceCrc: priceCrc, priceCrc, checkedAt: checkedByName === null ? null : "2026-11-30T21:05:00Z", checkedByName, sortOrder })
    const detail = toShoppingListDetail({ list_id: "t", name: "T", state: "open", item_count: 3, checked_count: 1, unpriced_count: 1, total_estimated: 600, in_cart: 100, left_to_buy: 500 }, [], [
      { store_id: null, store_name: null, store_color: null, sort_order: 2147483647, item_count: 2, checked_count: 1, total_estimated: 100, in_cart: 100, left_to_buy: 0 },
      { store_id: "s1", store_name: "PriceSmart", store_color: "blue", sort_order: 1, item_count: 1, checked_count: 0, total_estimated: 500, in_cart: 0, left_to_buy: 500 }
    ])
    expect(detail.stores.map((st) => st.storeName)).toEqual(["PriceSmart", null])
    const list = { ...detail, items: [line("x", 1, 100, "Pau"), line("y", 2, 500, null, "s1"), line("z", 3, null, null)] }
    expect(applyPendingTicks(list, {}, "David", "now")).toBe(list)
    expect(applyPendingTicks(list, { other: true }, "David", "now")).toBe(list)
    const next = applyPendingTicks(list, { x: false, y: true, z: true, other: true }, "David", "2026-11-30T22:00:00Z")
    expect(next).toMatchObject({ list: { checkedCount: 2, inCart: 500, leftToBuy: 100, totalEstimated: 600, unpricedCount: 1 }, pendingSync: 3 })
    expect(next.stores.map((st) => [st.storeName, st.checkedCount, st.inCart, st.leftToBuy])).toEqual([["PriceSmart", 1, 500, 0], [null, 1, 0, 100]])
    expect(next.items.map((i) => [i.checkedAt, i.checkedByName])).toEqual([[null, null], ["2026-11-30T22:00:00Z", "David"], ["2026-11-30T22:00:00Z", "David"]])
  })
})

describe("SupabaseBackend notes (fake supabase-js client)", () => {
  const NOTE = {
    id: "n1", month_id: MONTH, grocery_trip_id: null, body: "Aguinaldo llega el 20", color: "yellow", done_at: null, sort_order: 1,
    deleted_at: null, imported_from: null, created_by: DAVID.id, created_by_name: "David", created_at: "2026-11-30T21:41:00Z",
    updated_by: DAVID.id, updated_by_name: "David", updated_at: "2026-11-30T21:41:00Z", locked: false
  }
  const notes = (q: FakeQuery): FakeResult => {
    // The board rows carry the board's order and folding (note_board_list).
    if (q.kind === "rpc" && (q.table === "month_notes" || q.table === "trip_notes")) {
      return { data: [{ ...NOTE, board_position: 1, board_done_count: 3, folded: true }] }
    }
    if (q.kind === "rpc" && q.table === "note_board_info") {
      return { data: [{ open_count: 1, done_count: 0, deleted_count: 2, locked: false, default_color: "blue" }] }
    }
    if (q.kind === "rpc" && q.table === "note_history") return { data: [] }
    if (q.table === "note_list") return { data: NOTE }
    if (q.kind === "insert" && q.table === "notes") return { data: { id: "n2" } }
    return handle()(q)
  }
  const writes = (fake: Harness["fake"]) =>
    fake.queries.filter((q) => (q.kind === "update" || q.kind === "insert") && q.table === "notes")
      .map((q) => [q.kind, q.values, q.filters.map(([c, op, v]) => `${c} ${op} ${String(v)}`)])

  it("reads a board through month_notes / trip_notes and note_board_info; one note from note_list", async () => {
    const { backend, fake } = await harness({ handle: notes })
    const board = await run(backend.getNoteBoard({ kind: "month", monthId: MONTH }))
    expect(board).toMatchObject({ openCount: 1, doneCount: 0, deletedCount: 2, locked: false, defaultColor: "blue" })
    expect(board.notes).toEqual([{
      id: "n1", monthId: MONTH, tripId: null, body: "Aguinaldo llega el 20", color: "yellow", doneAt: null, doneByName: null, sortOrder: 1,
      deletedAt: null, imported: false, createdBy: DAVID.id, createdByName: "David", createdAt: "2026-11-30T21:41:00Z",
      updatedByName: "David", updatedAt: "2026-11-30T21:41:00Z", locked: false, folded: true
    }])
    expect(fake.queries.filter((q) => q.kind === "rpc").map((q) => [q.table, q.values])).toEqual([
      ["month_notes", { p_month_id: MONTH }],
      ["note_board_info", { p_month_id: MONTH, p_trip_id: null }]
    ])
    await run(backend.getNoteBoard({ kind: "trip", tripId: "t1" }))
    expect(fake.queries.filter((q) => q.kind === "rpc").slice(2).map((q) => [q.table, q.values])).toEqual([
      ["trip_notes", { p_trip_id: "t1" }],
      ["note_board_info", { p_month_id: null, p_trip_id: "t1" }]
    ])
    expect(await run(backend.getNote("n1"))).toMatchObject({ body: "Aguinaldo llega el 20", folded: false })
    await run(backend.getNoteHistory("n1"))
    expect(fake.queries.at(-1)).toMatchObject({ kind: "rpc", table: "note_history", values: { p_note_id: "n1" } })
  })

  it("writes: insert with the scope, only changed columns, lista / reabrir, delete / restore guarded; each refreshes", async () => {
    const { backend, fake, invalidations } = await harness({ handle: notes })
    const before = invalidations()
    expect(await run(backend.addNote({ kind: "month", monthId: MONTH }, { body: " Llamar al banco\n", color: "green" }))).toBe("n2")
    await run(backend.updateNote("n1", { body: "Aguinaldo llega el 20 ", color: "yellow" })) // nothing changed: no write
    await run(backend.updateNote("n1", { body: "Aguinaldo llega el 18", color: "yellow" }))
    await run(backend.setNoteDone("n1", true))
    await run(backend.setNoteDone("n1", false))
    await run(backend.deleteNote("n1"))
    await run(backend.restoreNote("n1"))
    const w = writes(fake)
    expect(w[0]).toEqual(["insert", { body: "Llamar al banco", color: "green", month_id: MONTH, grocery_trip_id: null }, []])
    expect(w[1]).toEqual(["update", { body: "Aguinaldo llega el 18" }, ["id eq n1"]])
    expect((w[2]![1] as { done_at: string | null }).done_at).not.toBeNull()
    expect(w[3]).toEqual(["update", { done_at: null }, ["id eq n1"]])
    expect(w[4]![2]).toEqual(["id eq n1", "deleted_at is null"])
    expect(w[5]).toEqual(["update", { deleted_at: null }, ["id eq n1", "deleted_at not.is null"]])
    expect(w).toHaveLength(6)
    expect(invalidations()).toBe(before + 6)
  })

  it("offline: the board last loaded is served; every note write is refused and never sent (not queued)", async () => {
    const { backend, fake, online } = await harness({ handle: notes })
    await run(backend.currentUser)
    const board = await run(backend.getNoteBoard({ kind: "month", monthId: MONTH }))
    const one = await run(backend.getNote("n1"))
    fake.network.down = true
    online.value = false
    expect(await run(backend.getNoteBoard({ kind: "month", monthId: MONTH }))).toEqual(board)
    expect(await run(backend.getNote("n1"))).toEqual(one)
    expect((await failure(backend.getNoteBoard({ kind: "trip", tripId: "never-loaded" }))).reason).toBe("offline")
    const sent = fake.queries.length
    for (const write of [
      backend.addNote({ kind: "month", monthId: MONTH }, { body: "x", color: "yellow" }),
      backend.updateNote("n1", { body: "y", color: "yellow" }),
      backend.setNoteDone("n1", true),
      backend.deleteNote("n1"),
      backend.restoreNote("n1")
    ]) {
      expect((await failure(write)).reason).toBe("offline")
    }
    expect(fake.queries.length).toBe(sent)
  })

  it("a note the other person writes arrives through the changes channel as a remote notice", async () => {
    const { backend, fake, invalidations } = await harness({ handle: notes })
    const notices = collect(backend.changes, 1)
    await settle()
    const before = invalidations()
    fake.insertChange({ id: 77, table_name: "notes", month_id: MONTH, changed_by: PAU_ID })
    const [notice] = await run(Fiber.join(notices))
    expect(notice).toEqual<ChangeNotice>({ source: "remote", table: "notes", monthId: MONTH, changeId: 77, changedBy: PAU_ID })
    expect(invalidations()).toBe(before + 1)
  })
})
