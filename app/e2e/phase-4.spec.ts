// Phase 4 e2e: several months (navigation, "Contra el mes anterior"), base expenses (screen,
// propagation with its skips and the reported count, "Repetir cada mes" on an existing
// expense) and extra income carried into the next month. Production build, LocalBackend,
// fresh database per test; screen AND database checked. Screenshots: docs/evidence/phase-4/.
import type { Page } from "@playwright/test"
import {
  collectErrors,
  colones,
  createDecember,
  createMonth,
  expect,
  localCall,
  localSql,
  setClock,
  shotIn,
  test
} from "./fixtures.ts"

const shot = shotIn("phase-4")

const expenseRow = (page: Page, name: string, slot: 30 | 15 = 30) =>
  page.getByTestId(`split-${slot}`).getByTestId("expense-row").filter({ has: page.getByRole("link", { name: new RegExp(`^${name},`) }) })

/** A month created through the Backend as the signed-in user (setup; the UI path is tested in phase 1). */
const createMonthViaBackend = (page: Page, label: string, periodStart: string) => {
  const [y, m] = periodStart.split("-").map(Number) as [number, number]
  const prev = m === 1 ? `${y - 1}-12-30` : `${y}-${String(m - 1).padStart(2, "0")}-${m === 3 ? "28" : "30"}`
  return localCall(page, "createMonthFromBase", {
    label, periodStart, salaryUsd: 3975, exchangeRate: 436, rateDate: null,
    payDate30: prev, payDate15: `${periodStart.slice(0, 8)}15`, excludeBaseIds: []
  }) as Promise<string>
}

const expenseIn = async (page: Page, monthId: string, name: string, slot: 30 | 15 = 30) =>
  (await localSql<{ id: string }>(page, "select id from public.month_expenses where month_id = $1 and name = $2 and slot = $3", [monthId, name, slot]))[0]!.id

const comparisonOf = (page: Page, monthId: string) =>
  localSql<{ change: string; name: string; slot: number; prev: number | null; cur: number | null; diff: number }>(
    page,
    `select change, name, slot::int, previous_amount_crc::float8 as prev, current_amount_crc::float8 as cur, difference_crc::float8 as diff
       from public.month_comparison($1)`,
    [monthId]
  )

const summaryOf = async (page: Page, monthId: string) =>
  (await localSql<{ salary: number; total: number; remaining: number }>(
    page,
    "select salary_crc::float8 as salary, total_expenses_salary::float8 as total, remaining::float8 as remaining from public.month_summary where month_id = $1",
    [monthId]
  ))[0]!

const signed = (n: number) => (n > 0 ? `+${colones(n)}` : colones(n))

// ---- 5. Contra el mes anterior (and the Nuevo mes preview) ----

