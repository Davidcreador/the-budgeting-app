// LocalBackend contract tests: every Backend method, against the real migrations on PGlite
// (memory). Values are checked against what the database views return, so these also pin
// the row mapping (rows.ts) that SupabaseBackend shares.
import { errorText } from "#domain/Errors"
import { BackendError, type MonthView } from "#domain/Budget"
import { PGlite } from "@electric-sql/pglite"
import { Effect, Exit, Fiber, Layer, Option, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Backend, type BackendShape } from "./Backend.ts"
import { LOCAL_USERS, makeLocalBackend, memoryKeyStore, openLocalDatabase } from "./LocalBackend.ts"
import { sqlSources } from "./sql.ts"
import { monthScope, tripScope } from "#domain/Notes"

const [DAVID, PAU] = LOCAL_USERS

let template: PGlite
const clone = async () => (await template.clone()) as PGlite
beforeAll(async () => {
  template = await openLocalDatabase({ sql: sqlSources })
}, 60_000)
afterAll(async () => {
  await template.close()
})

/** A fresh database (clone of the migrated template) and a backend over it. */
const fresh = async () => {
  const db = await clone()
  const program = Effect.gen(function*() {
    const reactivity = yield* Reactivity.Reactivity
    const backend = yield* makeLocalBackend(db, { sql: sqlSources, keyStore: memoryKeyStore() })
    return { backend, reactivity }
  }).pipe(Effect.provide(Reactivity.layer))
  const { backend, reactivity } = await Effect.runPromise(program)
  return { db, backend, reactivity }
}

const run = <A>(effect: Effect.Effect<A, BackendError>) => Effect.runPromise(effect)
const fail = async <A>(effect: Effect.Effect<A, BackendError>) => {
  const exit = await Effect.runPromiseExit(effect)
  if (Exit.isSuccess(exit)) throw new Error("expected a failure")
  const error = exit.cause.reasons.find((r) => r._tag === "Fail")
  if (error === undefined || !(error.error instanceof BackendError)) throw new Error(`unexpected cause ${String(exit.cause)}`)
  return error.error
}

const DECEMBER = {
  label: "Diciembre 2026",
  periodStart: "2026-12-01",
  salaryUsd: 3975,
  exchangeRate: 436,
  rateDate: "2026-11-30",
  payDate30: "2026-11-30",
  payDate15: "2026-12-15",
  excludeBaseIds: []
} as const

const signedInWithDecember = async () => {
  const ctx = await fresh()
  await run(ctx.backend.signInAs(DAVID.id))
  const monthId = await run(ctx.backend.createMonthFromBase(DECEMBER))
  return { ...ctx, monthId }
}

const expenseNamed = (view: MonthView, name: string, slot: 30 | 15 = 30) => {
  const e = view.expenses.find((x) => x.name === name && x.slot === slot)
  if (e === undefined) throw new Error(`no expense ${name}`)
  return e
}

describe("LocalBackend auth", () => {
  it("lists the two local users, signs in and out, and reports auth changes", async () => {
    const { backend } = await fresh()
    expect(await run(backend.localUsers)).toEqual([
      { id: DAVID.id, name: "David", email: DAVID.email },
      { id: PAU.id, name: "Pau", email: PAU.email }
    ])
    expect(Option.isNone(await run(backend.currentUser))).toBe(true)
    const seen = Effect.runFork(Stream.runCollect(Stream.take(backend.authChanges, 3)))
    await new Promise((r) => setTimeout(r, 10))
    expect((await run(backend.signInAs(PAU.id))).name).toBe("Pau")
    expect(Option.getOrThrow(await run(backend.currentUser)).id).toBe(PAU.id)
    await run(backend.signOut)
    const states = await Effect.runPromise(Fiber.join(seen))
    expect(states.map((s) => Option.map(s, (u) => u.name))).toEqual([Option.none(), Option.some("Pau"), Option.none()])
    expect((await fail(backend.signInAs("00000000-0000-4000-8000-000000000000"))).reason).toBe("auth")
  })

  it("rejects data access when signed out, and email sign-in is Supabase-only", async () => {
    const { backend } = await fresh()
    expect((await fail(backend.listMonths)).reason).toBe("auth")
    expect((await fail(backend.sendMagicLink("a@b.c", "http://x"))).reason).toBe("unsupported")
    expect((await fail(backend.verifyEmailCode("a@b.c", "123456"))).reason).toBe("unsupported")
  })

  it("keeps the signed-in user in its key store", async () => {
    const db = await clone()
    const keyStore = memoryKeyStore()
    const make = () =>
      Effect.runPromise(makeLocalBackend(db, { sql: sqlSources, keyStore }).pipe(Effect.provide(Reactivity.layer)))
    await run((await make()).signInAs(DAVID.id))
    expect(Option.getOrThrow(await run((await make()).currentUser)).name).toBe("David")
  })
})

