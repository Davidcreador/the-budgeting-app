// Phase 2 e2e: "the month" day to day, against the production build with LocalBackend.
// Every test starts from a fresh database (new browser context = new IndexedDB) and asserts
// on what the screen shows AND on the database behind it (LocalBackend inspector: the real
// views and the change history). Screenshots go to docs/evidence/phase-2/.
import type { Page } from "@playwright/test"
import { collectErrors, colones, createDecember, expect, FIXED_DAY, localCall, localSql, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-2")

const summaryOf = async (page: Page, monthId: string) =>
  (await localSql<{ remaining: number; salary_crc: number; total: number; source: string }>(
    page,
    `select remaining::float8 as remaining, salary_crc::float8 as salary_crc,
            total_expenses_salary::float8 as total, remaining_rate_source as source
       from public.month_summary where month_id = $1`,
    [monthId]
  ))[0]!

const splitOf = async (page: Page, monthId: string, slot: 30 | 15) =>
  (await localSql<{ left: number; paid: number; count: number; total: number }>(
    page,
    `select left_to_pay::float8 as left, paid_count::int as paid, expense_count::int as count, total_planned::float8 as total
       from public.pay_period_summary where month_id = $1 and slot = $2`,
    [monthId, slot]
  ))[0]!

const extraOf = async (page: Page, monthId: string) =>
  (await localSql<{ received: number; used: number; available: number; carried: number }>(
    page,
    `select received::float8 as received, used::float8 as used, available::float8 as available, carried_in::float8 as carried
       from public.extra_balance where month_id = $1`,
    [monthId]
  ))[0]!

const historyOf = (page: Page, rowId: string) =>
  localSql<{ action: string; by: string; fields: Array<{ field: string; before: unknown; after: unknown }> }>(
    page,
    `select action, changed_by_name as by, fields from public.change_history where row_id = $1 order by id`,
    [rowId]
  )

const expenseRow = (page: Page, name: string, slot: 30 | 15 = 30) =>
  page.getByTestId(`split-${slot}`).getByTestId("expense-row").filter({ has: page.getByRole("link", { name: new RegExp(`^${name},`) }) })

/** Today in Costa Rica for the page: the suite's fixed clock (fixtures.ts). */
const costaRicaToday = () => FIXED_DAY

// ---- 1. Agregar gasto ----

test("Agregar gasto: preselected split, Spanish validation, typed thousands, saves and shows the row", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const before = await summaryOf(page, monthId)

  await page.getByTestId("split-15").getByRole("link", { name: "Agregar gasto" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Agregar gasto")
  const slots = page.getByTestId("pick-slot")
  await expect(slots.getByRole("button", { name: "30 noviembre" })).toHaveAttribute("aria-pressed", "false")
  await expect(slots.getByRole("button", { name: "15 diciembre" })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("pick-funded-by").getByRole("button", { name: "Salario" })).toHaveAttribute("aria-pressed", "true")

  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(page.getByText("Escriba el concepto.")).toBeVisible()
  await expect(page.getByText("Escriba el monto en colones (mayor que cero).")).toBeVisible()
  await expect(page.getByLabel("Concepto")).toHaveAttribute("aria-invalid", "true")
  await shot(page, "01-add-expense-validation")

  await page.getByLabel("Concepto").fill("Marchamo")
  await page.getByLabel("Monto (₡)").pressSequentially("90000")
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("90.000")
  await page.getByLabel("Nota (opcional)").fill("Anual")
  await expect(page.getByText("Escriba el concepto.")).toHaveCount(0) // cleared once fixed
  await shot(page, "02-add-expense-filled")
  await page.getByRole("button", { name: "Guardar" }).click()

  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  const row = expenseRow(page, "Marchamo", 15)
  await expect(row).toBeVisible()
  await expect(row.getByTestId("row-amount")).toHaveText("₡90.000")
  await expect(row.getByTestId("row-note")).toBeVisible()

  const after = await summaryOf(page, monthId)
  expect(after.remaining).toBe(before.remaining - 90_000)
  await expect(page.getByTestId("remaining")).toHaveText(colones(after.remaining))
  await expect(page.getByTestId("split-15").getByTestId("split-total")).toHaveText(colones((await splitOf(page, monthId, 15)).total))
  await shot(page, "03-month-after-add")

  // The database recorded who added it.
  const [added] = await localSql<{ id: string; base_expense_id: string | null; note: string }>(
    page, `select id, base_expense_id, note from public.expenses where name = 'Marchamo'`
  )
  expect(added).toMatchObject({ base_expense_id: null, note: "Anual" })
  const history = await historyOf(page, added!.id)
  expect(history.map((h) => [h.action, h.by])).toEqual([["created", "David"]])
  expect(errors).toEqual([])
})

test("Agregar gasto with \"Repetir cada mes\" also creates the base expense, recorded under Pau", async ({ page }) => {
  await createDecember(page, "Pau")
  await page.getByTestId("split-30").getByRole("link", { name: "Agregar gasto" }).click()
  await expect(page.getByTestId("pick-slot").getByRole("button", { name: "30 noviembre" })).toHaveAttribute("aria-pressed", "true")
  await page.getByLabel("Concepto").fill("Gimnasio")
  await page.getByLabel("Monto (₡)").fill("15000")
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("15.000")
  const repeat = page.getByRole("switch", { name: "Repetir cada mes" })
  await expect(repeat).toHaveAttribute("aria-checked", "false")
  await repeat.click()
  await expect(repeat).toHaveAttribute("aria-checked", "true")
  await page.getByRole("button", { name: "Guardar" }).click()
  await expect(expenseRow(page, "Gimnasio", 30)).toBeVisible()

  const [base] = await localSql<{ id: string; default_amount_crc: number; period_slot: number; by: string }>(
    page,
    `select b.id, b.default_amount_crc::int, b.period_slot::int, p.name as by
       from public.base_expenses b join public.profiles p on p.id = b.created_by where b.name = 'Gimnasio'`
  )
  expect(base).toMatchObject({ default_amount_crc: 15_000, period_slot: 30, by: "Pau" })
  const [linked] = await localSql<{ n: number }>(page, `select count(*)::int as n from public.expenses where base_expense_id = $1`, [base!.id])
  expect(linked!.n).toBe(1)
  expect((await historyOf(page, base!.id)).map((h) => [h.action, h.by])).toEqual([["created", "Pau"]])
})

test("an expense paid with Extra leaves Quedarían unchanged and raises Extra Usado", async ({ page }) => {
  const monthId = await createDecember(page)
  const before = await summaryOf(page, monthId)
  const extraBefore = await extraOf(page, monthId)

  await page.getByTestId("split-15").getByRole("link", { name: "Agregar gasto" }).click()
  await page.getByLabel("Concepto").fill("Regalos")
  await page.getByLabel("Monto (₡)").fill("25000")
  await page.getByTestId("pick-funded-by").getByRole("button", { name: "Extra" }).click()
  await expect(page.getByTestId("pick-funded-by").getByRole("button", { name: "Extra" })).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "Guardar" }).click()

  const row = expenseRow(page, "Regalos", 15)
  await expect(row.getByTestId("row-extra")).toHaveText("Extra")
  const after = await summaryOf(page, monthId)
  const extraAfter = await extraOf(page, monthId)
  expect(after.remaining).toBe(before.remaining)
  expect(extraAfter.used).toBe(extraBefore.used + 25_000)
  await expect(page.getByTestId("remaining")).toHaveText(colones(before.remaining))
  await expect(page.getByTestId("extra-used")).toHaveText(colones(extraAfter.used))
  await expect(page.getByTestId("extra-available")).toHaveText(colones(extraAfter.available))
  await row.scrollIntoViewIfNeeded()
  await shot(page, "04-extra-funded-row", false)
})

