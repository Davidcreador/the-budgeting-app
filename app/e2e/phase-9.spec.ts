// Phase 9 e2e: "Súper" works out a line from its quantity and the price of one unit, and keeps the
// finished lists to look back at. Production build, LocalBackend; screen AND database checked.
// Screenshots: docs/evidence/phase-9/.
import { collectErrors, createDecember, expect, localSql, shotIn, test } from "./fixtures.ts"
import { h1, line, listInDb, newList, product, seedUsual, tick } from "./lists.ts"

const shot = shotIn("phase-9")

test("quantity x unit price: the total is worked out in the form, in the usual list and in a list", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await page.getByTestId("tab-super").click()
  await page.getByTestId("usual-link").click()
  await page.getByRole("link", { name: "Agregar producto" }).click()

  // 4 yogurts at ₡1.000 each: the form shows the total as it is typed.
  await product(page).fill("Yogurt")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("1000")
  await expect(page.getByTestId("product-total")).toContainText("₡1.000")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("4")
  await expect(page.getByTestId("product-total")).toContainText("₡4.000 (4 × ₡1.000)")
  await shot(page, "01-form-total", false)
  await page.getByRole("button", { name: "Agregar" }).click()

  // A quantity that is not just a number is one thing to buy: the price is for all of it.
  await page.getByRole("link", { name: "Agregar producto" }).click()
  await product(page).fill("Leche")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("3 l")
  await page.getByRole("textbox", { name: "Precio por unidad (₡)" }).fill("3500")
  await expect(page.getByTestId("product-total")).toHaveText(/₡3\.500$/)
  await page.getByRole("button", { name: "Agregar" }).click()

  const yogurt = page.getByTestId("usual-product").filter({ hasText: "Yogurt" })
  await expect(yogurt.getByTestId("line-detail")).toHaveText("4 × ₡1.000")
  await expect(yogurt).toContainText("₡4.000")
  await expect(page.getByTestId("usual-product").filter({ hasText: "Leche" }).getByTestId("line-detail")).toHaveText("3 l")
  await expect(page.getByTestId("usual-total")).toHaveText("₡7.500")
  await shot(page, "02-list", false)
  expect(
    await localSql(page, "select name, quantity, unit_price_crc::int unit, price_crc::int price from public.grocery_items order by sort_order")
  ).toEqual([
    { name: "Yogurt", quantity: "4", unit: 1000, price: 4000 },
    { name: "Leche", quantity: "3 l", unit: 3500, price: 3500 }
  ])

  // Editing shows the unit price back; a new quantity redoes the line.
  await yogurt.click()
  await expect(page.getByRole("textbox", { name: "Precio por unidad (₡)" })).toHaveValue("1.000")
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("6")
  await expect(page.getByTestId("product-total")).toContainText("₡6.000 (6 × ₡1.000)")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByTestId("usual-total")).toHaveText("₡9.500")

  // A list takes the lines as they are, and its totals follow a quantity changed there.
  const id = await newList(page, { from: "usual" })
  await expect(line(page, "Yogurt").getByTestId("line-detail")).toHaveText("6 × ₡1.000")
  await expect(line(page, "Yogurt").getByTestId("line-price")).toHaveText("₡6.000")
  await expect(page.getByTestId("list-total")).toHaveText("₡9.500")
  await line(page, "Yogurt").getByTestId("line-edit").click()
  await page.getByRole("textbox", { name: "Cantidad (opcional)" }).fill("2")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(line(page, "Yogurt").getByTestId("line-price")).toHaveText("₡2.000")
  await expect(page.getByTestId("list-total")).toHaveText("₡5.500")
  await shot(page, "03-shopping-list")
  expect((await listInDb(page, id)).total).toBe(5500)
  expect(errors).toEqual([])
})

test("Terminadas: a finished list stays to look at, with what was bought, what was not and what was paid", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await seedUsual(page, [["Arroz", "2", 1600], ["Leche", "3 l", 3500], ["Huevos", "cartón de 30", 4500]])
  await page.getByTestId("tab-super").click()
  await expect(page.getByTestId("finished-link")).toHaveCount(0)
  await page.goto("./?local=1#/super/terminadas")
  await expect(page.getByTestId("lists-none")).toContainText("Todavía no hay compras terminadas")

  // Two of three in the cart, paid 6.900 at the till, not noted on an expense.
  const id = await newList(page, { from: "usual" })
  await tick(page, "Arroz")
  await tick(page, "Leche")
  await expect(page.getByTestId("list-progress")).toHaveText("2 de 3 en el carrito")
  await page.getByTestId("finish-list").click()
  await page.getByRole("textbox", { name: "¿Cuánto pagó en caja? (opcional)" }).fill("6900")
  // Not attached to a payment: nothing is suggested.
  await expect(page.getByTestId("finish-target").filter({ hasText: "No anotar" })).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("finish-submit").click()
  await expect(page.getByTestId("finished-summary")).toBeVisible()

  await page.getByTestId("tab-super").click()
  await page.getByTestId("finished-link").click()
  await expect(h1(page)).toHaveText("Terminadas")
  const lists = page.getByTestId("list-row")
  await expect(lists).toHaveCount(1)
  await expect(lists.first()).toContainText("Compra del 30 nov")
  await expect(lists.first()).toContainText("hoy 3:41 p. m. · 2 de 3")
  await expect(lists.first()).toContainText("₡6.900")
  await expect(lists.first()).toContainText("pagado")
  await shot(page, "04-finished-lists", false)

  // One list, read only.
  await lists.first().click()
  await expect(h1(page)).toHaveText("Compra del 30 nov")
  await expect(page.getByTestId("finished-count")).toHaveText("2 de 3")
  await expect(page.getByTestId("finished-paid")).toHaveText("₡6.900")
  await expect(page.getByTestId("finished-estimated")).toHaveText("₡6.700")
  await expect(page.getByTestId("finished-left")).toHaveText("₡4.500")
  await expect(page.getByTestId("finished-meta")).toHaveText("Terminada hoy 3:41 p. m. por David · no se anotó en el presupuesto")
  await expect(page.getByTestId("bought").getByTestId("past-line")).toHaveText([/Arroz.*2 × ₡1\.600 · David.*₡3\.200/, /Leche.*3 l · David.*₡3\.500/])
  await expect(page.getByTestId("not-bought").getByTestId("past-line")).toHaveText([/Huevos.*₡4\.500/])
  await expect(page.getByTestId("line-toggle")).toHaveCount(0)
  await expect(page.getByTestId("edit-list")).toHaveCount(0)
  await shot(page, "05-finished-list")
  expect(await listInDb(page, id)).toMatchObject({ state: "finished", n: 3, c: 2, cart: 6700, paid: 6900, expense: null })

  // Back with the header link, and an address that is not a list says so.
  await page.getByRole("link", { name: "Terminadas" }).click()
  await expect(h1(page)).toHaveText("Terminadas")
  await page.evaluate(() => { location.hash = "#/super/00000000-0000-4000-8000-000000000001" })
  await expect(page.getByTestId("list-missing")).toContainText("Esta lista no existe.")
  await page.evaluate(() => { location.hash = "#/super/compras" }) // an address of the previous version
  await expect(page.getByTestId("list-missing")).toContainText("Esta lista no existe.")
  expect(errors).toEqual([])
})