describe("LocalBackend months", () => {
  it("creates Diciembre 2026 from the base and reads the Mes view from the SQL views", async () => {
    const { backend, db, monthId } = await signedInWithDecember()
    const months = await run(backend.listMonths)
    const view = await run(backend.getMonthView(monthId))
    expect(months).toEqual([
      { id: monthId, label: "Diciembre 2026", periodStart: "2026-12-01", closedAt: null, remaining: view.summary.remaining }
    ])
    expect(view.summary.salaryCrcPlanned).toBe(1_733_100)
    expect(view.summary.salaryCrc).toBe(1_733_100)
    expect(view.summary.remainingRateSource).toBe("planned")
    expect(view.summary.rateDate).toBe("2026-11-30")
    // Same numbers as the database view, read directly.
    const raw = (await db.query<{ total: number; remaining: number }>(
      "select total_expenses_salary::int as total, remaining::int as remaining from public.month_summary where month_id = $1",
      [monthId]
    )).rows[0]!
    expect(view.summary.totalExpensesSalary).toBe(raw.total)
    expect(view.summary.remaining).toBe(raw.remaining)
    expect(view.payPeriods.map((p) => [p.slot, p.payDate, p.expenseCount])).toEqual([[30, "2026-11-30", 9], [15, "2026-12-15", 3]])
    expect(view.expenses).toHaveLength(12)
    expect(view.expenses.slice(0, 2).map((e) => e.name)).toEqual(["Hanna", "Casa"])
    expect(view.expenses.every((e) => e.baseSynced && e.baseExpenseId !== null)).toBe(true)
    expect(view.extra).toEqual({ monthId, carriedIn: 0, received: 0, used: 0, available: 0 })
    expect(view.history.count).toBe(15) // month + 2 splits + 12 expenses
    expect(view.history.lastChangedByName).toBe("David")

    expect(await run(backend.getMonthSummary(monthId))).toEqual(view.summary)
    expect(await run(backend.getPayPeriods(monthId))).toEqual(view.payPeriods)
  })

  it("excludes base expenses on request and refuses a duplicate month", async () => {
    const { backend } = await fresh()
    await run(backend.signInAs(DAVID.id))
    const base = await run(backend.listBaseExpenses())
    expect(base).toHaveLength(12)
    const hanna = base.find((b) => b.name === "Hanna")!
    const id = await run(backend.createMonthFromBase({ ...DECEMBER, excludeBaseIds: [hanna.id] }))
    const view = await run(backend.getMonthView(id))
    expect(view.expenses.map((e) => e.name)).not.toContain("Hanna")
    const dup = await fail(backend.createMonthFromBase(DECEMBER))
    expect(dup.reason).toBe("invalid")
  })

  it("previews the salary with the database rule", async () => {
    const { backend } = await fresh()
    await run(backend.signInAs(DAVID.id))
    expect(await run(backend.previewSalaryCrc(3975, 436))).toBe(1_733_100)
    expect(await run(backend.previewSalaryCrc(3975, 440.5))).toBe(1_750_988)
  })

  it("updates the month (real rate switches Quedarían), pay dates; closes and reopens", async () => {
    const { backend, monthId } = await signedInWithDecember()
    await run(backend.updateMonth(monthId, { actualRate: 440.5, actualRateDate: "2026-11-30", subsUsd: 150 }))
    let s = await run(backend.getMonthSummary(monthId))
    expect(s.actualRate).toBe(440.5)
    expect(s.salaryCrcActual).toBe(1_750_988)
    expect(s.remainingRateSource).toBe("actual")
    expect(s.remaining).toBe(1_750_988 - s.totalExpensesSalary)
    expect(s.subsUsd).toBe(150)

    const [p30] = await run(backend.getPayPeriods(monthId))
    await run(backend.updatePayDate(p30!.id, "2026-11-29"))
    expect((await run(backend.getPayPeriods(monthId)))[0]!.payDate).toBe("2026-11-29")

    await run(backend.signInAs(PAU.id))
    await run(backend.closeMonth(monthId))
    s = await run(backend.getMonthSummary(monthId))
    expect(s.closedAt).not.toBeNull()
    expect(s.closedByName).toBe("Pau")
    expect((await fail(backend.updateMonth(monthId, { subsUsd: 1 }))).reason).toBe("closed")
    expect((await fail(backend.closeMonth(monthId))).reason).toBe("not_found")
    await run(backend.reopenMonth(monthId))
    expect((await run(backend.getMonthSummary(monthId))).closedAt).toBeNull()
  })
})

describe("LocalBackend expenses", () => {
  it("adds (with and without repeat), edits, pays, sets the real amount, deletes and restores", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const [, p15] = await run(backend.getPayPeriods(monthId))
    const plainId = await run(backend.addExpense({
      payPeriodId: p15!.id, name: "Marchamo", amountCrc: 90_000, fundedBy: "salary", note: null, repeatMonthly: false
    }))
    const repeatId = await run(backend.addExpense({
      payPeriodId: p15!.id, name: "Gimnasio", amountCrc: 15_000, fundedBy: "salary", note: "mensual", repeatMonthly: true
    }))
    expect((await run(backend.getExpense(plainId))).baseExpenseId).toBeNull()
    const gym = await run(backend.getExpense(repeatId))
    expect(gym.baseExpenseId).not.toBeNull()
    expect((await run(backend.listBaseExpenses())).some((b) => b.id === gym.baseExpenseId && b.periodSlot === 15)).toBe(true)

    await run(backend.updateExpense(plainId, { amountCrc: 95_000, note: "sube" }))
    const marchamo = await run(backend.getExpense(plainId))
    expect([marchamo.amountCrc, marchamo.previousAmountCrc, marchamo.note]).toEqual([95_000, 90_000, "sube"])

    // real amount only once paid
    expect((await fail(backend.setExpenseActualAmount(plainId, 96_000))).reason).toBe("invalid")
    await run(backend.setExpensePaid(plainId, true, 96_000))
    let paid = await run(backend.getExpense(plainId))
    expect(paid.paidAt).not.toBeNull()
    expect(paid.actualAmountCrc).toBe(96_000)
    const paidAt = paid.paidAt
    await run(backend.setExpensePaid(plainId, true, 97_000)) // already paid: keeps paid_at
    paid = await run(backend.getExpense(plainId))
    expect([paid.paidAt, paid.actualAmountCrc]).toEqual([paidAt, 97_000])
    await run(backend.setExpenseActualAmount(plainId, null))
    expect((await run(backend.getExpense(plainId))).actualAmountCrc).toBeNull()
    await run(backend.setExpensePaid(plainId, true, 98_000))
    await run(backend.setExpensePaid(plainId, false))
    const unpaid = await run(backend.getExpense(plainId))
    expect([unpaid.paidAt, unpaid.actualAmountCrc]).toEqual([null, null])

    const p15Before = (await run(backend.getPayPeriods(monthId)))[1]!
    await run(backend.setExpensePaid(repeatId, true))
    const p15After = (await run(backend.getPayPeriods(monthId)))[1]!
    expect(p15After.paidCount).toBe(p15Before.paidCount + 1)
    expect(p15After.leftToPay).toBe(p15Before.leftToPay - 15_000)

    await run(backend.deleteExpense(plainId))
    expect((await run(backend.listExpenses(monthId))).some((e) => e.id === plainId)).toBe(false)
    expect((await run(backend.listExpenses(monthId, { includeDeleted: true }))).find((e) => e.id === plainId)?.deletedAt)
      .not.toBeNull()
    expect((await fail(backend.deleteExpense(plainId))).reason).toBe("not_found")
    await run(backend.restoreExpense(plainId))
    expect((await run(backend.getExpense(plainId))).deletedAt).toBeNull()

    // move to the other split
    const [p30] = await run(backend.getPayPeriods(monthId))
    await run(backend.updateExpense(plainId, { payPeriodId: p30!.id }))
    expect((await run(backend.getExpense(plainId))).slot).toBe(30)
  })
})