// ---- 3. Mes: paid toggle and row details ----

test("Mes: the paid circle toggles paid in place and the split totals follow the SQL view", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const url = page.url()
  const hanna = expenseRow(page, "Hanna")
  const toggle = hanna.getByRole("button", { name: "Pagado: Hanna" })
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  const box = await toggle.boundingBox()
  expect(box!.width).toBeGreaterThanOrEqual(44)
  expect(box!.height).toBeGreaterThanOrEqual(44)

  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-pressed", "true")
  expect(page.url()).toBe(url) // never left the screen
  let split = await splitOf(page, monthId, 30)
  expect(split.paid).toBe(1)
  const split30 = page.getByTestId("split-30")
  await expect(split30.getByTestId("split-left")).toHaveText(colones(split.left))
  await expect(split30.getByTestId("split-paid-count")).toHaveText(`1 de ${split.count} pagados`)
  const [paidRow] = await localSql<{ paid_at: string | null }>(
    page, `select paid_at from public.expenses where month_id = $1 and name = 'Hanna'`, [monthId]
  )
  expect(paidRow!.paid_at).not.toBeNull()
  await expect(page.getByTestId("remaining")).toHaveText(colones((await summaryOf(page, monthId)).remaining))

  // Pay a second one, then shoot.
  await expenseRow(page, "Casa").getByRole("button", { name: "Pagado: Casa" }).click()
  await expect(split30.getByTestId("split-paid-count")).toHaveText(`2 de ${split.count} pagados`)
  split = await splitOf(page, monthId, 30)
  await expect(split30.getByTestId("split-left")).toHaveText(colones(split.left))
  // A fixed place: where the clicks left the page depends on when the rows were reordered.
  await split30.evaluate((el) => el.scrollIntoView({ block: "start" }))
  await shot(page, "05-month-paid-toggle", false)

  // Unmark: back to unpaid, recorded in history by David.
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  split = await splitOf(page, monthId, 30)
  expect(split.paid).toBe(1)
  await expect(split30.getByTestId("split-left")).toHaveText(colones(split.left))
  const id = await hanna.getAttribute("data-expense-id")
  const history = await historyOf(page, id!)
  expect(history.slice(-2).map((h) => [h.action, h.by, h.fields.map((f) => f.field)])).toEqual([
    ["updated", "David", ["paid_at"]],
    ["updated", "David", ["paid_at"]]
  ])

  // The toggle and the row link are separate: the link still opens Editar gasto.
  await hanna.getByRole("link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar gasto")
  expect(errors).toEqual([])
})

