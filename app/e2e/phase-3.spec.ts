// Phase 3 e2e: traceability made visible (Historial, Deshacer / Restaurar, Eliminados, closing
// and reopening a month), against the production build with LocalBackend. Every test starts
// from a fresh database and checks the screen AND the database behind it (change_history read
// through the LocalBackend inspector). Screenshots go to docs/evidence/phase-3/.
import type { Page } from "@playwright/test"
import {
  collectErrors,
  colones,
  createDecember,
  expect,
  localCall,
  localSql,
  setClock,
  shotIn,
  test
} from "./fixtures.ts"

const shot = shotIn("phase-3")

const expenseRow = (page: Page, name: string, slot: 30 | 15 = 30) =>
  page.getByTestId(`split-${slot}`).getByTestId("expense-row").filter({ has: page.getByRole("link", { name: new RegExp(`^${name},`) }) })

const expenseId = async (page: Page, name: string, slot: 30 | 15 = 30) =>
  (await localSql<{ id: string }>(
    page,
    `select e.id from public.month_expenses e where e.name = $1 and e.slot = $2`,
    [name, slot]
  ))[0]!.id

const historyRows = (page: Page, rowId: string) =>
  localSql<{ id: number; action: string; by: string; undo_of: number | null; undone_by: number | null; fields: Array<{ field: string; before: unknown; after: unknown }> }>(
    page,
    `select id::int, action, changed_by_name as by, undo_of::int, undone_by::int, fields from public.change_history where row_id = $1 order by id`,
    [rowId]
  )

const entry = (page: Page, changeId: number) => page.locator(`[data-testid="history-entry"][data-change-id="${changeId}"]`)

const switchTo = async (page: Page, name: "David" | "Pau") => {
  await page.getByRole("button", { name: `Cambiar a ${name}` }).click()
  await expect(page.getByTestId("current-user")).toHaveText(name)
}

/** Opens Editar gasto for a row on Mes, sets a new planned amount and saves. */
const editAmount = async (page: Page, name: string, amount: string) => {
  await expenseRow(page, name).getByRole("link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar gasto")
  await page.getByLabel("Monto (₡)").fill(amount)
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Editar gasto")
}

// ---- 1 + 2. Historial, Deshacer by another person ----