describe("LocalBackend Editar gasto / Editar mes (one write each)", () => {
  it("saveExpense writes fields, paid and real amount in one change, only what changed", async () => {
    const { backend, db, monthId } = await signedInWithDecember()
    const view = await run(backend.getMonthView(monthId))
    const cel = expenseNamed(view, "Cel David")
    const [, p15] = view.payPeriods
    const lastChange = async () =>
      (await db.query<{ n: number }>("select count(*)::int as n from public.changes where row_id = $1", [cel.id])).rows[0]!.n

    const before = await lastChange()
    await run(backend.saveExpense(cel.id, {
      name: "Cel David", // unchanged: not written
      amountCrc: 13_000,
      fundedBy: "extra",
      note: "plan nuevo",
      payPeriodId: p15!.id,
      paid: true,
      actualAmountCrc: 12_500
    }))
    let e = await run(backend.getExpense(cel.id))
    expect([e.amountCrc, e.previousAmountCrc, e.fundedBy, e.note, e.slot, e.actualAmountCrc]).toEqual(
      [13_000, cel.amountCrc, "extra", "plan nuevo", 15, 12_500]
    )
    expect(e.paidAt).not.toBeNull()
    expect(await lastChange()).toBe(before + 1)
    const [entry] = (await run(backend.getMonthHistory(monthId))).filter((h) => h.rowId === cel.id)
    expect(entry!.fields.map((f) => f.field).sort()).toEqual(
      ["actual_amount_crc", "amount_crc", "funded_by", "note", "paid_at", "pay_period_id"]
    )

    // Nothing changed: no write at all.
    await run(backend.saveExpense(cel.id, { name: "Cel David", amountCrc: 13_000, paid: true, actualAmountCrc: 12_500 }))
    expect(await lastChange()).toBe(before + 1)

    // Unmarking paid clears the real amount (database rule), in one change.
    await run(backend.saveExpense(cel.id, { paid: false, actualAmountCrc: 12_500 }))
    e = await run(backend.getExpense(cel.id))
    expect([e.paidAt, e.actualAmountCrc]).toEqual([null, null])
    expect(await lastChange()).toBe(before + 2)

    // All or nothing: a refused value keeps every other field as it was.
    expect((await fail(backend.saveExpense(cel.id, { note: "no se guarda", amountCrc: -5 }))).reason).toBe("invalid")
    expect((await run(backend.getExpense(cel.id))).note).toBe("plan nuevo")
  })

  it("updateMonthDetails saves header and pay dates together; refused on a closed month", async () => {
    const { backend, monthId } = await signedInWithDecember()
    await run(backend.updateMonthDetails(monthId, {
      label: "Diciembre 2026",
      periodStart: "2026-12-01",
      salaryUsd: 4000,
      exchangeRate: 440,
      rateDate: "2026-11-29",
      subsUsd: 150,
      payDate30: "2026-11-28",
      payDate15: "2026-12-14"
    }))
    const s = await run(backend.getMonthSummary(monthId))
    expect([s.salaryUsd, s.exchangeRate, s.rateDate, s.subsUsd, s.salaryCrcPlanned]).toEqual(
      [4000, 440, "2026-11-29", 150, 1_760_000]
    )
    expect((await run(backend.getPayPeriods(monthId))).map((p) => p.payDate)).toEqual(["2026-11-28", "2026-12-14"])

    await run(backend.closeMonth(monthId))
    const refused = await fail(backend.updateMonthDetails(monthId, {
      label: "Diciembre 2026", periodStart: "2026-12-01", salaryUsd: 1, exchangeRate: 1, rateDate: null, subsUsd: null,
      payDate30: "2026-11-30", payDate15: "2026-12-15"
    }))
    expect(refused.reason).toBe("closed")
    expect((await run(backend.getMonthSummary(monthId))).salaryUsd).toBe(4000)
  })

  it("updateMonthDetails moves a month created as the wrong one, so the right one can be created", async () => {
    const { backend } = await signedInWithDecember()
    const wrong = await run(backend.createMonthFromBase({ ...DECEMBER, label: "Febrero 2027", periodStart: "2027-02-01" }))
    const header = { salaryUsd: 3975, exchangeRate: 436, rateDate: null, subsUsd: null, payDate30: "2027-01-01", payDate15: "2027-01-15" }

    // December is taken: refused, and nothing of it is saved.
    const taken = await fail(backend.updateMonthDetails(wrong, { ...header, label: "Diciembre 2026", periodStart: "2026-12-01" }))
    expect([taken.reason, errorText(taken)]).toEqual(["invalid", "Ese mes ya existe."])
    expect((await run(backend.getMonthSummary(wrong))).label).toBe("Febrero 2027")

    await run(backend.updateMonthDetails(wrong, { ...header, label: "Enero 2027", periodStart: "2027-01-01" }))
    const s = await run(backend.getMonthSummary(wrong))
    expect([s.label, s.periodStart]).toEqual(["Enero 2027", "2027-01-01"])
    await run(backend.createMonthFromBase({ ...DECEMBER, label: "Febrero 2027", periodStart: "2027-02-01" }))
    expect((await run(backend.listMonths)).map((m) => m.label)).toEqual(["Febrero 2027", "Enero 2027", "Diciembre 2026"])
  })
})

describe("LocalBackend extra income", () => {
  it("adds, edits, deletes and restores extra income; balance comes from extra_balance", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const id = await run(backend.addExtraIncome({ monthId, name: " Venta ", amountCrc: 50_000, receivedOn: "2026-12-05", note: null }))
    const [p15] = (await run(backend.getPayPeriods(monthId))).filter((p) => p.slot === 15)
    await run(backend.addExpense({
      payPeriodId: p15!.id, name: "Regalos", amountCrc: 20_000, fundedBy: "extra", note: null, repeatMonthly: false
    }))
    expect(await run(backend.getExtraBalance(monthId))).toEqual({ monthId, carriedIn: 0, received: 50_000, used: 20_000, available: 30_000 })
    const remainingBefore = (await run(backend.getMonthSummary(monthId))).remaining

    await run(backend.updateExtraIncome(id, { amountCrc: 60_000 }))
    const list = await run(backend.listExtraIncome(monthId))
    expect(list.map((x) => [x.name, x.amountCrc, x.receivedOn])).toEqual([["Venta", 60_000, "2026-12-05"]])
    expect((await run(backend.getMonthSummary(monthId))).remaining).toBe(remainingBefore)

    await run(backend.deleteExtraIncome(id))
    expect(await run(backend.listExtraIncome(monthId))).toHaveLength(0)
    expect(await run(backend.listExtraIncome(monthId, { includeDeleted: true }))).toHaveLength(1)
    await run(backend.restoreExtraIncome(id))
    expect((await run(backend.getExtraBalance(monthId))).available).toBe(40_000)
  })
})

