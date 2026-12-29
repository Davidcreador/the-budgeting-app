// Phase 7 e2e: "Súper", the supermarket. The usual list, a list that starts from it, ticking in the
// store, adding for this list only or always, notes on products, and finishing with the amount
// noted on a Comida expense. (Written for one trip at a time; since phase 11 a trip is a list.)
// Production build, LocalBackend; screen AND database checked. Screenshots: docs/evidence/phase-7/.
import { collectErrors, colones, createDecember, expect, localCall, localSql, shotIn, test } from "./fixtures.ts"
import { h1, line, listInDb, newList, product, seedUsual, tick } from "./lists.ts"

const shot = shotIn("phase-7")

const USUAL = [
  ["Arroz", "2 kg", 3200], ["Frijoles", "1 kg", 1900], ["Huevos", "cartón de 30", 4500],
  ["Leche", "6 cajas", 5400], ["Papel higiénico", "12 rollos", 6900]
] as const

test("the usual list: first product, the list with its total, change and remove a product", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await page.getByTestId("tab-super").click()
  await expect(h1(page)).toHaveText("Súper")
  await page.getByTestId("usual-link").click()
  await expect(h1(page)).toHaveText("La lista de siempre")
  await expect(page.getByTestId("usual-empty")).toBeVisible()
  await shot(page, "01-usual-list-empty", false)

  // The first product, through the form.
  await page.getByRole("link", { name: "Agregar producto" }).click()
  await expect(h1(page)).toHaveText("Agregar producto")
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(page.getByText("Escriba el producto.")).toBeVisible()
  await product(page).fill("Arroz")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("2 kg")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("3200")
  await expect(page.getByRole("textbox", { name: "Precio por unidad (₡)" })).toHaveValue("3.200")
  await shot(page, "02-add-to-usual-list", false)
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(h1(page)).toHaveText("La lista de siempre")
  await expect(page.getByTestId("usual-product")).toHaveCount(1)
  // Writing the usual list makes no shopping list.
  expect(await localSql(page, "select 1 from public.grocery_trips")).toEqual([])

  await seedUsual(page, USUAL.slice(1))
  await expect(page.getByTestId("usual-product")).toHaveCount(5)
  const total = (await localSql<{ n: number; total: number }>(page, "select usual_count::int n, usual_total::int total from public.grocery_lists_summary"))[0]!
  expect(total).toEqual({ n: 5, total: 21900 })
  await expect(page.getByTestId("usual-count")).toHaveText("5 productos · estimado")
  await expect(page.getByTestId("usual-total")).toHaveText(colones(total.total))
  await shot(page, "03-usual-list", false)

  // Change one, remove another (with the in-page confirmation).
  await page.getByTestId("usual-product").filter({ hasText: "Leche" }).click()
  await expect(product(page)).toHaveValue("Leche")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("6000")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByTestId("usual-total")).toHaveText(colones(22500))
  await page.getByTestId("usual-product").filter({ hasText: "Papel higiénico" }).click()
  await page.getByRole("button", { name: "Quitar de la lista de siempre" }).click()
  await expect(page.getByTestId("product-remove-confirm")).toContainText("¿Quitar \"Papel higiénico\" de la lista de siempre?")
  await page.getByRole("button", { name: "Sí, quitar" }).click()
  await expect(page.getByTestId("usual-product")).toHaveCount(4)
  expect((await localSql(page, "select name from public.grocery_items where not active")).map((r) => r.name)).toEqual(["Papel higiénico"])
  expect(errors).toEqual([])
})