// ---- 2. Editar gasto ----

test("Editar gasto: prefilled, paid with a real amount, history list, and the Mes row shows plan and real", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await expenseRow(page, "Cel David").getByRole("link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar gasto")
  await expect(page.getByLabel("Concepto")).toHaveValue("Cel David")
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("12.000")
  await expect(page.getByTestId("pick-slot").getByRole("button", { name: "30 noviembre" })).toHaveAttribute("aria-pressed", "true")
  const paid = page.getByRole("switch", { name: "Pagado" })
  await expect(paid).toHaveAttribute("aria-checked", "false")
  await expect(page.getByLabel("Monto real (₡)")).toBeDisabled()
  const changes = page.getByTestId("expense-changes")
  await expect(changes.getByTestId("change")).toHaveCount(1)
  await expect(changes.getByTestId("change").first()).toContainText("Creado con los gastos base · ₡12.000")
  await expect(changes.getByTestId("change").first()).toContainText("David · hoy")
  await expect(changes.getByRole("link", { name: "Ver todo" })).toHaveAttribute("href", `#/mes/${monthId}/historial`)

  // Change the plan, mark paid with a different real amount, add a note.
  await page.getByLabel("Monto (₡)").fill("10000")
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("10.000")
  await paid.click()
  await expect(page.getByLabel("Monto real (₡)")).toBeEnabled()
  await page.getByLabel("Monto real (₡)").fill("10500")
  await page.getByLabel("Nota (opcional)").fill("Plan nuevo de Kölbi")
  await page.getByRole("button", { name: "Guardar cambios" }).click()

  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  const row = expenseRow(page, "Cel David")
  await expect(row.getByRole("button", { name: "Pagado: Cel David" })).toHaveAttribute("aria-pressed", "true")
  await expect(row.getByTestId("row-amount")).toHaveText("₡10.500")
  await expect(row.getByTestId("row-plan")).toHaveText("plan ₡10.000")
  // Screen readers hear which is which (the link's name repeats the visible text, then explains).
  await expect(row.getByRole("link")).toHaveAccessibleName("Cel David, plan ₡10.000 ₡10.500 (real), pagado, con nota. Editar")
  await expect(row.getByTestId("row-note")).toBeVisible()
  const [db] = await localSql<{ amount_crc: number; actual_amount_crc: number; note: string; paid_at: string | null }>(
    page, `select amount_crc::int, actual_amount_crc::int, note, paid_at from public.expenses where month_id = $1 and name = 'Cel David'`, [monthId]
  )
  expect(db).toMatchObject({ amount_crc: 10_000, actual_amount_crc: 10_500, note: "Plan nuevo de Kölbi" })
  expect(db!.paid_at).not.toBeNull()
  await row.scrollIntoViewIfNeeded()
  await shot(page, "06-month-row-plan-and-real", false)

  // One save = one history entry with every changed field.
  const id = await row.getAttribute("data-expense-id")
  const history = await historyOf(page, id!)
  expect(history.length).toBe(2)
  expect(history[1]!.by).toBe("David")
  expect(history[1]!.fields.map((f) => f.field).sort()).toEqual(["actual_amount_crc", "amount_crc", "note", "paid_at"])

  // Back in Editar gasto: the change is listed, old value crossed out.
  await row.getByRole("link").click()
  await expect(page.getByLabel("Monto real (₡)")).toHaveValue("10.500")
  const latest = page.getByTestId("expense-changes").getByTestId("change").first()
  await expect(latest.locator("s")).toContainText(["₡12.000"])
  await expect(latest).toContainText("₡12.000 → ₡10.000")
  await expect(latest).toContainText("Marcado como pagado")
  await expect(latest).toContainText("Monto real: antes igual al plan → ₡10.500")
  await shot(page, "07-edit-expense-with-history")

  // Unmarking paid clears the real amount (form and database).
  await page.getByRole("switch", { name: "Pagado" }).click()
  await expect(page.getByLabel("Monto real (₡)")).toHaveValue("")
  await expect(page.getByLabel("Monto real (₡)")).toBeDisabled()
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  const [unpaid] = await localSql<{ actual_amount_crc: number | null; paid_at: string | null }>(
    page, `select actual_amount_crc, paid_at from public.expenses where id = $1`, [id]
  )
  expect(unpaid).toEqual({ actual_amount_crc: null, paid_at: null })
  // Unpaid with a changed plan: the previous planned amount is crossed out on the row.
  await expect(row.getByTestId("row-previous")).toHaveText("₡12.000")
  await expect(row.getByTestId("row-amount")).toHaveText("₡10.000")
  await expect(row.getByRole("link")).toHaveAccessibleName(/^Cel David, ₡12\.000 ₡10\.000 \(antes ₡12\.000\)/)
  expect(errors).toEqual([])
})