describe("LocalBackend base expenses", () => {
  it("adds, edits (propagating to open months) and deactivates base expenses", async () => {
    const { backend } = await fresh()
    await run(backend.signInAs(PAU.id))
    const monthId = await run(backend.createMonthFromBase({ ...DECEMBER, label: "Enero 2099", periodStart: "2099-01-01" }))
    const id = await run(backend.addBaseExpense({ name: "Gimnasio", defaultAmountCrc: 15_000, periodSlot: 15, note: null }))
    expect((await run(backend.listBaseExpenses())).find((b) => b.id === id)?.sortOrder).toBe(4)

    const agua = (await run(backend.listBaseExpenses())).find((b) => b.name === "Agua")!
    await run(backend.updateBaseExpense(agua.id, { defaultAmountCrc: 51_000 }))
    const view = await run(backend.getMonthView(monthId))
    expect(expenseNamed(view, "Agua").amountCrc).toBe(51_000)

    await run(backend.updateBaseExpense(id, { active: false }))
    expect((await run(backend.listBaseExpenses())).some((b) => b.id === id)).toBe(false)
    expect((await run(backend.listBaseExpenses({ includeInactive: true }))).some((b) => b.id === id)).toBe(true)

    const history = await run(backend.getBaseHistory)
    expect(history[0]?.tableName).toBe("base_expenses")
    expect(history[0]?.fields).toEqual([{ field: "active", before: true, after: false }])
  })
})

describe("LocalBackend phase 3/4 additions", () => {
  it("saveBaseExpense reports the updated count per month; impact; makeExpenseRepeat; month list with Quedarían", async () => {
    const { backend } = await fresh()
    await run(backend.signInAs(PAU.id))
    const jan = await run(backend.createMonthFromBase({ ...DECEMBER, label: "Enero 2099", periodStart: "2099-01-01" }))
    const feb = await run(backend.createMonthFromBase({ ...DECEMBER, label: "Febrero 2099", periodStart: "2099-02-01" }))
    const agua = (await run(backend.listBaseExpenses())).find((b) => b.name === "Agua")!
    const febAgua = expenseNamed(await run(backend.getMonthView(feb)), "Agua")
    await run(backend.setExpensePaid(febAgua.id, true))

    const impact = await run(backend.getBaseExpenseImpact(agua.id))
    expect(impact.map((i) => [i.label, i.status])).toEqual([["Enero 2099", "follows"], ["Febrero 2099", "paid"]])

    const result = await run(backend.saveBaseExpense(agua.id, { name: "Agua", defaultAmountCrc: 51_000, periodSlot: 30, note: null }))
    expect(result).toEqual([{ monthId: jan, label: "Enero 2099", periodStart: "2099-01-01", updatedCount: 1 }])
    const history = await run(backend.getMonthHistory(jan))
    expect(history[0]).toMatchObject({ tableName: "expenses", action: "updated", changedByName: "Pau" })
    expect(history[0]!.baseChangeId).not.toBeNull()
    expect(history[0]!.txId).not.toBeNull()

    const view = await run(backend.getMonthView(jan))
    const addedId = await run(backend.addExpense({
      payPeriodId: view.payPeriods[0]!.id, name: "Gimnasio", amountCrc: 15_000, fundedBy: "salary", note: null, repeatMonthly: false
    }))
    const baseId = await run(backend.makeExpenseRepeat(addedId))
    expect((await run(backend.getExpense(addedId))).baseExpenseId).toBe(baseId)
    expect((await fail(backend.makeExpenseRepeat(addedId))).reason).toBe("invalid")

    const months = await run(backend.listMonths)
    const summary = await run(backend.getMonthSummary(jan))
    expect(months.map((m) => m.label)).toEqual(["Febrero 2099", "Enero 2099"])
    expect(months[1]!.remaining).toBe(summary.remaining)

    const preview = await run(backend.previewMonthComparison("2099-03-01", []))
    expect(preview.find((r) => r.name === "Gimnasio")?.change).toBe("added")
  })
})

describe("LocalBackend history, undo and comparison", () => {
  it("reads month history newest first and undoes / restores through undo_change", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const cel = expenseNamed(await run(backend.getMonthView(monthId)), "Cel David")
    await run(backend.signInAs(PAU.id))
    await run(backend.updateExpense(cel.id, { amountCrc: 17_000 }))
    await run(backend.deleteExpense(cel.id))

    let history = await run(backend.getMonthHistory(monthId))
    expect(history.slice(0, 2).map((h) => [h.action, h.rowName, h.changedByName])).toEqual([
      ["deleted", "Cel David", "Pau"],
      ["updated", "Cel David", "Pau"]
    ])
    expect(history[1]!.fields).toEqual([{ field: "amount_crc", before: 12_000, after: 17_000 }])
    const summary = await run(backend.getHistorySummary(monthId))
    expect(summary.count).toBe(history.length)
    expect(summary.lastChangedByName).toBe("Pau")
    expect(summary.lastChangedAt).toBe(history[0]!.changedAt)

    // Restaurar
    const restoreId = await run(backend.undoChange(history[0]!.id))
    history = await run(backend.getMonthHistory(monthId))
    expect(history[0]).toMatchObject({ id: restoreId, action: "restored", undoOf: history[1]!.id })
    expect(history[1]!.undoneBy).toBe(restoreId)
    // Deshacer the amount change
    await run(backend.undoChange(history.find((h) => h.action === "updated")!.id))
    expect((await run(backend.getExpense(cel.id))).amountCrc).toBe(12_000)
    // conflict and not found
    const again = history.find((h) => h.action === "updated")!
    await run(backend.updateExpense(cel.id, { amountCrc: 13_000 }))
    expect((await fail(backend.undoChange(again.id))).reason).toBe("conflict")
    expect((await fail(backend.undoChange(999_999))).reason).toBe("not_found")
  })

  it("compares with the previous month", async () => {
    const { backend } = await fresh()
    await run(backend.signInAs(DAVID.id))
    const nov = await run(backend.createMonthFromBase({ ...DECEMBER, label: "Noviembre 2026", periodStart: "2026-11-01" }))
    const dec = await run(backend.createMonthFromBase(DECEMBER))
    expect(await run(backend.getMonthComparison(dec))).toEqual([])
    const agua = expenseNamed(await run(backend.getMonthView(dec)), "Agua")
    await run(backend.updateExpense(agua.id, { amountCrc: 52_000 }))
    expect(await run(backend.getMonthComparison(dec))).toEqual([
      { change: "changed", baseExpenseId: agua.baseExpenseId, name: "Agua", slot: 30, previousAmountCrc: 48_800, currentAmountCrc: 52_000, differenceCrc: 3_200 }
    ])
    expect((await run(backend.getMonthComparison(nov))).every((r) => r.change === "added")).toBe(true)
  })
})