test("Historial: a change by David, undone by Pau, shows both entries with their authors and the value is back", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page, "David")
  const celId = await expenseId(page, "Cel David")

  await setClock(page, "16:05")
  await editAmount(page, "Cel David", "17000")
  await expect(expenseRow(page, "Cel David").getByTestId("row-amount")).toHaveText("₡17.000")

  await switchTo(page, "Pau")
  await setClock(page, "16:10")
  await page.getByTestId("history-card").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Historial")
  await expect(page.getByTestId("history-day").first()).toHaveText("Hoy, 30 de noviembre")

  const [, change] = await historyRows(page, celId)
  expect(change).toMatchObject({ action: "updated", by: "David" })
  const changed = entry(page, change!.id)
  await expect(changed.getByTestId("entry-meta")).toHaveText("Cambio · David · 4:05 p. m.")
  await expect(changed.getByTestId("entry-title")).toHaveText("Cel David")
  await expect(changed.locator("s")).toHaveText("antes ₡12.000")
  await expect(changed.locator(".change__new")).toHaveText("₡17.000")

  // "Mes creado" folds the 12 copied base expenses into one entry.
  const created = page.locator('[data-testid="history-entry"][data-kind="Mes creado"]')
  await expect(created.getByTestId("entry-title")).toHaveText("Diciembre 2026 · 12 gastos base")
  await expect(created).toContainText("Salario $3.975 × ₡436")
  await expect(created.getByTestId("undo-button")).toHaveCount(0) // creating a month is not undoable

  await changed.getByRole("button", { name: "Deshacer: Cel David" }).click()
  await expect(changed.getByTestId("undo-done")).toHaveText("Deshecho")
  await expect(changed.getByTestId("entry-undone")).toHaveText("Deshecho por Pau · 4:10 p. m. · Ver")
  await expect(changed.getByTestId("undo-button")).toHaveCount(0) // already undone: no second button

  // The undo is its own entry, by Pau, linked to David's change.
  const rows = await historyRows(page, celId)
  const undo = rows.at(-1)!
  expect(undo).toMatchObject({ action: "updated", by: "Pau", undo_of: change!.id })
  expect(undo.fields).toEqual([{ field: "amount_crc", before: 17_000, after: 12_000 }])
  expect(rows.find((r) => r.id === change!.id)!.undone_by).toBe(undo.id)
  const undoEntry = entry(page, undo.id)
  await expect(undoEntry.getByTestId("entry-meta")).toHaveText("Deshecho · Pau · 4:10 p. m.")
  await expect(undoEntry.getByTestId("entry-undo-of")).toHaveText("Deshace el cambio de David · 4:05 p. m. · Ver el cambio")
  const [amount] = await localSql<{ a: number }>(page, "select amount_crc::int as a from public.expenses where id = $1", [celId])
  expect(amount!.a).toBe(12_000)
  await shot(page, "01-history-undo-by-pau")

  // The link from the undone change shows the pair.
  await changed.getByRole("link", { name: "Ver" }).click()
  await expect(page.getByTestId("focus-notice")).toBeVisible()
  await expect(page.getByTestId("history-entry")).toHaveCount(2)
  await expect(entry(page, undo.id)).toHaveClass(/is-selected/) // the link points at the undo
  await shot(page, "02-history-undo-linked", false)
  await page.getByRole("link", { name: "Ver todo" }).click()

  // Filters are real toggle buttons.
  const filters = page.getByTestId("history-filters")
  await expect(filters.getByRole("button", { name: "Todo" })).toHaveAttribute("aria-pressed", "true")
  await filters.getByRole("button", { name: "Cambios" }).click()
  await expect(filters.getByRole("button", { name: "Cambios" })).toHaveAttribute("aria-pressed", "true")
  await expect(filters.getByRole("button", { name: "Todo" })).toHaveAttribute("aria-pressed", "false")
  await expect(page.getByTestId("history-entry")).toHaveCount(2)
  await filters.getByRole("button", { name: "Agregados" }).click()
  await expect(page.getByTestId("history-entry")).toHaveCount(1)
  await filters.getByRole("button", { name: "Eliminados" }).click()
  await expect(page.getByTestId("history-empty")).toHaveText("No hay nada eliminado en este mes.")

  // Back on Mes, the value is back.
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(expenseRow(page, "Cel David").getByTestId("row-amount")).toHaveText("₡12.000")
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  expect(errors).toEqual([])
})

// ---- 2. Refused undo ----

test("Deshacer is refused after a later change, and on a month closed behind the screen, with the reason in Spanish", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const aguaId = await expenseId(page, "Agua")
  await setClock(page, "16:00")
  await editAmount(page, "Agua", "50000")
  await setClock(page, "16:02")
  await editAmount(page, "Agua", "52000")

  await page.getByTestId("history-card").click()
  const [, first, second] = await historyRows(page, aguaId)
  await entry(page, first!.id).getByRole("button", { name: "Deshacer: Agua" }).click()
  await expect(entry(page, first!.id).getByTestId("undo-error")).toHaveText(
    "No se puede deshacer: ese dato cambió otra vez después. Deshaga primero el cambio más reciente."
  )
  await shot(page, "03-undo-refused-newer-change", false)
  const [now] = await localSql<{ a: number }>(page, "select amount_crc::int as a from public.expenses where id = $1", [aguaId])
  expect(now!.a).toBe(52_000)
  expect(await historyRows(page, aguaId)).toHaveLength(3) // nothing recorded

  // Someone closes the month elsewhere; this screen still offers "Deshacer" on the newer change.
  await localSql(page, "update public.months set closed_at = now()")
  await entry(page, second!.id).getByRole("button", { name: "Deshacer: Agua" }).click()
  await expect(entry(page, second!.id).getByTestId("undo-error")).toHaveText(
    "No se puede deshacer: el mes está cerrado. Reábralo primero."
  )
  expect(await historyRows(page, aguaId)).toHaveLength(3)
  expect(errors).toEqual([])
})