test("two months: Nuevo mes previews the comparison; after changes in January the comparison shows exactly month_comparison", async ({ page }) => {
  const errors = collectErrors(page)
  const decId = await createDecember(page)

  // Diciembre is the first month.
  await expect(page.getByTestId("compare-card-detail")).toHaveText("Es el primer mes: no hay mes anterior.")
  await page.getByTestId("compare-card").click()
  await expect(page.getByTestId("compare-first")).toHaveText("Es el primer mes: no hay un mes anterior para comparar.")
  await page.getByRole("link", { name: "Volver" }).click()

  // Nuevo mes: Enero 2027 without "Feria" of the 15th.
  await createMonth(page, { month: "2027-01", salary: "3975", rate: "440" })
  const preview = page.getByTestId("new-month-compare")
  await expect(page.getByTestId("new-month-compare-summary")).toHaveText(
    "Con los gastos base marcados, contra Diciembre 2026: Mismos gastos y montos."
  )
  await page.getByTestId("base-checklist").getByRole("checkbox").nth(11).uncheck() // Feria, Pago 15
  await expect(page.getByTestId("new-month-compare-summary")).toHaveText(
    "Con los gastos base marcados, contra Diciembre 2026: 1 quitado."
  )
  const feria15 = (await localSql<{ id: string }>(page, "select id from public.base_expenses where name = 'Feria' and period_slot = 15"))[0]!.id
  const sqlPreview = await localSql<{ change: string; name: string; slot: number }>(
    page, "select change, name, slot::int from public.month_comparison_preview('2027-01-01', $1::uuid[])", [[feria15]]
  )
  expect(sqlPreview).toEqual([{ change: "removed", name: "Feria", slot: 15 }])
  await expect(preview.getByTestId("compare-row")).toHaveCount(1)
  await expect(preview.getByTestId("compare-removed")).toContainText("Feria")
  await expect(preview.getByTestId("compare-diff")).toHaveText("-₡25.000")
  await preview.scrollIntoViewIfNeeded()
  await shot(page, "01-new-month-compare-preview", false)
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  const janId = /#\/mes\/([0-9a-f-]{36})$/.exec(page.url())![1]!
  expect((await comparisonOf(page, janId)).map((r) => [r.change, r.name])).toEqual([["removed", "Feria"]])

  // January: change Agua, add Regalos, remove Casa.
  await expenseRow(page, "Agua").getByRole("link").click()
  await page.getByLabel("Monto (₡)").fill("52000")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await page.getByTestId("split-30").getByRole("link", { name: "Agregar gasto" }).click()
  await page.getByLabel("Concepto").fill("Regalos")
  await page.getByLabel("Monto (₡)").fill("80000")
  await page.getByRole("button", { name: "Guardar" }).click()
  await expenseRow(page, "Casa").getByRole("link").click()
  await page.getByRole("button", { name: "Eliminar gasto" }).click()
  await page.getByRole("button", { name: "Sí, eliminar" }).click()
  await expect(expenseRow(page, "Casa")).toHaveCount(0)

  const rows = await comparisonOf(page, janId)
  expect(rows.map((r) => [r.change, r.name, r.slot]).sort()).toEqual([
    ["added", "Regalos", 30], ["changed", "Agua", 30], ["removed", "Casa", 30], ["removed", "Feria", 15]
  ].sort())
  await expect(page.getByTestId("compare-card-detail")).toHaveText(
    "Contra Diciembre 2026: 1 agregado · 2 quitados · 1 cambió de monto"
  )
  await page.getByTestId("compare-card").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contra el mes anterior")
  await expect(page.getByText("Enero 2027 vs Diciembre 2026")).toBeVisible()
  const shown = page.getByTestId("compare-groups").getByTestId("compare-row")
  await expect(shown).toHaveCount(rows.length)
  for (const r of rows) {
    const row = page.getByTestId(`compare-${r.change}`).getByTestId("compare-row")
      .filter({ has: page.getByTestId("compare-name").getByText(r.name, { exact: true }) })
      .filter({ hasText: `Pago ${r.slot}` })
    await expect(row).toHaveCount(1)
    await expect(row.getByTestId("compare-diff")).toHaveText(signed(r.diff))
    if (r.prev !== null) await expect(row.getByTestId("compare-previous")).toHaveText(`antes ${colones(r.prev)}`)
    else await expect(row.getByTestId("compare-previous")).toHaveCount(0)
    if (r.cur !== null) await expect(row.getByTestId("compare-current")).toHaveText(colones(r.cur))
    else await expect(row.getByTestId("compare-current")).toHaveCount(0)
  }
  // Totals of both months from month_summary.
  const dec = await summaryOf(page, decId)
  const jan = await summaryOf(page, janId)
  for (const [testId, key] of [["totals-salary", "salary"], ["totals-expenses", "total"], ["totals-remaining", "remaining"]] as const) {
    await expect(page.getByTestId(testId).getByTestId("total-previous")).toHaveText(colones(dec[key]))
    await expect(page.getByTestId(testId).getByTestId("total-current")).toHaveText(colones(jan[key]))
  }
  await shot(page, "02-compare-january")
  expect(errors).toEqual([])
})

// ---- 6. Month navigation ----

