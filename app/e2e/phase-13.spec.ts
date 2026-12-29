// Phase 13 e2e: the supermarket of each product. Chosen on the usual list (a drop-down on the
// product), it colours the line, every new list brings it, one list can change it for itself, and
// the estimate is split per supermarket: on the usual list, on an open list and on a finished one.
// Production build, LocalBackend; screen AND database checked. Screenshots: docs/evidence/phase-13/.
import type { Page } from "@playwright/test"
import { collectErrors, createDecember, expect, localCall, localSql, shotIn, signInAs, test } from "./fixtures.ts"
import { h1, newList, product, seedUsual } from "./lists.ts"

const shot = shotIn("phase-13")

const store = (page: Page) => page.getByRole("combobox", { name: "Supermercado" })
const usual = (page: Page, name: string) => page.getByTestId("usual-product").filter({ hasText: name })
const line = (page: Page, name: string) => page.getByTestId("shop-line").filter({ hasText: name })
const total = (page: Page, name: string) => page.locator(`[data-testid="store-total"][data-store="${name}"]`)
const amount = (page: Page, name: string) => total(page, name).getByTestId("store-total-amount")
const save = async (page: Page) => {
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(h1(page)).not.toHaveText("Producto")
}
/** Sets the supermarket of a usual product through its form. */
const choose = async (page: Page, name: string, label: string) => {
  await page.goto("./?local=1#/super/lista")
  await usual(page, name).click()
  await expect(page.getByRole("textbox", { name: "Producto", exact: true })).toHaveValue(name)
  await store(page).selectOption({ label })
  await save(page)
  await expect(page.getByTestId("usual-list")).toBeVisible()
}
const usualInDb = (page: Page) =>
  localSql<{ name: string; store: string | null }>(page, "select name, store_name as store from public.grocery_list_items where active order by sort_order")
const linesInDb = (page: Page, id: string) =>
  localSql<{ name: string; store: string | null }>(page, "select name, store_name as store from public.grocery_trip_list where trip_id = $1 order by sort_order", [id])

