// Phase 11 e2e: "Súper" knows the supermarket each product is bought at. It is chosen on the
// usual list, every new trip brings it, the lines take its colour and the estimate is split
// per supermarket. Production build, LocalBackend; screen AND database checked.
// Screenshots: docs/evidence/phase-11/.
import type { Page } from "@playwright/test"
import { collectErrors, createDecember, expect, localSql, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-11")

const addToList = async (page: Page, name: string, quantity: string, price: string, store: string | null) => {
  await page.getByRole("link", { name: /Agregar (producto|a la lista de siempre)/ }).click()
  await page.getByRole("textbox", { name: "Producto" }).fill(name)
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill(quantity)
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill(price)
  if (store !== null) await page.getByRole("combobox", { name: "Supermercado" }).selectOption({ label: store })
  await page.getByRole("button", { name: "Agregar" }).click()
  await expect(page.getByTestId("grocery-list-item").filter({ hasText: name })).toBeVisible()
}

const storeTotal = (page: Page, store: string) => page.locator(`[data-testid="store-total"][data-store="${store}"]`)

test("supermarkets: chosen on the usual list, brought by each trip, coloured lines and an estimate per supermarket", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await page.getByTestId("tab-super").click()

  // The usual list: each product with its supermarket, from a drop-down.
  await page.getByRole("link", { name: "Agregar a la lista de siempre" }).click()
  await expect(page.getByRole("combobox", { name: "Supermercado" }).locator("option")).toHaveText([
    "Sin supermercado", "PriceSmart", "Maxi Palí", "Más x Menos"
  ])
  await page.getByRole("textbox", { name: "Producto" }).fill("Papel higiénico")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("2")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("6000")
  await page.getByRole("combobox", { name: "Supermercado" }).selectOption({ label: "PriceSmart" })
  await shot(page, "01-form-supermarket", false)
  await page.getByRole("button", { name: "Agregar" }).click()
  await addToList(page, "Pollo", "1", "9000", "PriceSmart")
  await addToList(page, "Arroz", "3", "1500", "Maxi Palí")
  await addToList(page, "Café", "1", "3000", "Más x Menos")
  await addToList(page, "Sal", "1", "400", null)

  // The list: a tag and a colour per line, nothing on the line without a supermarket.
  const listed = (name: string) => page.getByTestId("grocery-list-item").filter({ hasText: name })
  await expect(listed("Papel higiénico").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(listed("Papel higiénico")).toHaveClass(/store--blue/)
  await expect(listed("Arroz")).toHaveClass(/store--amber/)
  await expect(listed("Café")).toHaveClass(/store--rose/)
  await expect(listed("Sal").getByTestId("grocery-store")).toHaveCount(0)
  await expect(listed("Sal")).not.toHaveClass(/store-row/)
  // The estimate per supermarket adds up to the list's total.
  await expect(page.getByTestId("grocery-list-total")).toHaveText("₡28.900")
  await expect(page.getByTestId("store-total")).toHaveCount(4)
  await expect(storeTotal(page, "PriceSmart")).toContainText("2 productos")
  await expect(storeTotal(page, "PriceSmart").getByTestId("store-total-amount")).toHaveText("₡21.000")
  await expect(storeTotal(page, "Maxi Palí").getByTestId("store-total-amount")).toHaveText("₡4.500")
  await expect(storeTotal(page, "Más x Menos").getByTestId("store-total-amount")).toHaveText("₡3.000")
  await expect(storeTotal(page, "Sin supermercado").getByTestId("store-total-amount")).toHaveText("₡400")
  await shot(page, "02-list-by-supermarket")
  expect(
    await localSql(page, "select name, store_name as store from public.grocery_list_items where active order by sort_order")
  ).toEqual([
    { name: "Papel higiénico", store: "PriceSmart" },
    { name: "Pollo", store: "PriceSmart" },
    { name: "Arroz", store: "Maxi Palí" },
    { name: "Café", store: "Más x Menos" },
    { name: "Sal", store: null }
  ])

  // The trip brings the supermarkets; ticking moves that supermarket's figures.
  await page.getByTestId("tab-super").click()
  const line = (name: string) => page.getByTestId("grocery-line").filter({ hasText: name })
  await expect(line("Pollo").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(line("Pollo")).toHaveClass(/store--blue/)
  await expect(line("Arroz")).toHaveClass(/store--amber/)
  await expect(storeTotal(page, "PriceSmart")).toContainText("0 de 2 en el carrito · falta ₡21.000")
  await line("Papel higiénico").getByTestId("grocery-toggle").click()
  await expect(storeTotal(page, "PriceSmart")).toContainText("1 de 2 en el carrito · falta ₡9.000")
  await expect(storeTotal(page, "PriceSmart").getByTestId("store-total-amount")).toHaveText("₡21.000")
  await expect(page.getByTestId("grocery-in-cart")).toHaveText("₡12.000")
  await shot(page, "03-trip-by-supermarket")

  // One line goes to another supermarket for this trip only.
  await line("Café").getByRole("link").click()
  await expect(page.getByRole("combobox", { name: "Supermercado" })).toHaveValue(/.+/)
  await page.getByRole("combobox", { name: "Supermercado" }).selectOption({ label: "PriceSmart" })
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(line("Café").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(storeTotal(page, "Más x Menos")).toHaveCount(0)
  await expect(storeTotal(page, "PriceSmart").getByTestId("store-total-amount")).toHaveText("₡24.000")

  // Changing the usual list: the trip in progress follows (Sal), except the line changed for this trip (Café).
  await page.getByRole("link", { name: "Lista de siempre" }).click()
  await listed("Sal").click()
  await page.getByRole("combobox", { name: "Supermercado" }).selectOption({ label: "Maxi Palí" })
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(listed("Sal").getByTestId("grocery-store")).toHaveText("Maxi Palí")
  await expect(listed("Café").getByTestId("grocery-store")).toHaveText("Más x Menos")
  await expect(storeTotal(page, "Sin supermercado")).toHaveCount(0)
  await page.getByTestId("tab-super").click()
  await expect(line("Sal").getByTestId("grocery-store")).toHaveText("Maxi Palí")
  await expect(line("Café").getByTestId("grocery-store")).toHaveText("PriceSmart")
  await expect(storeTotal(page, "Maxi Palí").getByTestId("store-total-amount")).toHaveText("₡4.900")
  expect(
    await localSql(
      page,
      `select store_name as store, item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart
       from public.grocery_trip_by_store b join public.grocery_trips t on t.id = b.trip_id
       where t.finished_at is null order by b.sort_order`
    )
  ).toEqual([
    { store: "PriceSmart", n: 3, c: 1, total: 24000, cart: 12000 },
    { store: "Maxi Palí", n: 2, c: 0, total: 4900, cart: 0 }
  ])

  // Finished: the trip keeps where each thing was bought.
  await line("Arroz").getByTestId("grocery-toggle").click()
  await expect(page.getByTestId("grocery-progress")).toHaveText("2 de 5")
  await page.getByTestId("grocery-finish").click()
  await page.getByRole("button", { name: "Terminar compra" }).click()
  await page.getByTestId("grocery-history-link").click()
  await page.getByTestId("grocery-history-trip").first().click()
  await expect(storeTotal(page, "PriceSmart")).toContainText("1 de 3 comprados")
  await expect(storeTotal(page, "PriceSmart").getByTestId("store-total-amount")).toHaveText("₡12.000")
  await expect(storeTotal(page, "Maxi Palí").getByTestId("store-total-amount")).toHaveText("₡4.500")
  await expect(page.getByTestId("past-line").filter({ hasText: "Papel higiénico" })).toHaveClass(/store--blue/)
  await shot(page, "04-past-trip-by-supermarket")

  // The next trip starts from the usual list as it is now: Café back at Más x Menos.
  await page.getByTestId("tab-super").click()
  await expect(line("Café").getByTestId("grocery-store")).toHaveText("Más x Menos")
  await expect(line("Sal").getByTestId("grocery-store")).toHaveText("Maxi Palí")
  await expect(storeTotal(page, "Más x Menos").getByTestId("store-total-amount")).toHaveText("₡3.000")
  expect(errors).toEqual([])
})