describe("LocalBackend live updates", () => {
  it("each write publishes a change notice and invalidates the budget reactivity keys", async () => {
    const { backend, reactivity, monthId } = await signedInWithDecember()
    let invalidations = 0
    reactivity.registerUnsafe(["budget"], () => invalidations++)
    const notices = Effect.runFork(Stream.runCollect(Stream.take(backend.changes, 2)))
    await new Promise((r) => setTimeout(r, 10))
    await run(backend.updateMonth(monthId, { subsUsd: 100 }))
    await run(backend.closeMonth(monthId))
    const got = await Effect.runPromise(Fiber.join(notices))
    expect(got.map((n) => [n.source, n.table])).toEqual([["self", "months"], ["self", "months"]])
    expect(invalidations).toBe(2)
    // a failed write publishes nothing
    await fail(backend.updateMonth(monthId, { subsUsd: 200 }))
    expect(invalidations).toBe(2)
  })

  it("a change written by the other person reaches this session through the local realtime path (NOTIFY)", async () => {
    const { backend, db, reactivity, monthId } = await signedInWithDecember()
    let invalidations = 0
    reactivity.registerUnsafe(["budget"], () => invalidations++)
    const notices = Effect.runFork(Stream.runCollect(Stream.take(backend.changes, 1)))
    await new Promise((r) => setTimeout(r, 10))
    // Written outside this Backend, as Pau (the way PostgREST runs a request), not quiet.
    await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated")
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [PAU.id])
      await tx.query("update public.months set subs_usd = 120 where id = $1", [monthId])
    })
    const [notice] = await Effect.runPromise(Fiber.join(notices))
    expect(notice).toMatchObject({ source: "remote", table: "months", monthId, changedBy: PAU.id })
    expect(invalidations).toBe(1)
    const entry = await run(backend.getChange(notice!.changeId!))
    expect(entry).toMatchObject({ changedByName: "Pau", tableName: "months", action: "updated" })
    // The signed-in user's own writes are not announced twice; a quiet write is not announced.
    await run(backend.updateMonth(monthId, { subsUsd: 130 }))
    await db.transaction(async (tx) => {
      await tx.query("select set_config('presupuesto.quiet', 'on', true)")
      await tx.query("update public.months set subs_usd = 140 where id = $1", [monthId])
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(invalidations).toBe(2)
  })

  it("is a valid Layer that needs only Reactivity", async () => {
    const { layer } = await import("./LocalBackend.ts")
    const program = Effect.gen(function*() {
      const backend: BackendShape = yield* Backend
      return backend.mode
    })
    const mode = await Effect.runPromise(
      program.pipe(Effect.provide(layer({ sql: sqlSources }).pipe(Layer.provide(Reactivity.layer))))
    )
    expect(mode).toBe("local")
  }, 60_000)
})

