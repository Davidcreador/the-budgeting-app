// Phase 13 e2e: the supermarket of each product. Chosen on the usual list (a drop-down on the
// product), it colours the line, every new list brings it, one list can change it for itself, and
// the estimate is split per supermarket: on the usual list, on an open list and on a finished one.
// Production build, LocalBackend; screen AND database checked. Screenshots: docs/evidence/phase-13/.
import type { Page } from "@playwright/test"
import { collectErrors, expect, localCall, localSql, shotIn, signInAs, test } from "./fixtures.ts"
import { h1, newList, seedUsual } from "./lists.ts"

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
