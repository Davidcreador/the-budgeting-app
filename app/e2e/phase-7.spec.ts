// Phase 7 e2e: "Súper", the supermarket list. The usual list, a trip that starts from it, ticking
// in the store, adding for this time only or always, and finishing with the amount noted on a
// Comida expense. Production build, LocalBackend; screen AND database checked.
// Screenshots: docs/evidence/phase-7/.
import type { Page } from "@playwright/test"
import { collectErrors, colones, createDecember, expect, localCall, localSql, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-7")

const line = (page: Page, name: string) =>
  page.getByTestId("grocery-line").filter({ has: page.getByRole("button", { name: `En el carrito: ${name}`, exact: true }) })
const tick = (page: Page, name: string) => page.getByRole("button", { name: `En el carrito: ${name}`, exact: true }).click()
const summary = async (page: Page) =>
  (await localSql<{ n: number; c: number; total: number; cart: number; left: number }>(
    page,
    `select item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart, left_to_buy::int "left"
     from public.grocery_trip_summary where finished_at is null`
  ))[0]!

const USUAL = [
  ["Arroz", "2 kg", 3200], ["Frijoles", "1 kg", 1900], ["Huevos", "cartón de 30", 4500],
  ["Leche", "6 cajas", 5400], ["Papel higiénico", "12 rollos", 6900]
] as const

test("the usual list: first product from the empty state, the list with its total, change and remove a product", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await page.getByTestId("tab-super").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Súper")
  await expect(page.getByTestId("grocery-empty")).toContainText("La lista está vacía")
  await shot(page, "01-super-empty", false)

  // The first product, through the form.
  await page.getByRole("link", { name: "Agregar a la lista de siempre" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Agregar producto")
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(page.getByText("Escriba el producto.")).toBeVisible()
  await page.getByRole("textbox", { name: "Producto" }).fill("Arroz")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("2 kg")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("3200")
  await expect(page.getByRole("textbox", { name: "Precio por unidad (₡)" })).toHaveValue("3.200")
  await shot(page, "02-add-to-usual-list", false)
  await page.getByRole("button", { name: "Agregar" }).click()

  // It lands on the usual list, with the product; and the trip that was open and empty takes the list.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lista de siempre")
  await expect(page.getByTestId("grocery-list-item")).toHaveCount(1)
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Súper")
  await expect(line(page, "Arroz")).toContainText("2 kg")
  await expect(page.getByTestId("grocery-total")).toHaveText(colones(3200))

  // The rest of the list, then the list screen.
  for (const [name, quantity, priceCrc] of USUAL.slice(1)) await localCall(page, "addGroceryItem", { name, quantity, unitPriceCrc: priceCrc })
  await page.getByRole("link", { name: "Lista de siempre" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lista de siempre")
  await expect(page.getByTestId("grocery-list-item")).toHaveCount(5)
  const total = (await localSql<{ n: number; total: number }>(page, "select item_count::int n, total_estimated::int total from public.grocery_list_summary"))[0]!
  expect(total).toEqual({ n: 5, total: 21900 })
  await expect(page.getByTestId("grocery-list-count")).toHaveText("5 productos · estimado")
  await expect(page.getByTestId("grocery-list-total")).toHaveText(colones(total.total))
  await shot(page, "03-usual-list", false)

  // Change one, remove another (with the in-page confirmation).
  await page.getByTestId("grocery-list-item").filter({ hasText: "Leche" }).click()
  await expect(page.getByRole("textbox", { name: "Producto" })).toHaveValue("Leche")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("6000")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByTestId("grocery-list-total")).toHaveText(colones(22500))
  await page.getByTestId("grocery-list-item").filter({ hasText: "Papel higiénico" }).click()
  await page.getByRole("button", { name: "Quitar de la lista" }).click()
  await expect(page.getByTestId("grocery-remove-confirm")).toContainText("¿Quitar \"Papel higiénico\" de la lista de siempre?")
  await page.getByRole("button", { name: "Sí, quitar" }).click()
  await expect(page.getByTestId("grocery-list-item")).toHaveCount(4)
  expect((await localSql(page, "select name from public.grocery_items where not active")).map((r) => r.name)).toEqual(["Papel higiénico"])
  expect(errors).toEqual([])
})

test("a trip: tick in the store, add for this time or always, finish noted on Comida, and the next trip starts over", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  for (const [name, quantity, priceCrc] of USUAL) await localCall(page, "addGroceryItem", { name, quantity, unitPriceCrc: priceCrc })
  await page.getByTestId("tab-super").click()
  await expect(page.getByTestId("grocery-line")).toHaveCount(5)
  await expect(page.getByTestId("grocery-progress")).toHaveText("0 de 5")

  // Tick two: they move to "En el carrito" with who did it, and the figures follow the view.
  await tick(page, "Arroz")
  await tick(page, "Huevos")
  const cart = page.getByTestId("grocery-in-cart-list")
  await expect(cart.getByTestId("grocery-line")).toHaveCount(2)
  await expect(cart.getByTestId("grocery-line").first()).toContainText("2 kg · David")
  let s = await summary(page)
  expect(s).toEqual({ n: 5, c: 2, total: 21900, cart: 7700, left: 14200 })
  await expect(page.getByTestId("grocery-progress")).toHaveText("2 de 5")
  await expect(page.getByTestId("grocery-total")).toHaveText(colones(s.total))
  await expect(page.getByTestId("grocery-in-cart")).toHaveText(colones(s.cart))
  await expect(page.getByTestId("grocery-left")).toHaveText(colones(s.left))

  // Something only for this trip, and something to keep.
  await page.getByRole("link", { name: "Agregar algo a esta compra" }).click()
  await page.getByRole("textbox", { name: "Producto" }).fill("Queque de cumpleaños")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("9000")
  await expect(page.getByTestId("grocery-always-hint")).toHaveText("Entra en esta compra y no vuelve a aparecer en la próxima.")
  await shot(page, "04-add-only-this-time", false)
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(line(page, "Queque de cumpleaños").getByTestId("grocery-once")).toHaveText("Solo esta vez")
  await page.getByRole("link", { name: "Agregar algo a esta compra" }).click()
  await page.getByRole("textbox", { name: "Producto" }).fill("Aguacates")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("4")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("600")
  await expect(page.getByTestId("grocery-line-total")).toContainText("₡2.400 (4 × ₡600)")
  await page.getByRole("button", { name: "Siempre" }).click()
  await expect(page.getByTestId("grocery-always-hint")).toHaveText("Entra en esta compra y queda en la lista de siempre para las próximas.")
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(line(page, "Aguacates").getByTestId("grocery-once")).toHaveCount(0)
  await tick(page, "Queque de cumpleaños")
  await tick(page, "Leche")
  await expect(page.getByTestId("grocery-progress")).toHaveText("4 de 7")
  await shot(page, "05-trip-in-the-store")

  // A line taken off this trip only.
  await line(page, "Frijoles").getByRole("link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Producto")
  await page.getByRole("button", { name: "Quitar de esta compra" }).click()
  await page.getByRole("button", { name: "Sí, quitar" }).click()
  await expect(page.getByTestId("grocery-progress")).toHaveText("4 de 6")

  // Finish: what stayed out, what was paid, noted on Comida of the 30th.
  await page.getByTestId("grocery-finish").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Terminar compra")
  s = await summary(page)
  await expect(page.getByTestId("finish-progress")).toHaveText("4 de 6 en el carrito")
  await expect(page.getByTestId("finish-in-cart")).toHaveText(colones(s.cart))
  await expect(page.getByTestId("finish-missing")).toContainText("No se compró (2)")
  await expect(page.getByTestId("finish-missing")).toContainText("Aguacates")
  const targets = page.getByTestId("grocery-target")
  await expect(targets).toHaveText([/^No anotar/, /^Comida · 30 nov/, /^Comida · 15 dic/])
  await targets.nth(1).click()
  await page.getByRole("button", { name: "Terminar compra" }).click()
  await expect(page.getByText("Escriba cuánto pagó para anotarlo en ese gasto.")).toBeVisible()
  await page.getByRole("textbox", { name: "¿Cuánto pagó en caja? (opcional)" }).fill("24350")
  await expect(page.getByText(`${colones(24350 - s.cart)} más que el estimado.`)).toBeVisible()
  await shot(page, "06-finish-trip")
  await page.getByRole("button", { name: "Terminar compra" }).click()

  // A new trip from the usual list: Aguacates stayed, the cake and the removed line's state did not carry over.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Súper")
  await expect(page.getByTestId("grocery-progress")).toHaveText("0 de 6")
  await expect(page.getByTestId("grocery-line")).toHaveCount(6)
  await expect(line(page, "Queque de cumpleaños")).toHaveCount(0)
  await expect(line(page, "Aguacates")).toBeVisible()
  await expect(line(page, "Frijoles")).toBeVisible()
  const done = (await localSql<{ paid: number; name: string; actual: number; plan: number; is_paid: boolean }>(
    page,
    `select t.paid_crc::int paid, e.name, e.actual_amount_crc::int actual, e.amount_crc::int plan, e.paid_at is not null is_paid
     from public.grocery_trips t join public.expenses e on e.id = t.expense_id where t.finished_at is not null`
  ))[0]!
  expect(done).toEqual({ paid: 24350, name: "Comida", actual: 24350, plan: 130000, is_paid: true })

  // In the month: Comida of the 30th is paid, plan and real both shown; and it is in the history.
  await page.getByTestId("tab-month").click()
  const comida = page.getByTestId("split-30").getByTestId("expense-row").filter({ has: page.getByRole("link", { name: /^Comida,/ }) })
  await expect(comida.getByTestId("row-plan")).toHaveText(`plan ${colones(130000)}`)
  await expect(comida.getByTestId("row-amount")).toHaveText(colones(24350))
  await expect(page.getByTestId("split-30").getByTestId("split-totals-paid")).toHaveText(colones(24350))
  const history = await localSql<{ n: number }>(
    page, "select count(*)::int n from public.changes where month_id = $1 and table_name = 'expenses' and action = 'updated'", [monthId])
  expect(history[0]!.n).toBe(1)
  expect((await localSql<{ n: number }>(page, "select count(*)::int n from public.changes where table_name like 'grocery%'"))[0]!.n).toBe(0)
  expect(errors).toEqual([])
})

test("notes: a note on a product shows under it in the checklist, and the trip has its own notes board that starts empty next time", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await localCall(page, "addGroceryItem", { name: "Leche", quantity: "6 cajas", unitPriceCrc: 5400, note: "sin lactosa" })
  await localCall(page, "addGroceryItem", { name: "Arroz", quantity: "2 kg", unitPriceCrc: 3200, note: null })
  await page.getByTestId("tab-super").click()
  await expect(line(page, "Leche").getByTestId("grocery-note")).toHaveText("sin lactosa")
  await expect(line(page, "Arroz").getByTestId("grocery-note")).toHaveCount(0)

  // A product added in the store, with a note.
  await page.getByRole("link", { name: "Agregar algo a esta compra" }).click()
  await page.getByRole("textbox", { name: "Producto" }).fill("Café")
  await page.getByRole("textbox", { name: "Nota (opcional)" }).fill("molido, el de bolsa roja")
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(line(page, "Café").getByTestId("grocery-note")).toHaveText("molido, el de bolsa roja")

  // Change a note for this trip only: the usual list keeps its own.
  await line(page, "Leche").getByRole("link").click()
  await expect(page.getByRole("textbox", { name: "Nota (opcional)" })).toHaveValue("sin lactosa")
  await page.getByRole("textbox", { name: "Nota (opcional)" }).fill("la de caja azul")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(line(page, "Leche").getByTestId("grocery-note")).toHaveText("la de caja azul")
  expect((await localSql(page, "select note from public.grocery_items where name = 'Leche'"))[0]!.note).toBe("sin lactosa")

  // The trip's notes (phase 8: a board of notes): empty, then a note written and kept.
  const board = page.getByTestId("notes-board")
  await expect(board.getByTestId("notes-empty")).toBeVisible()
  await board.getByTestId("notes-empty").click()
  await page.getByRole("textbox", { name: "Texto de la nota" }).fill("Pasar por la farmacia. Hay oferta de café.")
  await page.getByTestId("note-save").click()
  await expect(board.getByTestId("note-body")).toHaveText("Pasar por la farmacia. Hay oferta de café.")
  const [trip] = await localSql<{ id: string }>(page, "select id from public.grocery_trips where finished_at is null")
  expect((await localSql(page, "select body from public.notes where grocery_trip_id = $1", [trip!.id])).map((r) => r.body))
    .toEqual(["Pasar por la farmacia. Hay oferta de café."])
  await page.getByTestId("grocery-line").filter({ hasText: "Leche" }).scrollIntoViewIfNeeded()
  await page.waitForTimeout(500) // the new note's entrance
  await shot(page, "07-notes", false)

  // It is still there after leaving the screen and coming back.
  await page.getByTestId("tab-month").click()
  await page.getByTestId("tab-super").click()
  await expect(board.getByTestId("note-body")).toHaveText("Pasar por la farmacia. Hay oferta de café.")

  // The usual list shows product notes too.
  await page.getByRole("link", { name: "Lista de siempre" }).click()
  await expect(page.getByTestId("grocery-list-item").filter({ hasText: "Leche" }).getByTestId("grocery-note")).toHaveText("sin lactosa")
  await page.getByRole("link", { name: "Volver" }).click()

  // Finish: the next trip starts with an empty board and the usual list's own notes; the finished trip keeps its note.
  await page.getByTestId("grocery-finish").click()
  await page.getByRole("button", { name: "Terminar compra" }).click()
  await expect(page.getByTestId("grocery-progress")).toHaveText("0 de 2")
  await expect(board.getByTestId("notes-empty")).toBeVisible()
  await expect(line(page, "Leche").getByTestId("grocery-note")).toHaveText("sin lactosa")
  expect((await localSql(page, "select n.body from public.notes n join public.grocery_trips t on t.id = n.grocery_trip_id where t.finished_at is not null"))[0]!.body)
    .toBe("Pasar por la farmacia. Hay oferta de café.")
  expect(errors).toEqual([])
})