describe("groceries (Súper): shopping lists", () => {
  const product = (name: string, quantity: string | null = null, unitPriceCrc: number | null = null, note: string | null = null) =>
    ({ name, quantity, unitPriceCrc, note })
  const blank = { name: null, payPeriodId: null, from: "empty" as const, copyOf: null }
  const NOWHERE = "00000000-0000-4000-8000-000000000001"
  const names = (items: ReadonlyArray<{ readonly name: string }>) => items.map((i) => i.name)

  it("nothing is created by looking; several lists at once, each with its own lines, ticks (with who) and totals", async () => {
    const { backend } = await signedInWithDecember()
    const none = { open: [], lastFinished: null, finishedCount: 0, deletedCount: 0, usualCount: 0, usualUnpricedCount: 0, usualTotal: 0 }
    expect(await run(backend.getShoppingOverview)).toEqual(none)
    expect(await run(backend.getShoppingOverview)).toEqual(none)
    await run(backend.addUsualProduct(product(" Arroz ", " 2 ", 1600)))
    await run(backend.addUsualProduct(product("Sal", "  ")))
    expect(await run(backend.getUsualList)).toMatchObject({ itemCount: 2, unpricedCount: 1, totalEstimated: 3200 })

    const shop = await run(backend.createShoppingList({ ...blank, from: "usual" }))
    await run(backend.signInAs(PAU.id))
    const party = await run(backend.createShoppingList({ ...blank, name: " Fiesta " }))
    const queque = await run(backend.addToShoppingList(party, product("Queque", null, 9000, "de chocolate"), false))
    await run(backend.setLineChecked(queque, true))
    const arroz = (await run(backend.getShoppingList(shop))).items[0]!
    await run(backend.setLineChecked(arroz.id, true))

    const { open } = await run(backend.getShoppingOverview)
    expect(open.map((l) => [l.name, l.itemCount, l.checkedCount, l.unpricedCount, l.totalEstimated, l.inCart, l.leftToBuy, l.createdByName])).toEqual([
      ["Fiesta", 1, 1, 0, 9000, 9000, 0, "Pau"], [expect.stringMatching(/^Compra del \d+ \w{3}$/), 2, 1, 1, 3200, 3200, 0, "David"]
    ])
    const detail = await run(backend.getShoppingList(party))
    expect(detail.list).toEqual(open[0])
    expect(detail).toMatchObject({ pendingSync: 0, items: [{ name: "Queque", note: "de chocolate", checkedByName: "Pau", listId: party }] })

    // A line changed, unticked and taken off is only that list's.
    await run(backend.updateShoppingLine(arroz.id, product("Arroz", "3", 1600, "el integral")))
    await run(backend.setLineChecked(arroz.id, false))
    expect((await run(backend.getShoppingList(shop))).items[0]).toMatchObject({ priceCrc: 4800, note: "el integral", checkedAt: null, checkedByName: null })
    await run(backend.removeShoppingLine(arroz.id))
    expect(names((await run(backend.getShoppingList(shop))).items)).toEqual(["Sal"])
    await run(backend.restoreShoppingLine(arroz.id))
    expect((await run(backend.getShoppingList(shop))).items.map((i) => [i.name, i.priceCrc])).toEqual([["Arroz", 4800], ["Sal", null]])
    await run(backend.removeShoppingLine(arroz.id))
    expect((await run(backend.getUsualList)).items[0]).toMatchObject({ name: "Arroz", quantity: "2", note: null })
    expect((await fail(backend.getShoppingList(NOWHERE))).reason).toBe("not_found")
  })

  it("the usual list: change, remove and bring back a product; lists already made are not touched", async () => {
    const { backend } = await signedInWithDecember()
    const id = await run(backend.addUsualProduct(product("Leche", "6", 900, "  sin lactosa ")))
    const list = await run(backend.createShoppingList({ ...blank, from: "usual" }))
    await run(backend.updateUsualProduct(id, product("Leche deslactosada", "6", 1000)))
    await run(backend.setUsualProductActive(id, false))
    expect((await run(backend.getUsualList)).items).toEqual([])
    expect((await run(backend.getShoppingList(list))).items.map((i) => [i.name, i.priceCrc, i.note])).toEqual([["Leche", 5400, "sin lactosa"]])
    await run(backend.setUsualProductActive(id, true))
    expect((await run(backend.getUsualList)).items.map((i) => [i.name, i.priceCrc])).toEqual([["Leche deslactosada", 6000]])
    expect((await fail(backend.addUsualProduct(product("   ")))).reason).toBe("invalid")
  })

  it("adding: what is known comes with the name, 'always' keeps it, a repeated product is refused; suggestions leave out what is on the list", async () => {
    const { backend } = await signedInWithDecember()
    await run(backend.addUsualProduct(product("Café", "500 g", 5200)))
    const list = await run(backend.createShoppingList(blank))
    await run(backend.addToShoppingList(list, product("Candelas", null, 700), true))
    expect(await run(backend.suggestProducts(list, "CA"))).toEqual([{ name: "Café", quantity: "500 g", unitPriceCrc: 5200, note: null, isUsual: true, storeId: null, isExact: false }])
    await run(backend.addToShoppingList(list, product("cafe"), false))
    expect((await run(backend.getShoppingList(list))).items.map((i) => [i.name, i.quantity, i.priceCrc])).toEqual([["Candelas", null, 700], ["cafe", "500 g", 5200]])
    expect(names((await run(backend.getUsualList)).items)).toEqual(["Café", "Candelas"])
    const twice = await fail(backend.addToShoppingList(list, product("Café"), false))
    expect([twice.reason, errorText(twice)]).toEqual(["invalid", "Ese producto ya está en la lista."])
  })

  it("a pay split: choose, change and leave it; the month's lists; a closed month is refused", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const choices = await run(backend.listPayPeriodChoices)
    expect(choices.map((c) => [c.slot, c.payDate, c.monthLabel, c.monthId])).toEqual([
      [30, "2026-11-30", "Diciembre 2026", monthId], [15, "2026-12-15", "Diciembre 2026", monthId]
    ])
    const before = await run(backend.getMonthView(monthId))
    const id = await run(backend.createShoppingList({ ...blank, name: "Quincena", payPeriodId: choices[0]!.payPeriodId }))
    await run(backend.addToShoppingList(id, product("Pollo", null, 7800), false))
    expect((await run(backend.listMonthShoppingLists(monthId))).map((l) => [l.name, l.slot, l.payDate, l.monthLabel, l.totalEstimated]))
      .toEqual([["Quincena", 30, "2026-11-30", "Diciembre 2026", 7800]])
    expect(await run(backend.getMonthView(monthId))).toEqual(before)
    await run(backend.updateShoppingList(id, { name: "La quincena", payPeriodId: choices[1]!.payPeriodId }))
    expect((await run(backend.getShoppingList(id))).list).toMatchObject({ name: "La quincena", slot: 15 })
    await run(backend.updateShoppingList(id, { name: "La quincena", payPeriodId: null }))
    expect(await run(backend.listMonthShoppingLists(monthId))).toEqual([])
    await run(backend.closeMonth(monthId))
    expect(await run(backend.listPayPeriodChoices)).toEqual([])
    expect((await fail(backend.updateShoppingList(id, { name: "x", payPeriodId: choices[0]!.payPeriodId }))).reason).toBe("closed")
  })

  it("finishing: noted on the split's food (audited), a second list adds, a new expense, or nothing; then read only and copyable", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const pay = (await run(backend.listPayPeriodChoices))[1]!.payPeriodId
    const make = (name: string) => run(backend.createShoppingList({ ...blank, name, payPeriodId: pay }))
    const [a, b, c] = [await make("A"), await make("B"), await make("C")]
    const line = await run(backend.addToShoppingList(a, product("Pollo", null, 7800), false))
    await run(backend.setLineChecked(line, true))
    const targets = await run(backend.listFinishTargets(a, null))
    expect(targets[0]).toMatchObject({ name: "Comida", slot: 15, payDate: "2026-12-15", amountCrc: 130000, notedCrc: null, inSplit: true, isFood: true, isDefault: true })
    const history = (await run(backend.getMonthHistory(monthId))).length
    const none = { paidCrc: null, expenseId: null, newExpense: null }
    await run(backend.finishShoppingList(a, { ...none, paidCrc: 7500, expenseId: targets[0]!.expenseId }))
    expect(await run(backend.getExpense(targets[0]!.expenseId))).toMatchObject({ amountCrc: 130000, actualAmountCrc: 7500 })
    expect(await run(backend.getMonthHistory(monthId))).toHaveLength(history + 1)
    expect(targets[0]).toMatchObject({ resultCrc: null, overCrc: null })
    expect((await run(backend.listFinishTargets(b, 125000)))[0]).toMatchObject({ name: "Comida", notedCrc: 7500, resultCrc: 132500, overCrc: 2500, isDefault: true })
    await run(backend.finishShoppingList(b, { ...none, paidCrc: 2500, expenseId: targets[0]!.expenseId }))
    expect(await run(backend.getExpense(targets[0]!.expenseId))).toMatchObject({ actualAmountCrc: 10000 })
    // The lists behind the real amount, and what is not theirs; an undone note no longer counts.
    const behind = async () => {
      const e = await run(backend.getExpenseLists(targets[0]!.expenseId))
      return [e.lists.map((l) => [l.name, l.paidCrc]), e.realCrc, e.handCrc]
    }
    expect(await behind()).toEqual([[["A", 7500], ["B", 2500]], 10000, 0])
    await run(backend.undoChange((await run(backend.getMonthHistory(monthId)))[0]!.id))
    expect(await behind()).toEqual([[["A", 7500]], 7500, 0])
    expect((await run(backend.getShoppingList(b))).list).toMatchObject({ paidCrc: 2500, expenseId: null, noteUndone: true })
    await run(backend.undoChange((await run(backend.getMonthHistory(monthId)))[0]!.id))
    await run(backend.setExpenseActualAmount(targets[0]!.expenseId, 10400))
    expect(await behind()).toEqual([[["A", 7500], ["B", 2500]], 10400, 400])
    await run(backend.finishShoppingList(c, { ...none, paidCrc: 4000, newExpense: { name: "Fiesta", payPeriodId: pay } }))
    expect((await run(backend.listExpenses(monthId))).find((e) => e.name === "Fiesta")).toMatchObject({ slot: 15, amountCrc: 4000, actualAmountCrc: 4000 })

    const finished = await run(backend.listShoppingLists("finished"))
    expect(finished.map((l) => [l.name, l.paidCrc, l.expenseName]).sort()).toEqual([["A", 7500, "Comida"], ["B", 2500, "Comida"], ["C", 4000, "Fiesta"]])
    expect((await run(backend.getShoppingOverview)).lastFinished).toEqual(finished[0])
    const frozen = await fail(backend.setLineChecked(line, false))
    expect([frozen.reason, errorText(frozen)]).toEqual(["invalid", "Esta compra ya se terminó: ya no se puede cambiar."])
    const copy = await run(backend.createShoppingList({ ...blank, from: "copy", copyOf: a }))
    expect((await run(backend.getShoppingList(copy))).items.map((i) => [i.name, i.priceCrc, i.checkedAt])).toEqual([["Pollo", 7800, null]])
    await run(backend.finishShoppingList(copy, none))
    expect((await run(backend.getShoppingList(copy))).list).toMatchObject({ state: "finished", paidCrc: null, expenseId: null })
  })

  it("delete and restore; each list has its own notes, frozen when it is finished or deleted", async () => {
    const { backend } = await signedInWithDecember()
    const a = await run(backend.createShoppingList({ ...blank, name: "A" }))
    const b = await run(backend.createShoppingList({ ...blank, name: "B" }))
    const note = await run(backend.addNote(tripScope(a), { body: "  pasar por la farmacia  ", color: "yellow" }))
    expect((await run(backend.getNoteBoard(tripScope(a)))).notes.map((n) => [n.body, n.tripId])).toEqual([["pasar por la farmacia", a]])
    expect((await run(backend.getNoteBoard(tripScope(b)))).notes).toEqual([])
    await run(backend.deleteShoppingList(a))
    expect((await run(backend.getShoppingOverview))).toMatchObject({ open: [{ name: "B" }], deletedCount: 1 })
    expect(await run(backend.listShoppingLists("deleted"))).toMatchObject([{ id: a, state: "deleted", deletedByName: "David" }])
    const refused = await fail(backend.addToShoppingList(a, product("Pan"), false))
    expect(errorText(refused)).toBe("Esta lista está eliminada. Restáurela para cambiarla.")
    expect((await fail(backend.setNoteDone(note, true))).reason).toBe("invalid")
    expect((await fail(backend.deleteShoppingList(a))).reason).toBe("not_found")
    await run(backend.restoreShoppingList(a))
    await run(backend.setNoteDone(note, true))
    await run(backend.finishShoppingList(a, { paidCrc: null, expenseId: null, newExpense: null }))
    expect(await run(backend.getNoteBoard(tripScope(a)))).toMatchObject({ locked: true, doneCount: 1 })
    expect((await fail(backend.addNote(tripScope(a), { body: "otra", color: "yellow" }))).reason).toBe("invalid")
  })
})