test("a list from the usual one: tick in the store, add for this list or always, finish noted on Comida; nothing opens by itself after", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await seedUsual(page, USUAL)
  const id = await newList(page, { from: "usual", pay: "Pago 30" })
  await expect(page.getByTestId("shop-line")).toHaveCount(5)
  await expect(page.getByTestId("list-progress")).toHaveText("0 de 5 en el carrito")

  // Tick two: they move to "En el carrito" with who did it, and the figures follow the view.
  await tick(page, "Arroz")
  await tick(page, "Huevos")
  const cart = page.getByTestId("in-cart")
  await expect(cart.getByTestId("shop-line")).toHaveCount(2)
  await expect(cart.getByTestId("line-detail").first()).toHaveText("2 kg · David")
  await expect(line(page, "Arroz").getByTestId("line-toggle")).toHaveAttribute("aria-pressed", "true")
  let s = await listInDb(page, id)
  expect(s).toMatchObject({ n: 5, c: 2, total: 21900, cart: 7700, left: 14200 })
  await expect(page.getByTestId("list-progress")).toHaveText("2 de 5 en el carrito")
  await expect(page.getByTestId("list-total")).toHaveText(colones(s.total))
  await expect(page.getByTestId("list-in-cart")).toHaveText(colones(s.cart))
  await expect(page.getByTestId("list-left")).toHaveText(colones(s.left))

  // Something only for this list, and something to keep.
  await product(page).fill("Queque de cumpleaños")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("9000")
  await shot(page, "04-add-on-the-list", false)
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(line(page, "Queque de cumpleaños")).toBeVisible()
  await product(page).fill("Aguacates")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("4")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("600")
  await page.getByRole("checkbox", { name: "Guardar también en la lista de siempre" }).check()
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(line(page, "Aguacates").getByTestId("line-price")).toHaveText("₡2.400")
  expect((await localSql(page, "select name from public.grocery_items order by sort_order")).map((r) => r.name))
    .toEqual([...USUAL.map(([name]) => name), "Aguacates"])
  await tick(page, "Queque de cumpleaños")
  await tick(page, "Leche")
  await expect(page.getByTestId("list-progress")).toHaveText("4 de 7 en el carrito")
  await shot(page, "05-in-the-store")

  // A line taken off this list only.
  await line(page, "Frijoles").getByTestId("line-edit").click()
  await expect(h1(page)).toHaveText("Producto")
  await page.getByRole("button", { name: "Quitar de esta lista" }).click()
  await page.getByRole("button", { name: "Sí, quitar" }).click()
  await expect(page.getByTestId("list-progress")).toHaveText("4 de 6 en el carrito")
  expect(await localSql(page, "select 1 from public.grocery_items where name = 'Frijoles' and active")).toHaveLength(1)

  // Finish: what stays out, what was paid; Comida of the 30th is suggested because the list is of that split.
  await page.getByTestId("finish-list").click()
  await expect(h1(page)).toHaveText("Terminar compra")
  s = await listInDb(page, id)
  await expect(page.getByTestId("finish-progress")).toHaveText("4 de 6 en el carrito")
  await expect(page.getByTestId("finish-missing")).toHaveText("Quedan 2 sin comprar: Papel higiénico, Aguacates.")
  await expect(page.getByTestId("finish-targets")).toHaveCount(0)
  await expect(page.getByTestId("finish-submit")).toHaveText("Terminar compra")
  await page.getByRole("textbox", { name: "¿Cuánto pagó en caja? (opcional)" }).fill("24350")
  await expect(page.getByText(`${colones(24350 - s.cart)} más que el estimado.`)).toBeVisible()
  await expect(page.getByTestId("finish-target").filter({ hasText: "Comida · Pago 30" })).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("finish-submit")).toHaveText("Terminar y anotar en Comida")
  await shot(page, "06-finish")
  await page.getByTestId("finish-submit").click()

  // The same list, now finished; no other list was opened.
  await expect(page.getByTestId("finished-count")).toHaveText("4 de 6")
  await expect(page.getByTestId("finished-paid")).toHaveText(colones(24350))
  expect((await localSql<{ n: number }>(page, "select count(*)::int n from public.grocery_trips"))[0]!.n).toBe(1)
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

test("notes: a note on a product shows under it, and each list has its own notes board", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await seedUsual(page, [["Leche", "6 cajas", 5400, "sin lactosa"], ["Arroz", "2 kg", 3200]])
  const id = await newList(page, { from: "usual" })
  await expect(line(page, "Leche").getByTestId("line-note")).toHaveText("sin lactosa")
  await expect(line(page, "Arroz").getByTestId("line-note")).toHaveCount(0)

  // Change a note for this list only: the usual list keeps its own.
  await line(page, "Leche").getByTestId("line-edit").click()
  await expect(page.getByRole("textbox", { name: "Nota (opcional)" })).toHaveValue("sin lactosa")
  await page.getByRole("textbox", { name: "Nota (opcional)" }).fill("la de caja azul")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(line(page, "Leche").getByTestId("line-note")).toHaveText("la de caja azul")
  expect((await localSql(page, "select note from public.grocery_items where name = 'Leche'"))[0]!.note).toBe("sin lactosa")

  // The list's notes: empty, then a note written and kept.
  const board = page.getByTestId("notes-board")
  await board.getByTestId("notes-empty").click()
  await page.getByRole("textbox", { name: "Texto de la nota" }).fill("Pasar por la farmacia. Hay oferta de café.")
  await page.getByTestId("note-save").click()
  await expect(board.getByTestId("note-body")).toHaveText("Pasar por la farmacia. Hay oferta de café.")
  expect((await localSql(page, "select body from public.notes where grocery_trip_id = $1", [id])).map((r) => r.body))
    .toEqual(["Pasar por la farmacia. Hay oferta de café."])
  await shot(page, "07-notes", false)

  // The usual list shows product notes too.
  await page.getByTestId("tab-super").click()
  await page.getByTestId("usual-link").click()
  await expect(page.getByTestId("usual-product").filter({ hasText: "Leche" }).getByTestId("line-note")).toHaveText("sin lactosa")

  // The next list starts with an empty board and the usual list's own notes; the finished one keeps its note.
  await localCall(page, "finishShoppingList", id, { paidCrc: null, expenseId: null, newExpense: null })
  await newList(page, { from: "usual" })
  await expect(board.getByTestId("notes-empty")).toBeVisible()
  await expect(line(page, "Leche").getByTestId("line-note")).toHaveText("sin lactosa")
  await page.getByTestId("tab-super").click()
  await page.getByTestId("last-finished").click()
  await expect(board.getByTestId("note-body")).toHaveText("Pasar por la farmacia. Hay oferta de café.")
  expect(errors).toEqual([])
})
