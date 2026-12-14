// Phase 9 e2e: "Súper" works out a line from its quantity and the price of one unit.
// Production build, LocalBackend; screen AND database checked.
// Screenshots: docs/evidence/phase-9/.
import { collectErrors, createDecember, expect, localSql, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-9")

test("quantity x unit price: the total is worked out in the form, in the list and in the trip", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await page.getByTestId("tab-super").click()
  await page.getByRole("link", { name: "Agregar a la lista de siempre" }).click()

  // 4 yogurts at ₡1.000 each: the form shows the total as it is typed.
  await page.getByRole("textbox", { name: "Producto" }).fill("Yogurt")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("1000")
  await expect(page.getByTestId("grocery-line-total")).toContainText("₡1.000")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("4")
  await expect(page.getByTestId("grocery-line-total")).toContainText("₡4.000 (4 × ₡1.000)")
  await shot(page, "01-form-total", false)
  await page.getByRole("button", { name: "Agregar" }).click()

  // A quantity that is not just a number is one thing to buy: the price is for all of it.
  await page.getByRole("link", { name: "Agregar producto" }).click()
  await page.getByRole("textbox", { name: "Producto" }).fill("Leche")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("3 l")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("3500")
  await expect(page.getByTestId("grocery-line-total")).toHaveText(/₡3\.500$/)
  await page.getByRole("button", { name: "Agregar" }).click()

  const yogurt = page.getByTestId("grocery-list-item").filter({ hasText: "Yogurt" })
  await expect(yogurt.getByTestId("grocery-detail")).toHaveText("4 × ₡1.000")
  await expect(yogurt).toContainText("₡4.000")
  await expect(page.getByTestId("grocery-list-item").filter({ hasText: "Leche" }).getByTestId("grocery-detail")).toHaveText("3 l")
  await expect(page.getByTestId("grocery-list-total")).toHaveText("₡7.500")
  await shot(page, "02-list")
  const saved = () =>
    localSql<{ name: string; quantity: string; unit: number; price: number }>(
      page,
      "select name, quantity, unit_price_crc::int unit, price_crc::int price from public.grocery_items order by sort_order"
    )
  expect(await saved()).toEqual([
    { name: "Yogurt", quantity: "4", unit: 1000, price: 4000 },
    { name: "Leche", quantity: "3 l", unit: 3500, price: 3500 }
  ])

  // Editing: the unit price comes back, and changing the quantity redoes the total.
  await yogurt.click()
  await expect(page.getByRole("textbox", { name: "Precio por unidad (₡)" })).toHaveValue("1.000")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("6")
  await expect(page.getByTestId("grocery-line-total")).toContainText("₡6.000 (6 × ₡1.000)")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByTestId("grocery-list-total")).toHaveText("₡9.500")
  expect((await saved())[0]).toEqual({ name: "Yogurt", quantity: "6", unit: 1000, price: 6000 })

  // The trip takes the lines as they are, and its totals follow.
  await page.getByTestId("tab-super").click()
  const line = page.getByTestId("grocery-line").filter({ hasText: "Yogurt" })
  await expect(line.getByTestId("grocery-detail")).toHaveText("6 × ₡1.000")
  await expect(line.getByTestId("grocery-price")).toHaveText("₡6.000")
  await expect(page.getByTestId("grocery-total")).toHaveText("₡9.500")
  await line.getByRole("link").click()
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("2")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(line.getByTestId("grocery-price")).toHaveText("₡2.000")
  await expect(page.getByTestId("grocery-total")).toHaveText("₡5.500")
  await shot(page, "03-trip")
  expect(
    await localSql(page, "select total_estimated::int total from public.grocery_trip_summary where finished_at is null")
  ).toEqual([{ total: 5500 }])
  expect(errors).toEqual([])
})