test("Editar gasto: moving to the other split and switching to Extra", async ({ page }) => {
  const monthId = await createDecember(page)
  const before = await summaryOf(page, monthId)
  await expenseRow(page, "Feria").getByRole("link").click()
  await page.getByTestId("pick-slot").getByRole("button", { name: "15 diciembre" }).click()
  await page.getByTestId("pick-funded-by").getByRole("button", { name: "Extra" }).click()
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(page.getByTestId("split-15").getByTestId("expense-row")).toHaveCount(4)
  await expect(page.getByTestId("split-30").getByTestId("expense-row")).toHaveCount(8)
  const after = await summaryOf(page, monthId)
  expect(after.remaining).toBe(before.remaining + 30_000)
  await expect(page.getByTestId("remaining")).toHaveText(colones(after.remaining))
  await expect(page.getByTestId("extra-used")).toHaveText(colones((await extraOf(page, monthId)).used))
})

test("Eliminar gasto asks in the page first, then soft-deletes (kept in history)", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const before = await summaryOf(page, monthId)
  const row = expenseRow(page, "Carne")
  const id = await row.getAttribute("data-expense-id")
  await row.getByRole("link").click()
  await expect(page.getByText("Si lo elimina, queda en el historial y se puede restaurar.")).toBeVisible()
  page.on("dialog", () => {
    throw new Error("no browser dialogs")
  })
  await page.getByRole("button", { name: "Eliminar gasto" }).click()
  const confirm = page.getByTestId("confirm-delete")
  await expect(confirm).toContainText("¿Eliminar «Carne»?")
  await shot(page, "08-delete-confirmation")
  await confirm.getByRole("button", { name: "No, volver" }).click()
  await expect(confirm).toHaveCount(0)
  expect((await localSql<{ deleted_at: string | null }>(page, "select deleted_at from public.expenses where id = $1", [id]))[0]!.deleted_at)
    .toBeNull()

  await page.getByRole("button", { name: "Eliminar gasto" }).click()
  await page.getByTestId("confirm-delete").getByRole("button", { name: "Sí, eliminar" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(expenseRow(page, "Carne")).toHaveCount(0)
  const after = await summaryOf(page, monthId)
  expect(after.remaining).toBe(before.remaining + 40_000)
  await expect(page.getByTestId("remaining")).toHaveText(colones(after.remaining))
  const [deleted] = await localSql<{ deleted_at: string | null }>(page, "select deleted_at from public.expenses where id = $1", [id])
  expect(deleted!.deleted_at).not.toBeNull()
  expect((await historyOf(page, id!)).map((h) => [h.action, h.by]).at(-1)).toEqual(["deleted", "David"])

  // Opening the deleted expense's address says so instead of showing a form.
  await page.goto(`./?local=1#/mes/${monthId}/gasto/${id}`)
  await expect(page.getByTestId("deleted-notice")).toContainText("«Carne» fue eliminado.")
  expect(errors).toEqual([])
})

// ---- 4. Extra ----

test("Agregar extra: defaults to today, updates the Extra card from extra_balance; edit and delete an entry", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const card = page.getByTestId("extra-card")
  // Nothing yet: the amount and one line, no list.
  await expect(card.getByTestId("extra-available")).toHaveText("₡0")
  await expect(card.getByTestId("extra-parts")).toHaveText("Aparte del salario")
  await expect(card.getByTestId("extra-item")).toHaveCount(0)

  await card.getByRole("link", { name: "Agregar extra" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Agregar extra")
  await expect(page.getByLabel("Fecha en que llegó")).toHaveValue(costaRicaToday())
  await page.getByRole("button", { name: "Guardar extra" }).click()
  await expect(page.getByText("Escriba el concepto.")).toBeVisible()
  await page.getByLabel("Concepto").fill("Bono")
  await page.getByLabel("Monto (₡)").fill("100000")
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("100.000")
  await page.getByLabel("Nota (opcional)").fill("De la empresa")
  await shot(page, "09-add-extra")
  const remainingBefore = (await summaryOf(page, monthId)).remaining
  await page.getByRole("button", { name: "Guardar extra" }).click()

  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  let extra = await extraOf(page, monthId)
  expect(extra).toMatchObject({ received: 100_000, carried: 0 })
  await expect(card.getByTestId("extra-available")).toHaveText(colones(extra.available))
  await expect(card.getByTestId("extra-parts")).toHaveText("Recibido")   // the only part: its amount is the one above
  await expect(card.getByTestId("extra-item")).toHaveCount(1)
  await expect(card.getByTestId("extra-item")).toContainText("Bono")
  await expect(card.getByTestId("extra-item")).toContainText("₡100.000")
  expect((await summaryOf(page, monthId)).remaining).toBe(remainingBefore) // never in Quedarían
  const [row] = await localSql<{ id: string; received_on: string; by: string }>(
    page,
    `select x.id, x.received_on::text, p.name as by from public.extra_income x join public.profiles p on p.id = x.created_by`
  )
  expect(row).toMatchObject({ received_on: costaRicaToday(), by: "David" })
  await card.scrollIntoViewIfNeeded()
  await shot(page, "10-extra-card", false)

  // Edit the entry.
  await card.getByTestId("extra-item").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar extra")
  await expect(page.getByLabel("Concepto")).toHaveValue("Bono")
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("100.000")
  await page.getByLabel("Monto (₡)").fill("120000")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(card.getByTestId("extra-available")).toHaveText("₡120.000")
  expect((await extraOf(page, monthId)).received).toBe(120_000)

  // Delete it (soft), with the in-page confirmation.
  await card.getByTestId("extra-item").click()
  await page.getByRole("button", { name: "Eliminar extra" }).click()
  await page.getByTestId("confirm-delete").getByRole("button", { name: "Sí, eliminar" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(card.getByTestId("extra-item")).toHaveCount(0)
  await expect(card.getByTestId("extra-available")).toHaveText("₡0")
  extra = await extraOf(page, monthId)
  expect(extra.received).toBe(0)
  const [gone] = await localSql<{ deleted_at: string | null }>(page, "select deleted_at from public.extra_income where id = $1", [row!.id])
  expect(gone!.deleted_at).not.toBeNull()
  expect((await historyOf(page, row!.id)).map((h) => h.action)).toEqual(["created", "updated", "deleted"])
  expect(errors).toEqual([])
})

// ---- 5. Notas del mes ----

// Since phase 8 the month's notes are individual notes on a board (e2e/phase-8.spec.ts has the
// rest); this keeps the original promise: written explicitly, saved, recorded, still there after
// a reload.
test("Notas del mes: a note is written in the editor, saved explicitly with Guardar, recorded, and still there after a reload", async ({ page }) => {
  const monthId = await createDecember(page)
  const board = page.getByTestId("notes-board")
  await board.getByTestId("notes-empty").click()
  await page.getByRole("textbox", { name: "Texto de la nota" }).fill("Aguinaldo llega el 20")
  // Nothing is saved until Guardar.
  expect(await localSql(page, "select 1 from public.notes")).toHaveLength(0)
  await page.getByTestId("note-save").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  const card = board.getByTestId("note-card")
  await expect(card).toHaveCount(1)
  await expect(card.getByTestId("note-body")).toHaveText("Aguinaldo llega el 20")
  // The same place on screen on every run: what loads around the board first, then scroll to it.
  await expect(page.getByTestId("compare-card-detail")).not.toHaveText("Cargando…")
  await board.evaluate((el) => window.scrollTo(0, Math.round(el.getBoundingClientRect().top + window.scrollY - 80)))
  await page.waitForTimeout(500) // the new note's entrance
  await shot(page, "11-month-note-saved", false)

  const [n] = await localSql<{ id: string; body: string; month_id: string }>(page, "select id, body, month_id from public.notes")
  expect(n).toMatchObject({ body: "Aguinaldo llega el 20", month_id: monthId })
  const history = await historyOf(page, n!.id)
  expect(history).toMatchObject([{ action: "created", by: "David" }])
  expect(history[0]!.fields.find((f) => f.field === "body")).toEqual({ field: "body", before: null, after: "Aguinaldo llega el 20" })

  await page.waitForTimeout(500) // PGlite relaxed durability: let IndexedDB catch up before the reload
  await page.reload()
  await expect(page.getByTestId("notes-board").getByTestId("note-body")).toHaveText("Aguinaldo llega el 20")
})

// ---- 6. Real exchange rate and Editar mes ----

test("Tipo de cambio real: enter it, Quedarían follows it, then change and clear it", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await expect(page.getByText("Quedarían (aprox.)")).toBeVisible()
  await page.getByTestId("real-rate-action").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tipo de cambio real")
  await page.getByRole("textbox", { name: "Tipo de cambio real" }).fill("440,5")
  await page.getByLabel("Fecha").fill("2026-11-30")
  await expect(page.getByTestId("real-salary-preview")).toHaveText("₡1.750.988")
  await shot(page, "12-real-rate-form")
  await page.getByRole("button", { name: "Guardar tipo de cambio real" }).click()

  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  const s = await summaryOf(page, monthId)
  expect(s).toMatchObject({ source: "actual", salary_crc: 1_750_988 })
  await expect(page.getByTestId("remaining")).toHaveText(colones(s.remaining))
  await expect(page.getByTestId("salary")).toHaveText("₡1.750.988")
  await expect(page.getByText("Quedarían", { exact: true })).toBeVisible()
  await expect(page.getByTestId("rate-planned")).toContainText("Plan · ₡436")
  await expect(page.getByTestId("rate-planned")).toContainText("₡1.733.100")
  await expect(page.getByTestId("rate-actual")).toContainText("Tipo de cambio real: ₡440,5 (30 noviembre)")
  await expect(page.getByTestId("rate-actual")).toContainText("₡1.750.988")
  await shot(page, "13-month-with-real-rate", false)

  // Change it.
  await page.getByTestId("real-rate-action").click()
  await expect(page.getByRole("textbox", { name: "Tipo de cambio real" })).toHaveValue("440,5")
  await page.getByRole("textbox", { name: "Tipo de cambio real" }).fill("441")
  await page.getByRole("button", { name: "Guardar tipo de cambio real" }).click()
  await expect(page.getByTestId("salary")).toHaveText(colones(Math.round(3975 * 441)))

  // Clear it: back to the planned rate.
  await page.getByTestId("real-rate-action").click()
  await page.getByRole("button", { name: "Quitar el tipo de cambio real" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(page.getByText("Quedarían (aprox.)")).toBeVisible()
  const cleared = await summaryOf(page, monthId)
  expect(cleared).toMatchObject({ source: "planned", salary_crc: 1_733_100 })
  await expect(page.getByTestId("remaining")).toHaveText(colones(cleared.remaining))
  const history = await historyOf(page, monthId)
  expect(history.slice(-3).map((h) => h.fields.map((f) => f.field).sort())).toEqual([
    ["actual_rate", "actual_rate_date"],
    ["actual_rate"],
    ["actual_rate", "actual_rate_date"]
  ])
  expect(errors).toEqual([])
})

test("Editar mes: salary, planned rate, pay dates and subs saved together", async ({ page }) => {
  const monthId = await createDecember(page)
  await page.getByRole("link", { name: "Editar mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar mes")
  await expect(page.getByLabel("Salario (USD)")).toHaveValue("3975")
  await expect(page.getByLabel("Tipo de cambio BAC (plan)")).toHaveValue("436")
  await expect(page.getByLabel("Pago del 30")).toHaveValue("2026-11-30")
  await page.getByLabel("Salario (USD)").fill("4000")
  await page.getByLabel("Tipo de cambio BAC (plan)").fill("438")
  await expect(page.getByTestId("salary-preview")).toHaveText("₡1.752.000")
  await page.getByLabel("Pago del 30").fill("2026-11-28")
  await page.getByLabel("Suscripciones (USD, opcional)").fill("150")
  await shot(page, "14-edit-month")
  await page.getByRole("button", { name: "Guardar cambios" }).click()

  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(page.getByTestId("split-30").getByRole("heading")).toHaveText("28 noviembre")
  await expect(page.getByTestId("salary")).toHaveText("₡1.752.000")
  await expect(page.getByTestId("rate-line")).toContainText("$4.000 × ₡438 (BAC, plan) · subs $150")
  const s = await summaryOf(page, monthId)
  await expect(page.getByTestId("remaining")).toHaveText(colones(s.remaining))
  const [m] = await localSql<{ salary_usd: number; exchange_rate: number; subs_usd: number }>(
    page, "select salary_usd::float8, exchange_rate::float8, subs_usd::float8 from public.months where id = $1", [monthId]
  )
  expect(m).toEqual({ salary_usd: 4000, exchange_rate: 438, subs_usd: 150 })

  // The planned-rate field accepts "440,5" too.
  await page.getByRole("link", { name: "Editar mes" }).click()
  await page.getByLabel("Tipo de cambio BAC (plan)").fill("")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByText("Escriba el tipo de cambio de compra del BAC.")).toBeVisible()
})

// ---- 7. Closed month ----

test("a closed month disables every control of these screens, with a notice", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const hannaId = await expenseRow(page, "Hanna").getAttribute("data-expense-id")
  await localCall(page, "addExtraIncome", { monthId, name: "Bono", amountCrc: 50_000, receivedOn: "2026-12-01", note: null })
  await localCall(page, "closeMonth", monthId)

  await expect(page.getByTestId("closed-notice")).toContainText("Mes cerrado")
  const toggles = page.getByTestId("toggle-paid")
  await expect(toggles).toHaveCount(12)
  for (const t of await toggles.all()) await expect(t).toBeDisabled()
  await expect(page.getByRole("link", { name: "Agregar gasto" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Agregar extra" })).toHaveCount(0)
  await expect(page.getByTestId("real-rate-action")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Editar mes" })).toHaveCount(0)
  await expect(page.getByTestId("notes-locked")).toHaveText("Mes cerrado: las notas se pueden leer, pero no cambiar.")
  await expect(page.getByTestId("notes-board").getByRole("link", { name: "Nueva nota" })).toHaveCount(0)
  await shot(page, "15-closed-month")

  const checks: ReadonlyArray<readonly [string, string]> = [
    [`#/mes/${monthId}/agregar?slot=30`, "Guardar"],
    [`#/mes/${monthId}/gasto/${hannaId}`, "Guardar cambios"],
    [`#/mes/${monthId}/extra`, "Guardar extra"],
    [`#/mes/${monthId}/tipo-de-cambio`, "Guardar tipo de cambio real"],
    [`#/mes/${monthId}/editar`, "Guardar cambios"]
  ]
  for (const [hash, button] of checks) {
    await page.goto(`./?local=1${hash}`)
    await expect(page.getByTestId("closed-notice")).toBeVisible()
    const fields = page.getByRole("main").getByRole("textbox")
    await expect(fields.first()).toBeVisible()
    for (const field of await fields.all()) await expect(field).toBeDisabled()
    if (button === "Guardar") await expect(page.getByRole("button", { name: button })).toBeDisabled()
    else await expect(page.getByRole("button", { name: button })).toHaveCount(0)
    if (hash.includes("/gasto/")) {
      await expect(page.getByRole("button", { name: "Eliminar gasto" })).toHaveCount(0)
      await shot(page, "16-closed-edit-expense")
    }
  }
  const extraId = (await localSql<{ id: string }>(page, "select id from public.extra_income"))[0]!.id
  await page.goto(`./?local=1#/mes/${monthId}/extra/${extraId}`)
  await expect(page.getByTestId("closed-notice")).toBeVisible()
  await expect(page.getByRole("button", { name: "Eliminar extra" })).toHaveCount(0)
  expect(errors).toEqual([])
})

// ---- 8. Refused writes ----

test("a write the database refuses shows the reason in Spanish and keeps the screen as it was", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const hanna = expenseRow(page, "Hanna")
  const hannaId = await hanna.getAttribute("data-expense-id")

  // Someone else closes the month; this screen has not heard yet (simulated: a direct SQL write).
  const closeBehindTheScreen = () =>
    localSql(page, "update public.months set closed_at = now() where id = $1", [monthId])
  // Reopened through the Backend, so the screen hears about it (as with realtime).
  const reopen = () => localCall(page, "reopenMonth", monthId)

  // Paid toggle on Mes.
  await closeBehindTheScreen()
  await hanna.getByRole("button", { name: "Pagado: Hanna" }).click()
  await expect(page.getByTestId("split-30").getByRole("alert")).toHaveText("Este mes está cerrado. Reábralo para hacer cambios.")
  await expect(hanna.getByRole("button", { name: "Pagado: Hanna" })).toHaveAttribute("aria-pressed", "false")
  await shot(page, "17-refused-paid-toggle", false)
  await reopen()
  await expect(hanna.getByRole("button", { name: "Pagado: Hanna" })).toBeEnabled()

  // Guardar cambios in Editar gasto: nothing saved, the typed values stay, the reason is shown.
  await hanna.getByRole("link").click()
  await page.getByLabel("Monto (₡)").fill("400000")
  await page.getByRole("switch", { name: "Pagado" }).click()
  await page.getByLabel("Monto real (₡)").fill("410000")
  await closeBehindTheScreen()
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByRole("alert")).toHaveText("Este mes está cerrado. Reábralo para hacer cambios.")
  await expect(page).toHaveURL(new RegExp(`/gasto/${hannaId}$`))
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("400.000")
  await expect(page.getByLabel("Monto real (₡)")).toHaveValue("410.000")
  await expect(page.getByRole("button", { name: "Guardar cambios" })).toBeEnabled()
  const [db] = await localSql<{ amount_crc: number; paid_at: string | null; actual_amount_crc: number | null }>(
    page, "select amount_crc::int, paid_at, actual_amount_crc from public.expenses where id = $1", [hannaId]
  )
  expect(db).toEqual({ amount_crc: 420_000, paid_at: null, actual_amount_crc: null })
  await shot(page, "18-refused-save")

  // A note: the text stays on the note, with the reason; nothing is saved.
  await reopen()
  await page.getByRole("link", { name: "Cancelar" }).click()
  await page.getByTestId("notes-board").getByRole("link", { name: /Nueva nota/ }).click()
  await page.getByRole("textbox", { name: "Texto de la nota" }).fill("Nota que no entra")
  await closeBehindTheScreen()
  await page.getByTestId("note-save").click()
  await expect(page.getByRole("alert")).toHaveText("Este mes está cerrado. Reábralo para hacer cambios.")
  await expect(page.getByRole("textbox", { name: "Texto de la nota" })).toHaveValue("Nota que no entra")
  expect(await localSql(page, "select 1 from public.notes")).toHaveLength(0)
  expect(errors).toEqual([])
})