describe("notes", () => {
  it("a month's board: add (author colour), edit only what changed, lista / reabrir, delete and restore, counts from the database", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const scope = monthScope(monthId)
    expect(await run(backend.getNoteBoard(scope))).toEqual({
      notes: [], openCount: 0, doneCount: 0, deletedCount: 0, locked: false, defaultColor: "yellow"
    })
    const aguinaldo = await run(backend.addNote(scope, { body: "  Aguinaldo llega el 20 \n", color: "yellow" }))
    await run(backend.signInAs(PAU.id))
    expect((await run(backend.getNoteBoard(scope))).defaultColor).toBe("blue")
    const marchamo = await run(backend.addNote(scope, { body: "Pagar marchamo", color: "blue" }))

    let board = await run(backend.getNoteBoard(scope))
    expect(board.notes.map((n) => [n.body, n.color, n.createdByName, n.doneAt, n.locked])).toEqual([
      ["Pagar marchamo", "blue", "Pau", null, false],
      ["Aguinaldo llega el 20", "yellow", "David", null, false]
    ])
    expect(board).toMatchObject({ openCount: 2, doneCount: 0, locked: false })

    // Pau changes David's note: colour only -> one change with one field.
    await run(backend.updateNote(aguinaldo, { body: "Aguinaldo llega el 20", color: "green" }))
    await run(backend.updateNote(aguinaldo, { body: " Aguinaldo llega el 20 ", color: "green" })) // nothing changed
    let note = await run(backend.getNote(aguinaldo))
    expect(note).toMatchObject({ color: "green", createdByName: "David", updatedByName: "Pau", monthId, tripId: null, imported: false })
    let history = await run(backend.getNoteHistory(aguinaldo))
    expect(history.map((h) => [h.action, h.changedByName, h.fields.map((f) => f.field)])).toEqual([
      ["updated", "Pau", ["color"]],
      ["created", "David", ["body", "color", "sort_order"]]
    ])
    expect(history[1]!.rowName).toBe("Aguinaldo llega el 20")

    // Lista (twice is fine), reabrir.
    await run(backend.setNoteDone(marchamo, true))
    await run(backend.setNoteDone(marchamo, true))
    board = await run(backend.getNoteBoard(scope))
    expect(board).toMatchObject({ openCount: 1, doneCount: 1 })
    expect(board.notes.find((n) => n.id === marchamo)).toMatchObject({ doneByName: "Pau" })
    expect(board.notes.find((n) => n.id === marchamo)!.doneAt).not.toBeNull()
    await run(backend.setNoteDone(marchamo, false))
    expect((await run(backend.getNoteBoard(scope))).doneCount).toBe(0)

    // Delete: off the board, still readable by id; counted for "Eliminados"; restore.
    await run(backend.deleteNote(aguinaldo))
    board = await run(backend.getNoteBoard(scope))
    expect(board.notes.map((n) => n.id)).toEqual([marchamo])
    expect(board.deletedCount).toBe(1)
    expect((await run(backend.getNote(aguinaldo))).deletedAt).not.toBeNull()
    expect((await run(backend.getMonthView(monthId))).history.deletedCount).toBe(1)
    expect((await fail(backend.deleteNote(aguinaldo))).reason).toBe("not_found")
    await run(backend.restoreNote(aguinaldo))
    expect((await run(backend.getNoteBoard(scope))).notes).toHaveLength(2)

    // Undo through history; the month's Historial has the notes.
    history = await run(backend.getNoteHistory(aguinaldo))
    const colourChange = history.find((h) => h.fields.some((f) => f.field === "color") && h.action === "updated")!
    await run(backend.undoChange(colourChange.id))
    expect((await run(backend.getNote(aguinaldo))).color).toBe("yellow")
    const monthHistory = await run(backend.getMonthHistory(monthId))
    expect(monthHistory.filter((h) => h.tableName === "notes").map((h) => h.action)).toEqual([
      "updated", "restored", "deleted", "updated", "updated", "updated", "created", "created"
    ])

    // Refused: blank, too long, closed month (and nothing written).
    expect((await fail(backend.addNote(scope, { body: "   ", color: "yellow" }))).reason).toBe("invalid")
    expect((await fail(backend.addNote(scope, { body: "x".repeat(501), color: "yellow" }))).reason).toBe("invalid")
    await run(backend.closeMonth(monthId))
    expect((await run(backend.getNoteBoard(scope))).locked).toBe(true)
    expect((await run(backend.getNote(marchamo))).locked).toBe(true)
    expect((await fail(backend.addNote(scope, { body: "tarde", color: "yellow" }))).reason).toBe("closed")
    expect((await fail(backend.updateNote(marchamo, { body: "otra", color: "pink" }))).reason).toBe("closed")
    expect((await fail(backend.setNoteDone(marchamo, true))).reason).toBe("closed")
    expect((await fail(backend.deleteNote(marchamo))).reason).toBe("closed")
    expect((await run(backend.getNoteBoard(scope))).notes).toHaveLength(2)
  })

  it("a board in the database's order: open first, lista last; past two lista notes fold; a colour-only change stays out of the overview", async () => {
    const { backend, monthId } = await signedInWithDecember()
    const scope = monthScope(monthId)
    const ids: Array<string> = []
    for (const body of ["Uno", "Dos", "Tres", "Cuatro"]) ids.push(await run(backend.addNote(scope, { body, color: "yellow" })))
    await run(backend.setNoteDone(ids[0]!, true))
    await run(backend.setNoteDone(ids[2]!, true))
    let board = await run(backend.getNoteBoard(scope))
    expect(board.notes.map((n) => [n.body, n.doneAt !== null, n.folded])).toEqual([
      ["Cuatro", false, false], ["Dos", false, false], ["Tres", true, false], ["Uno", true, false]
    ])
    await run(backend.setNoteDone(ids[3]!, true))
    board = await run(backend.getNoteBoard(scope))
    expect(board.notes.map((n) => [n.body, n.folded])).toEqual([["Dos", false], ["Cuatro", true], ["Tres", true], ["Uno", true]])
    expect(board.doneCount).toBe(3)
    // Read on its own (the editor), a note is never "folded".
    expect((await run(backend.getNote(ids[3]!))).folded).toBe(false)

    // The overview: a colour-only change is recorded, flagged, and not counted on "Historial del mes".
    const before = (await run(backend.getHistorySummary(monthId))).count
    await run(backend.updateNote(ids[1]!, { body: "Dos", color: "pink" }))
    const colour = (await run(backend.getNoteHistory(ids[1]!)))[0]!
    expect([colour.fields.map((f) => f.field), colour.inOverview]).toEqual([["color"], false])
    expect((await run(backend.getMonthHistory(monthId))).find((h) => h.id === colour.id)!.inOverview).toBe(false)
    expect((await run(backend.getHistorySummary(monthId))).count).toBe(before)
    await run(backend.updateNote(ids[1]!, { body: "Dos (cambiada)", color: "pink" }))
    expect((await run(backend.getHistorySummary(monthId))).count).toBe(before + 1)
    expect((await run(backend.getNoteHistory(ids[1]!)))[0]!.inOverview).toBe(true)
  })

  it("a trip's board, separate from the month; another person's note arrives as a remote change", async () => {
    const { backend, db, monthId } = await signedInWithDecember()
    const trip = { id: await run(backend.createShoppingList({ name: null, payPeriodId: null, from: "empty", copyOf: null })) }
    await run(backend.addNote(tripScope(trip.id), { body: "Hay oferta de café", color: "peach" }))
    expect((await run(backend.getNoteBoard(tripScope(trip.id)))).notes.map((n) => [n.body, n.color, n.tripId])).toEqual([
      ["Hay oferta de café", "peach", trip.id]
    ])
    expect((await run(backend.getNoteBoard(monthScope(monthId)))).notes).toEqual([])
    // Trip notes are not in the month's Historial.
    expect((await run(backend.getMonthHistory(monthId))).some((h) => h.tableName === "notes")).toBe(false)

    const notices = Effect.runFork(Stream.runCollect(Stream.take(backend.changes, 1)))
    await new Promise((r) => setTimeout(r, 10))
    await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated")
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [PAU.id])
      await tx.query("insert into public.notes (month_id, body) values ($1, 'Llamar al banco')", [monthId])
    })
    const [notice] = await Effect.runPromise(Fiber.join(notices))
    expect(notice).toMatchObject({ source: "remote", table: "notes", monthId, changedBy: PAU.id })
    expect(await run(backend.getChange(notice!.changeId!))).toMatchObject({ tableName: "notes", action: "created", rowName: "Llamar al banco", changedByName: "Pau" })
    expect((await run(backend.getNoteBoard(monthScope(monthId)))).notes.map((n) => [n.body, n.color, n.createdByName])).toEqual([
      ["Llamar al banco", "blue", "Pau"]
    ])
    // Base expense history is only base expenses (trip notes also have no month).
    expect((await run(backend.getBaseHistory)).every((h) => h.tableName === "base_expenses")).toBe(true)
  })
})