// ---- 2 + 3. Deleted rows: Eliminados link, Restaurar ----

test("delete → Eliminados (1) on Mes → Historial filtered to Eliminados → Restaurar → the row is back on Mes", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await expect(page.getByTestId("deleted-link")).toHaveCount(0)
  const carneId = await expenseId(page, "Carne")
  const before = (await localSql<{ r: number }>(page, "select remaining::float8 as r from public.month_summary"))[0]!.r

  await setClock(page, "15:50")
  await expenseRow(page, "Carne").getByRole("link").click()
  await page.getByRole("button", { name: "Eliminar gasto" }).click()
  await page.getByRole("button", { name: "Sí, eliminar" }).click()
  await expect(expenseRow(page, "Carne")).toHaveCount(0)

  const link = page.getByTestId("deleted-link")
  await expect(link).toContainText("Eliminados (1)")
  await link.scrollIntoViewIfNeeded()
  await shot(page, "04-month-deleted-link", false)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}/historial\\?filtro=eliminados$`))
  await expect(page.getByTestId("history-filters").getByRole("button", { name: "Eliminados" })).toHaveAttribute("aria-pressed", "true")
  const items = page.getByTestId("history-entry")
  await expect(items).toHaveCount(1)
  await expect(items.getByTestId("entry-meta")).toHaveText("Eliminado · David · 3:50 p. m.")
  await expect(items.getByTestId("entry-title")).toHaveText("Carne · ₡40.000")
  await expect(items).toContainText("Pago del 30 de noviembre")

  await setClock(page, "15:52")
  await items.getByRole("button", { name: "Restaurar: Carne" }).click()
  await expect(items.getByTestId("undo-done")).toHaveText("Restaurado")
  await expect(items.getByTestId("entry-undone")).toHaveText("Restaurado por David · 3:52 p. m. · Ver")
  await shot(page, "05-history-eliminados-restored", false)

  const rows = await historyRows(page, carneId)
  expect(rows.map((r) => [r.action, r.by])).toEqual([["created", "David"], ["deleted", "David"], ["restored", "David"]])
  expect(rows[2]!.undo_of).toBe(rows[1]!.id)
  const [row] = await localSql<{ deleted_at: string | null }>(page, "select deleted_at from public.expenses where id = $1", [carneId])
  expect(row!.deleted_at).toBeNull()

  await page.getByRole("link", { name: "Volver" }).click()
  await expect(expenseRow(page, "Carne").getByTestId("row-amount")).toHaveText("₡40.000")
  await expect(page.getByTestId("deleted-link")).toHaveCount(0)
  const after = (await localSql<{ r: number }>(page, "select remaining::float8 as r from public.month_summary"))[0]!.r
  expect(after).toBe(before)
  await expect(page.getByTestId("remaining")).toHaveText(colones(after))
  expect(errors).toEqual([])
})

test("Editar gasto: Deshacer from \"Cambios de este gasto\", and Restaurar on a deleted expense's page", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const internetId = await expenseId(page, "Internet")
  await setClock(page, "16:20")
  await editAmount(page, "Internet", "30000")

  await expenseRow(page, "Internet").getByRole("link").click()
  const changes = page.getByTestId("expense-changes")
  const changeId = (await historyRows(page, internetId)).at(-1)!.id
  const latest = changes.locator(`[data-change-id="${changeId}"]`)
  await expect(latest).toContainText("Cambio · David · hoy 4:20 p. m.")
  await latest.getByRole("button", { name: "Deshacer: Internet" }).click()
  await expect(latest.getByTestId("undo-done")).toHaveText("Deshecho")
  // The form follows the database: the amount is back.
  await expect(page.getByLabel("Monto (₡)")).toHaveValue("27.000")
  await expect(changes.getByTestId("change").first()).toContainText("Deshecho · David")
  await shot(page, "06-edit-expense-undo")
  const [amount] = await localSql<{ a: number }>(page, "select amount_crc::int as a from public.expenses where id = $1", [internetId])
  expect(amount!.a).toBe(27_000)

  // Delete it, then open its address: Restaurar is right there.
  await page.getByRole("button", { name: "Eliminar gasto" }).click()
  await page.getByRole("button", { name: "Sí, eliminar" }).click()
  await page.goto(`./?local=1#/mes/${monthId}/gasto/${internetId}`)
  await expect(page.getByTestId("deleted-notice")).toBeVisible()
  await page.getByTestId("expense-changes").getByRole("button", { name: "Restaurar: Internet" }).click()
  await expect(page.getByRole("button", { name: "Guardar cambios" })).toBeVisible()
  await expect(page.getByLabel("Concepto")).toHaveValue("Internet")
  const rows = await historyRows(page, internetId)
  expect(rows.at(-1)).toMatchObject({ action: "restored", by: "David", undo_of: rows.at(-2)!.id })
  expect(errors).toEqual([])
})