test("month navigation: previous / next, the list of all months with state and Quedarían, and home opens the latest open month", async ({ page }) => {
  const errors = collectErrors(page)
  const decId = await createDecember(page)
  const janId = await createMonthViaBackend(page, "Enero 2027", "2027-01-01")
  await localCall(page, "closeMonth", janId)

  await expect(page.getByTestId("month-next")).toHaveText("Enero 2027 ›")
  await expect(page.getByTestId("month-prev")).toHaveCount(0)
  await page.getByTestId("month-next").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  await expect(page.getByTestId("month-prev")).toHaveText("‹ Diciembre 2026")
  await page.getByTestId("month-all").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Meses")
  const items = page.getByTestId("month-item")
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText("Enero 2027")
  await expect(items.nth(0).getByTestId("month-state")).toHaveText("Cerrado")
  await expect(items.nth(1).getByTestId("month-state")).toHaveText("Abierto")
  await expect(items.nth(0).getByTestId("month-remaining")).toHaveText(colones((await summaryOf(page, janId)).remaining))
  await expect(items.nth(1).getByTestId("month-remaining")).toHaveText(colones((await summaryOf(page, decId)).remaining))
  await shot(page, "03-months-list", false)

  // Home: the latest OPEN month (January is closed).
  await page.goto("./?local=1#/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await localCall(page, "reopenMonth", janId)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  expect(errors).toEqual([])
})

// ---- 7. Gastos base: propagation, skips, count ----

test("editing a base expense updates the current and later open months, skips paid, hand-edited and closed, and reports the count", async ({ page }) => {
  const errors = collectErrors(page)
  const decId = await createDecember(page)
  const jan = await createMonthViaBackend(page, "Enero 2027", "2027-01-01")
  const feb = await createMonthViaBackend(page, "Febrero 2027", "2027-02-01")
  const mar = await createMonthViaBackend(page, "Marzo 2027", "2027-03-01")
  const apr = await createMonthViaBackend(page, "Abril 2027", "2027-04-01")
  await localCall(page, "setExpensePaid", await expenseIn(page, decId, "Internet"), true) // paid: skipped
  await localCall(page, "updateExpense", await expenseIn(page, feb, "Internet"), { amountCrc: 28_000 }) // by hand: skipped
  await localCall(page, "closeMonth", mar) // closed: skipped

  await page.goto(`./?local=1#/mes/${decId}`)
  await page.getByTestId("base-link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gastos base")
  await expect(page.getByTestId("base-30").getByTestId("base-item")).toHaveCount(9)
  await expect(page.getByTestId("base-15").getByTestId("base-item")).toHaveCount(3)
  await shot(page, "04-base-expenses-list")
  await page.getByTestId("base-30").getByRole("link", { name: /^Internet, ₡27\.000/ }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gasto base")

  await expect(page.getByTestId("impact-sentence")).toContainText(
    "se aplica también al mes actual y a los siguientes que estén abiertos, menos a los gastos ya pagados o cambiados a mano"
  )
  const impact = page.getByTestId("impact-row")
  await expect(impact).toHaveText([
    "Diciembre 2026 · no cambia: ya está pagado",
    "Enero 2027 · se actualiza",
    "Febrero 2027 · no cambia: se cambió a mano en ese mes",
    "Marzo 2027 · no cambia: el mes está cerrado",
    "Abril 2027 · se actualiza"
  ])
  await page.getByLabel("Monto de cada mes (₡)").fill("30000")
  await setClock(page, "16:30")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByTestId("base-result")).toHaveText("Guardado. Se actualizaron 2 gastos: Enero 2027 (1), Abril 2027 (1).")
  await shot(page, "05-base-expense-saved")

  // The database agrees: amounts, and the propagated changes linked to the base change.
  const amounts = await localSql<{ label: string; a: number }>(
    page,
    `select m.label, e.amount_crc::int as a from public.expenses e join public.months m on m.id = e.month_id
      where e.name = 'Internet' order by m.period_start`
  )
  expect(amounts).toEqual([
    { label: "Diciembre 2026", a: 27_000 },
    { label: "Enero 2027", a: 30_000 },
    { label: "Febrero 2027", a: 28_000 },
    { label: "Marzo 2027", a: 27_000 },
    { label: "Abril 2027", a: 30_000 }
  ])
  const propagated = await localSql<{ month_id: string; by: string }>(
    page, "select month_id, changed_by_name as by from public.change_history where base_change_id is not null order by id"
  )
  expect(propagated).toEqual([{ month_id: jan, by: "David" }, { month_id: apr, by: "David" }])

  // January's Historial shows the base-driven change.
  await page.goto(`./?local=1#/mes/${jan}/historial`)
  const entry = page.getByTestId("history-entry").first()
  await expect(entry.getByTestId("entry-meta")).toHaveText("Cambio · David · 4:30 p. m.")
  await expect(entry.getByTestId("entry-title")).toHaveText("Internet")
  await expect(entry).toContainText("Por un cambio en Gastos base")
  await expect(entry.locator("s")).toHaveText("antes ₡27.000")
  await shot(page, "06-history-base-driven", false)
  expect(errors).toEqual([])
})

test("Gastos base: add one, deactivate it (moves to Desactivados, not copied to new months) and reactivate it", async ({ page }) => {
  const errors = collectErrors(page)
  const decId = await createDecember(page)
  await page.getByTestId("base-link").click()
  await page.getByRole("link", { name: "Agregar gasto base" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Agregar gasto base")
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(page.getByText("Escriba el concepto.")).toBeVisible()
  await page.getByLabel("Concepto").fill("Gimnasio")
  await page.getByLabel("Monto de cada mes (₡)").fill("15000")
  await page.getByTestId("pick-slot").getByRole("button", { name: "Pago 15" }).click()
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gastos base")
  const gym = page.getByTestId("base-15").getByRole("link", { name: /^Gimnasio, ₡15\.000/ })
  await expect(gym).toBeVisible()
  const [created] = await localSql<{ id: string; active: boolean; by: string }>(
    page, "select b.id, b.active, p.name as by from public.base_expenses b join public.profiles p on p.id = b.created_by where b.name = 'Gimnasio'"
  )
  expect(created).toMatchObject({ active: true, by: "David" })

  await gym.click()
  await page.getByRole("button", { name: "Desactivar" }).click()
  await expect(page.getByTestId("base-active").getByTestId("saved")).toHaveText("Desactivado")
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(page.getByTestId("base-inactive").getByRole("link", { name: /^Gimnasio, ₡15\.000, desactivado/ })).toBeVisible()
  await expect(page.getByTestId("base-15").getByTestId("base-item")).toHaveCount(3)
  await shot(page, "07-base-expenses-deactivated")
  expect((await localSql<{ active: boolean }>(page, "select active from public.base_expenses where id = $1", [created!.id]))[0]!.active).toBe(false)
  // A new month does not get it.
  const janId = await createMonthViaBackend(page, "Enero 2027", "2027-01-01")
  expect(await localSql(page, "select 1 from public.expenses where month_id = $1 and name = 'Gimnasio'", [janId])).toHaveLength(0)

  await page.getByTestId("base-inactive").getByRole("link").click()
  await page.getByRole("button", { name: "Activar otra vez" }).click()
  await expect(page.getByTestId("base-active").getByTestId("saved")).toHaveText("Activado")
  expect((await localSql<{ active: boolean }>(page, "select active from public.base_expenses where id = $1", [created!.id]))[0]!.active).toBe(true)
  await page.getByRole("link", { name: "Volver" }).click()
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${decId}$`))
  expect(errors).toEqual([])
})

// ---- 8. "Repetir cada mes" on an existing expense ----

test("Editar gasto: \"Repetir cada mes\" turns a one-off expense into a base expense and links to it", async ({ page }) => {
  const errors = collectErrors(page)
  const decId = await createDecember(page)
  const pp15 = (await localSql<{ id: string }>(page, "select id from public.pay_periods where month_id = $1 and slot = 15", [decId]))[0]!.id
  const regalosId = await localCall(page, "addExpense", {
    payPeriodId: pp15, name: "Regalos", amountCrc: 80_000, fundedBy: "salary", note: null, repeatMonthly: false
  }) as string

  await expenseRow(page, "Regalos", 15).getByRole("link").click()
  await expect(page.getByTestId("repeat-offer")).toBeVisible()
  await setClock(page, "16:40")
  await page.getByTestId("repeat-offer").getByRole("button", { name: "Repetir cada mes" }).click()
  const linked = page.getByTestId("repeat-linked")
  await expect(linked).toContainText("Se repite cada mes")
  await expect(linked.getByTestId("saved")).toHaveText("Ahora se repite cada mes")
  await linked.scrollIntoViewIfNeeded()
  await shot(page, "08-edit-expense-repeat", false)

  const [row] = await localSql<{ base_expense_id: string; base_synced: boolean }>(
    page, "select base_expense_id, base_synced from public.expenses where id = $1", [regalosId]
  )
  const [base] = await localSql<{ name: string; a: number; slot: number; by: string }>(
    page,
    `select b.name, b.default_amount_crc::int as a, b.period_slot::int as slot, p.name as by
       from public.base_expenses b join public.profiles p on p.id = b.created_by where b.id = $1`,
    [row!.base_expense_id]
  )
  expect(base).toEqual({ name: "Regalos", a: 80_000, slot: 15, by: "David" })
  expect(row!.base_synced).toBe(true)

  await page.getByTestId("expense-changes").getByTestId("change").first().waitFor()
  await expect(page.getByTestId("expense-changes").getByTestId("change").first()).toContainText("Cambio · David · hoy 4:40 p. m.")
  await linked.getByTestId("base-expense-link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gasto base")
  await expect(page.getByLabel("Concepto")).toHaveValue("Regalos")
  await expect(page.getByTestId("impact-row")).toHaveText(["Diciembre 2026 · se actualiza"])

  // The Historial says it in words.
  await page.goto(`./?local=1#/mes/${decId}/historial?filtro=cambios`)
  await expect(page.getByTestId("history-entry").first()).toContainText("Ahora se repite cada mes")
  // A new month gets it.
  const janId = await createMonthViaBackend(page, "Enero 2027", "2027-01-01")
  expect(await localSql(page, "select 1 from public.expenses where month_id = $1 and name = 'Regalos'", [janId])).toHaveLength(1)
  expect(errors).toEqual([])
})

// ---- Extra income carried into the next month ----

test("extra income left in December is carried into January's Extra card (extra_balance.carried_in)", async ({ page }) => {
  const errors = collectErrors(page)
  const decId = await createDecember(page)
  await localCall(page, "addExtraIncome", { monthId: decId, name: "Aguinaldo", amountCrc: 100_000, receivedOn: "2026-12-20", note: null })
  const pp30 = (await localSql<{ id: string }>(page, "select id from public.pay_periods where month_id = $1 and slot = 30", [decId]))[0]!.id
  await localCall(page, "addExpense", { payPeriodId: pp30, name: "Regalos", amountCrc: 30_000, fundedBy: "extra", note: null, repeatMonthly: false })
  const janId = await createMonthViaBackend(page, "Enero 2027", "2027-01-01")

  await page.goto(`./?local=1#/mes/${janId}`)
  const [x] = await localSql<{ carried: number; received: number; used: number; available: number }>(
    page,
    "select carried_in::float8 as carried, received::float8 as received, used::float8 as used, available::float8 as available from public.extra_balance where month_id = $1",
    [janId]
  )
  expect(x).toEqual({ carried: 70_000, received: 0, used: 0, available: 70_000 })
  const card = page.getByTestId("extra-card")
  await expect(card.getByTestId("extra-available")).toHaveText("₡70.000")
  await expect(card.getByTestId("extra-parts")).toHaveText("Del mes anterior")
  await card.scrollIntoViewIfNeeded()
  await shot(page, "09-extra-carried-into-january", false)
  // It stays small: it used to take about 390 px.
  expect((await card.boundingBox())!.height).toBeLessThan(140)

  // With more than one part, each says its amount, as the database has them.
  await localCall(page, "addExtraIncome", { monthId: janId, name: "Venta", amountCrc: 50_000, receivedOn: "2027-01-10", note: null })
  const janPp = (await localSql<{ id: string }>(page, "select id from public.pay_periods where month_id = $1 and slot = 15", [janId]))[0]!.id
  await localCall(page, "addExpense", { payPeriodId: janPp, name: "Zapatos", amountCrc: 20_000, fundedBy: "extra", note: null, repeatMonthly: false })
  await expect(card.getByTestId("extra-parts")).toHaveText("Del mes anterior ₡70.000 · Recibido ₡50.000 · Usado ₡20.000")
  await expect(card.getByTestId("extra-available")).toHaveText("₡100.000")
  await expect(card.getByTestId("extra-item")).toHaveCount(1)
  await shot(page, "10-extra-with-every-part", false)
  expect(errors).toEqual([])
})