test("a product's supermarket: chosen once on the usual list, it colours the line, comes with every new list, and splits the estimate", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  await seedUsual(page, [["Papel higiénico", "2", 6000], ["Pollo", "1", 9000], ["Arroz", "3", 1500], ["Café", "1", 3000], ["Sal", null, 400]])

  // Nothing about supermarkets until one is chosen.
  await page.goto("./?local=1#/super/lista")
  await expect(page.getByTestId("usual-product")).toHaveCount(5)
  await expect(page.getByTestId("store-totals")).toHaveCount(0)
  await expect(page.getByTestId("grocery-store")).toHaveCount(0)

  // The drop-down on the product: none, then the three supermarkets.
  await usual(page, "Papel higiénico").click()
  await expect(store(page).locator("option")).toHaveText(["Sin supermercado", "PriceSmart", "Maxi Palí", "Más x Menos"])
  await expect(store(page)).toHaveValue("")
  await store(page).selectOption({ label: "PriceSmart" })
  await shot(page, "01-product-supermarket")
  await save(page)
  await choose(page, "Pollo", "PriceSmart")
  await choose(page, "Arroz", "Maxi Palí")
  await choose(page, "Café", "Más x Menos")

  // The usual list: each line in its supermarket's colour, with its name; the estimate per supermarket.
  await expect(usual(page, "Papel higiénico").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(usual(page, "Papel higiénico")).toHaveClass(/store--blue/)
  await expect(usual(page, "Arroz")).toHaveClass(/store--amber/)
  await expect(usual(page, "Café")).toHaveClass(/store--rose/)
  await expect(usual(page, "Sal")).not.toHaveClass(/store-row/)
  await expect(page.getByTestId("store-total")).toHaveCount(4)
  await expect(total(page, "PriceSmart")).toContainText("2 productos")
  await expect(amount(page, "PriceSmart")).toHaveText("₡21.000")
  await expect(amount(page, "Maxi Palí")).toHaveText("₡4.500")
  await expect(amount(page, "Más x Menos")).toHaveText("₡3.000")
  await expect(amount(page, "Sin supermercado")).toHaveText("₡400")
  await expect(page.getByTestId("usual-total")).toHaveText("₡28.900")
  expect(await usualInDb(page)).toEqual([
    { name: "Papel higiénico", store: "PriceSmart" }, { name: "Pollo", store: "PriceSmart" }, { name: "Arroz", store: "Maxi Palí" },
    { name: "Café", store: "Más x Menos" }, { name: "Sal", store: null }
  ])
  await shot(page, "02-usual-list")

  // A new list from the usual one brings every supermarket, and says what is left in each.
  const list = await newList(page, { from: "usual", name: "Compra de enero" })
  await expect(line(page, "Pollo").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(line(page, "Pollo")).toHaveClass(/store--blue/)
  await expect(line(page, "Arroz")).toHaveClass(/store--amber/)
  await expect(line(page, "Café")).toHaveClass(/store--rose/)
  await expect(total(page, "PriceSmart")).toContainText("0 de 2 en el carrito · falta ₡21.000")
  await line(page, "Papel higiénico").getByTestId("line-toggle").click()
  await expect(total(page, "PriceSmart")).toContainText("1 de 2 en el carrito · falta ₡9.000")
  await expect(amount(page, "PriceSmart")).toHaveText("₡21.000")
  await shot(page, "03-open-list")

  // This time the coffee is bought at PriceSmart: for this list only.
  await line(page, "Café").getByTestId("line-edit").click()
  await expect(store(page).locator("option:checked")).toHaveText("Más x Menos")
  await store(page).selectOption({ label: "PriceSmart" })
  await save(page)
  await expect(line(page, "Café").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(total(page, "Más x Menos")).toHaveCount(0)
  await expect(amount(page, "PriceSmart")).toHaveText("₡24.000")
  expect((await usualInDb(page)).find((p) => p.name === "Café")?.store).toBe("Más x Menos")

  // From now on the salt is bought at Maxi Palí: the open list takes it, the coffee stays as it was moved.
  await choose(page, "Sal", "Maxi Palí")
  await expect(total(page, "Sin supermercado")).toHaveCount(0)
  await page.goto(`./?local=1#/super/${list}`)
  await expect(line(page, "Sal").getByTestId("grocery-store")).toHaveText("Maxi Palí")
  await expect(line(page, "Café").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(amount(page, "Maxi Palí")).toHaveText("₡4.900")
  expect(
    await localSql(page, `select store_name as store, item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart
                          from public.grocery_trip_by_store where trip_id = $1 order by sort_order`, [list])
  ).toEqual([
    { store: "PriceSmart", n: 3, c: 1, total: 24000, cart: 12000 },
    { store: "Maxi Palí", n: 2, c: 0, total: 4900, cart: 0 }
  ])

  // Finished: what was bought in each supermarket.
  await line(page, "Arroz").getByTestId("line-toggle").click()
  await localCall(page, "finishShoppingList", list, { paidCrc: null, expenseId: null, newExpense: null })
  await page.goto(`./?local=1#/super/${list}`)
  await expect(page.getByTestId("finished-summary")).toBeVisible()
  await expect(total(page, "PriceSmart")).toContainText("1 de 3 comprados")
  await expect(amount(page, "PriceSmart")).toHaveText("₡12.000")
  await expect(amount(page, "Maxi Palí")).toHaveText("₡4.500")
  await expect(page.getByTestId("past-line").filter({ hasText: "Papel higiénico" })).toHaveClass(/store--blue/)
  await shot(page, "04-finished-list")

  // The next list: as the usual list says now, not as the last one was changed.
  const next = await newList(page, { from: "usual", name: "Compra de febrero" })
  expect(await linesInDb(page, next)).toEqual([
    { name: "Papel higiénico", store: "PriceSmart" }, { name: "Pollo", store: "PriceSmart" }, { name: "Arroz", store: "Maxi Palí" },
    { name: "Café", store: "Más x Menos" }, { name: "Sal", store: "Maxi Palí" }
  ])
  await expect(amount(page, "Más x Menos")).toHaveText("₡3.000")

  // A new usual product with its supermarket from the start.
  await page.goto("./?local=1#/super/lista/nuevo")
  await page.getByRole("textbox", { name: "Producto", exact: true }).fill("Detergente")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("6900")
  await store(page).selectOption({ label: "PriceSmart" })
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(usual(page, "Detergente").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(amount(page, "PriceSmart")).toHaveText("₡27.900")
  expect(errors).toEqual([])
})

test("finishing with two supermarkets in the cart: one amount per receipt, the total is their sum, and it is kept per supermarket", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const stores = await localCall(page, "listGroceryStores") as ReadonlyArray<{ id: string; name: string }>
  const id = (name: string) => stores.find((s) => s.name === name)!.id
  for (const [name, quantity, unitPriceCrc, storeId] of [
    ["Papel higiénico", "2", 6000, id("PriceSmart")], ["Pollo", "1", 9000, id("PriceSmart")], ["Arroz", "3", 1500, id("Maxi Palí")], ["Sal", null, 400, null]
  ] as const) await localCall(page, "addUsualProduct", { name, quantity, unitPriceCrc, note: null, storeId })
  const [pay] = await localSql<{ id: string }>(page, "select id from public.pay_periods where slot = 15")
  const start = async (name: string, payPeriodId: string | null, inCart: ReadonlyArray<string>) => {
    const list = await localCall(page, "createShoppingList", { name, payPeriodId, from: "usual", copyOf: null }) as string
    for (const l of await localSql<{ id: string }>(page, "select id from public.grocery_trip_items where trip_id = $1 and name = any ($2)", [list, inCart])) {
      await localCall(page, "setLineChecked", l.id, true)
    }
    return list
  }
  const paid = page.getByRole("textbox", { name: "¿Cuánto pagó en caja? (opcional)" })
  const receipt = (name: string) => page.getByRole("textbox", { name: `${name} (₡)` })

  // Three receipts: PriceSmart, Maxi Palí and what has no supermarket.
  const list = await start("Quincena", pay!.id, ["Papel higiénico", "Arroz", "Sal"])
  await page.goto(`./?local=1#/super/${list}/terminar`)
  await expect(page.getByTestId("store-paid").getByRole("textbox")).toHaveCount(3)
  await expect(page.getByTestId("store-paid")).toContainText("Estimado: ₡12.000")
  await receipt("PriceSmart").fill("12500")
  await expect(paid).toHaveValue("12.500")
  await expect(paid).toBeDisabled()
  await receipt("Maxi Palí").fill("4300")
  await expect(paid).toHaveValue("16.800")
  await expect(page.getByText("Suma de los supermercados. ₡100 menos que el estimado.")).toBeVisible()
  // Emptied, the total can be typed again; written again, it is the sum again.
  await receipt("PriceSmart").fill("")
  await receipt("Maxi Palí").fill("")
  await expect(paid).toBeEnabled()
  await expect(paid).toHaveValue("")
  await receipt("PriceSmart").fill("12500")
  await receipt("Maxi Palí").fill("4300")
  await expect(page.getByTestId("finish-submit")).toHaveText("Terminar y anotar en Comida")
  await shot(page, "05-finish-per-supermarket")
  await page.getByTestId("finish-submit").click()

  // The finished list says what was paid in each; the one left empty says so.
  await expect(page.getByTestId("finished-paid")).toHaveText("₡16.800")
  await expect(page.getByTestId("store-totals-kind")).toHaveText("Pagado")
  await expect(amount(page, "PriceSmart")).toHaveText("₡12.500")
  await expect(total(page, "PriceSmart")).toContainText("1 de 2 comprados · estimado ₡12.000")
  await expect(amount(page, "Maxi Palí")).toHaveText("₡4.300")
  await expect(amount(page, "Sin supermercado")).toHaveText("Sin anotar")
  await shot(page, "06-finished-paid-per-supermarket")
  expect(await localSql(page, `select s.name store, p.paid_crc::int paid from public.grocery_trip_store_payments p
                               left join public.grocery_stores s on s.id = p.store_id where p.trip_id = $1 order by s.sort_order`, [list]))
    .toEqual([{ store: "PriceSmart", paid: 12500 }, { store: "Maxi Palí", paid: 4300 }])
  expect(await localSql(page, "select actual_amount_crc::int paid from public.expenses where name = 'Comida' and pay_period_id = $1", [pay!.id]))
    .toEqual([{ paid: 16800 }])

  // One supermarket in the cart: one amount, and it is that supermarket's.
  const second = await start("Solo PriceSmart", null, ["Papel higiénico"])
  await page.goto(`./?local=1#/super/${second}/terminar`)
  await expect(page.getByTestId("store-paid")).toHaveCount(0)
  await paid.fill("11800")
  await expect(page.getByText("₡200 menos que el estimado. Queda anotado en PriceSmart.")).toBeVisible()
  await page.getByTestId("finish-submit").click()
  await expect(amount(page, "PriceSmart")).toHaveText("₡11.800")

  // Per month and supermarket, for later.
  expect(await localSql(page, "select store_name store, list_count::int lists, paid_crc::int paid, estimated_crc::int estimated from public.grocery_store_spending order by sort_order"))
    .toEqual([
      { store: "PriceSmart", lists: 2, paid: 24300, estimated: 24000 },
      { store: "Maxi Palí", lists: 1, paid: 4300, estimated: 4500 }
    ])
  expect((await localCall(page, "listStoreSpending") as ReadonlyArray<{ storeName: string | null; paidCrc: number }>).map((s) => [s.storeName, s.paidCrc]))
    .toEqual([["PriceSmart", 24300], ["Maxi Palí", 4300]])
  expect(errors).toEqual([])
})

test("supermarkets are theirs to keep: add one, rename and recolour, hide and show again", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  const before = await localCall(page, "listGroceryStores") as ReadonlyArray<{ id: string; name: string }>
  const id = (name: string) => before.find((s) => s.name === name)!.id
  await localCall(page, "addUsualProduct", { name: "Papel higiénico", quantity: "2", unitPriceCrc: 6000, note: null, storeId: id("PriceSmart") })
  await localCall(page, "addUsualProduct", { name: "Arroz", quantity: "3", unitPriceCrc: 1500, note: null, storeId: id("Maxi Palí") })
  const stores = page.getByTestId("stores").getByTestId("store")
  const name = page.getByRole("textbox", { name: "Nombre" })
  const colour = (label: string) => page.getByTestId("store-color").filter({ hasText: label })

  // From the usual list: the three there are, and a way to add one.
  await page.goto("./?local=1#/super/lista")
  await page.getByTestId("manage-stores").click()
  await expect(h1(page)).toHaveText("Supermercados")
  await expect(stores).toHaveText([/PriceSmart.*Azul/, /Maxi Palí.*Ámbar/, /Más x Menos.*Rosa/])
  await page.getByTestId("new-store").click()
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(page.getByText("Escriba el nombre.")).toBeVisible()
  await name.fill("Walmart")
  await colour("Violeta").click()
  await expect(colour("Violeta")).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("store-preview")).toHaveClass(/store--violet/)
  await shot(page, "07-new-supermarket")
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(stores).toHaveCount(4)
  await expect(stores.last()).toHaveText(/Walmart.*Violeta/)

  // The same name again is refused, whatever its capitals.
  await page.getByTestId("new-store").click()
  await name.fill(" walmart ")
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(page.getByRole("alert")).toHaveText("Ya hay un supermercado con ese nombre.")
  await page.getByRole("link", { name: "Cancelar" }).click()

  // Renamed and recoloured: its products follow, on the usual list and on the product's drop-down.
  await stores.filter({ hasText: "PriceSmart" }).click()
  await expect(name).toHaveValue("PriceSmart")
  await name.fill("Pricemart")
  await colour("Verde").click()
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(stores.first()).toHaveText(/Pricemart.*Verde/)
  await shot(page, "08-supermarkets")
  await page.goto("./?local=1#/super/lista")
  await expect(usual(page, "Papel higiénico").getByTestId("grocery-store")).toHaveText("Pricemart")
  await expect(usual(page, "Papel higiénico")).toHaveClass(/store--green/)
  await expect(total(page, "Pricemart")).toBeVisible()

  // Hidden: asked first; not offered any more, except on the product that has it, which keeps it.
  await page.goto("./?local=1#/super/supermercados")
  await stores.filter({ hasText: "Maxi Palí" }).click()
  await page.getByRole("button", { name: "Ocultar supermercado" }).click()
  await page.getByRole("button", { name: "Sí, ocultar" }).click()
  await expect(stores).toHaveCount(3)
  await expect(page.getByTestId("hidden-stores").getByTestId("store")).toHaveText([/Maxi Palí.*oculto/])
  await page.goto("./?local=1#/super/lista")
  await expect(usual(page, "Arroz").getByTestId("grocery-store")).toHaveText("Maxi Palí")
  await usual(page, "Papel higiénico").click()
  await expect(store(page).locator("option")).toHaveText(["Sin supermercado", "Pricemart", "Más x Menos", "Walmart"])
  await page.goto("./?local=1#/super/lista")
  await usual(page, "Arroz").click()
  await expect(store(page).locator("option")).toHaveText(["Sin supermercado", "Pricemart", "Maxi Palí (oculto)", "Más x Menos", "Walmart"])
  await expect(store(page).locator("option:checked")).toHaveText("Maxi Palí (oculto)")

  // And shown again.
  await page.goto("./?local=1#/super/supermercados")
  await page.getByTestId("hidden-stores").getByTestId("store").click()
  await page.getByRole("button", { name: "Volver a mostrar" }).click()
  await expect(stores).toHaveCount(4)
  await expect(page.getByTestId("hidden-stores")).toHaveCount(0)
  expect(await localSql(page, "select name, color, active from public.grocery_stores order by sort_order")).toEqual([
    { name: "Pricemart", color: "green", active: true }, { name: "Maxi Palí", color: "amber", active: true },
    { name: "Más x Menos", color: "rose", active: true }, { name: "Walmart", color: "violet", active: true }
  ])
  expect(errors).toEqual([])
})

test("writing a product on a list: its supermarket is chosen right there, and a known product brings its own", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  const stores = await localCall(page, "listGroceryStores") as ReadonlyArray<{ id: string; name: string }>
  const id = (name: string) => stores.find((s) => s.name === name)!.id
  for (const [name, quantity, unitPriceCrc, storeId] of [
    ["Papel higiénico", "2", 6000, id("PriceSmart")], ["Arroz", "3", 1500, id("Maxi Palí")], ["Café", "1", 3000, id("Más x Menos")]
  ] as const) await localCall(page, "addUsualProduct", { name, quantity, unitPriceCrc, note: null, storeId })
  const list = await newList(page, { from: "empty", name: "Compra" })
  const add = page.getByRole("button", { name: "Agregar", exact: true })

  // The drop-down shows with quantity and price, once something is written; empty again after adding.
  await expect(store(page)).toHaveCount(0)
  await product(page).fill("Prueba")
  await expect(store(page).locator("option")).toHaveText(["Sin supermercado", "PriceSmart", "Maxi Palí", "Más x Menos"])
  await expect(store(page)).toHaveValue("")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("1")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("1000")
  await store(page).selectOption({ label: "PriceSmart" })
  await page.getByRole("checkbox", { name: "Guardar también en la lista de siempre" }).check()
  await shot(page, "09-add-with-supermarket")
  await add.click()
  await expect(line(page, "Prueba").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(line(page, "Prueba")).toHaveClass(/store--blue/)
  await expect(amount(page, "PriceSmart")).toHaveText("₡1.000")
  await product(page).fill("Hielo")
  await expect(store(page)).toHaveValue("")
  await add.click()
  await expect(line(page, "Hielo")).not.toHaveClass(/store-row/)

  // A known product: its supermarket is already there, and stays with another quantity.
  await product(page).fill("arroz")
  await expect(store(page).locator("option:checked")).toHaveText("Maxi Palí")
  await expect(page.getByText("El que ya tiene este producto.")).toBeVisible()
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("5")
  await add.click()
  await expect(line(page, "arroz").getByTestId("grocery-store")).toHaveText("Maxi Palí")

  // As a suggestion too; and "Sin supermercado" is an answer.
  await product(page).fill("pap")
  await page.getByTestId("suggestion").filter({ hasText: "Papel higiénico" }).click()
  await expect(line(page, "Papel higiénico").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await product(page).fill("Café")
  await expect(store(page).locator("option:checked")).toHaveText("Más x Menos")
  await store(page).selectOption({ label: "Sin supermercado" })
  await add.click()
  await expect(line(page, "Café")).toBeVisible()

  // Refused (already there): what was chosen comes back with the rest.
  await product(page).fill("Hielo")
  await store(page).selectOption({ label: "Maxi Palí" })
  await add.click()
  await expect(page.getByRole("alert")).toHaveText("«Hielo»: Ese producto ya está en la lista.")
  await expect(store(page).locator("option:checked")).toHaveText("Maxi Palí")

  expect(await linesInDb(page, list)).toEqual([
    { name: "Prueba", store: "PriceSmart" }, { name: "Hielo", store: null }, { name: "arroz", store: "Maxi Palí" },
    { name: "Papel higiénico", store: "PriceSmart" }, { name: "Café", store: null }
  ])
  expect(await usualInDb(page)).toEqual([
    { name: "Papel higiénico", store: "PriceSmart" }, { name: "Arroz", store: "Maxi Palí" }, { name: "Café", store: "Más x Menos" },
    { name: "Prueba", store: "PriceSmart" }
  ])
  expect(errors).toEqual([])
})