// ---- 4. Cerrar mes / Reabrir ----

test("close month (unpaid warning) → every edit path refused or disabled → Pau reopens → edits work → history shows both", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page, "David")
  await expenseRow(page, "Hanna").getByTestId("toggle-paid").click()
  await expect(expenseRow(page, "Hanna").getByTestId("toggle-paid")).toHaveAttribute("aria-pressed", "true")
  const aguaId = await expenseId(page, "Agua")
  await localCall(page, "updateExpense", aguaId, { amountCrc: 50_000 }) // something undoable

  await setClock(page, "17:30")
  await page.getByTestId("close-action").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cerrar mes")
  const confirm = page.getByTestId("close-confirm")
  await expect(confirm).toContainText("Ya no se puede agregar, cambiar, eliminar ni deshacer nada de este mes")
  // The unpaid warning reads pay_period_summary: "n de m pagados" and "Falta por pagar" per split.
  const splits = await localSql<{ slot: number; left: number; paid: number; n: number }>(
    page,
    "select slot::int, left_to_pay::float8 as left, paid_count::int as paid, expense_count::int as n from public.pay_period_summary where month_id = $1",
    [monthId]
  )
  for (const s of splits) {
    const block = page.getByTestId(`close-split-${s.slot}`)
    await expect(block).toContainText(`${s.paid} de ${s.n} pagados`)
    await expect(block.getByTestId("close-left")).toHaveText(colones(s.left))
  }
  await expect(page.getByTestId("close-split-30")).toContainText("Sin pagar (8): Casa, Agua")
  await expect(page.getByRole("button", { name: "Sí, cerrar mes" })).toBeEnabled() // a warning, not a blocker
  await shot(page, "07-close-confirm")
  await page.getByRole("button", { name: "Sí, cerrar mes" }).click()

  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(page.getByTestId("closed-month")).toHaveText("Mes cerrado por David · 30 de noviembre de 2026")
  await expect(page.getByTestId("reopen-action")).toHaveText("Reabrir mes")
  const [closed] = await localSql<{ closed_at: string | null; by: string }>(
    page, "select m.closed_at, p.name as by from public.months m join public.profiles p on p.id = m.closed_by where m.id = $1", [monthId]
  )
  expect(closed).toMatchObject({ by: "David" })
  await page.getByTestId("close-section").scrollIntoViewIfNeeded()
  await shot(page, "08-month-closed", false)

  // Every edit path: disabled on screen ...
  for (const t of await page.getByTestId("toggle-paid").all()) await expect(t).toBeDisabled()
  await expect(page.getByRole("link", { name: "Agregar gasto" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Agregar extra" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Editar mes" })).toHaveCount(0)
  await expect(page.getByTestId("notes-locked")).toBeVisible()
  await expect(page.getByTestId("notes-board").getByRole("link", { name: /Nueva nota/ })).toHaveCount(0)
  await expenseRow(page, "Agua").getByRole("link").click()
  await expect(page.getByTestId("closed-notice")).toBeVisible()
  await expect(page.getByRole("button", { name: "Guardar cambios" })).toHaveCount(0)
  await expect(page.getByTestId("repeat-offer")).toHaveCount(0)
  await expect(page.getByTestId("expense-changes").getByTestId("undo-button")).toHaveCount(0)
  await page.goto(`./?local=1#/mes/${monthId}/historial`)
  await expect(page.getByTestId("closed-notice")).toHaveText("Mes cerrado: para deshacer o restaurar algo, primero reabra el mes.")
  await expect(page.getByTestId("history-entry").first()).toBeVisible()
  await expect(page.getByTestId("undo-button")).toHaveCount(0)
  // ... and refused by the database behind it.
  const [aguaChange] = await localSql<{ id: number }>(
    page, "select id::int from public.change_history where row_id = $1 and action = 'updated' order by id desc limit 1", [aguaId]
  )
  await expect(localCall(page, "undoChange", aguaChange!.id)).rejects.toThrow(/is closed/)
  await expect(localCall(page, "updateExpense", aguaId, { amountCrc: 1 })).rejects.toThrow(/is closed/)
  await expect(localCall(page, "makeExpenseRepeat", aguaId)).rejects.toThrow(/is closed/)
  const [still] = await localSql<{ a: number }>(page, "select amount_crc::int as a from public.expenses where id = $1", [aguaId])
  expect(still!.a).toBe(50_000)

  // Pau reopens.
  await page.goto(`./?local=1#/mes/${monthId}`)
  await switchTo(page, "Pau")
  await setClock(page, "18:00")
  await page.getByTestId("reopen-action").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reabrir mes")
  await expect(page.getByTestId("reopen-confirm")).toContainText("¿Reabrir Diciembre 2026?")
  await shot(page, "09-reopen-confirm", false)
  await page.getByRole("button", { name: "Sí, reabrir" }).click()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(page.getByTestId("closed-month")).toHaveCount(0)

  // Edits work again.
  await expenseRow(page, "Agua").getByTestId("toggle-paid").click()
  await expect(expenseRow(page, "Agua").getByTestId("toggle-paid")).toHaveAttribute("aria-pressed", "true")
  const [paid] = await localSql<{ paid_at: string | null }>(page, "select paid_at from public.expenses where id = $1", [aguaId])
  expect(paid!.paid_at).not.toBeNull()

  // History: closed by David, reopened by Pau.
  await page.getByTestId("history-card").click()
  const reopened = page.locator('[data-testid="history-entry"][data-kind="Mes reabierto"]')
  const closedEntry = page.locator('[data-testid="history-entry"][data-kind="Mes cerrado"]')
  await expect(reopened.getByTestId("entry-meta")).toHaveText("Mes reabierto · Pau · 6:00 p. m.")
  await expect(closedEntry.getByTestId("entry-meta")).toHaveText("Mes cerrado · David · 5:30 p. m.")
  await expect(reopened.getByTestId("undo-button")).toHaveCount(0)
  await shot(page, "10-history-closed-reopened", false)
  const monthChanges = await localSql<{ by: string; f: Array<{ field: string; after: unknown }> }>(
    page, "select changed_by_name as by, fields as f from public.change_history where row_id = $1 and action = 'updated' order by id", [monthId]
  )
  expect(monthChanges.map((c) => [c.by, c.f.some((x) => x.field === "closed_at" && x.after !== null)])).toEqual([["David", true], ["Pau", false]])
  expect(errors).toEqual([])
})

test("LocalBackend inspector is there in local mode (the Supabase case is in src/backend/inspector.test.ts)", async ({ page }) => {
  await createDecember(page)
  expect(await page.evaluate(() => typeof (window as unknown as Record<string, unknown>).__presupuestoLocal)).toBe("object")
})
