// Phase 11 on the SUPABASE build: shopping lists without signal. The grocery requests are answered
// from a real database with the real migrations (e2e/fake-groceries.ts), so what the phone sends
// when the connection comes back is really written. Not proven here: the live project and Realtime.
import AxeBuilder from "@axe-core/playwright"
import { collectErrors, expect, shotIn, test } from "./fixtures.ts"
import { groceryDb, installFakeGroceries } from "./fake-groceries.ts"
import { DAVID, FAKE_PASSWORD, installFakeSupabase, loadFakeData } from "./fake-supabase.ts"
import { card, h1, tick } from "./lists.ts"

const shot = shotIn("phase-11")

test("without signal: ticks on two lists are kept on the phone, shown on each and on the overview, survive a restart, and are sent when the connection is back", async ({ page }) => {
  test.setTimeout(120_000)
  const errors = collectErrors(page)
  const db = await groceryDb()
  const make = async (name: string, products: ReadonlyArray<readonly [string, number | null]>) => {
    const [list] = await db.rows<{ id: string }>("select public.grocery_create_list($1) id", [name])
    for (const [product, price] of products) await db.rows("select public.grocery_add_to_list($1, $2, null, $3)", [list!.id, product, price])
    return list!.id
  }
  await make("La quincena", [["Arroz", 3200], ["Pollo", 7800], ["Sal", null]])
  await make("Cumpleaños", [["Queque", 9000], ["Candelas", 700]])
  const inDb = () => db.rows("select name, checked_count::int c, in_cart::int cart from public.grocery_lists order by name")

  const fake = await installFakeSupabase(page, await loadFakeData())
  const { ticks } = await installFakeGroceries(page, fake, db)
  await page.goto("./")
  await page.evaluate(async () => navigator.serviceWorker.ready)
  await page.getByRole("textbox", { name: "Correo", exact: true }).fill(DAVID.email)
  await page.getByLabel("Contraseña", { exact: true }).fill(FAKE_PASSWORD)
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(h1(page)).toHaveText("Diciembre 2026")
  // Online, one tick is sent at once. Only this list is opened: "Cumpleaños" is seen on the overview only.
  await page.getByTestId("tab-super").click()
  await expect(page.getByTestId("open-list")).toHaveCount(2)
  await card(page, "La quincena").click()
  await tick(page, "Arroz")
  await expect(page.getByTestId("list-progress")).toHaveText("1 de 3 en el carrito")
  expect(ticks).toEqual(["+Arroz"])
  await page.waitForTimeout(400) // the copies reach IndexedDB

  fake.networkDown = true
  await page.context().setOffline(true)
  await tick(page, "Pollo")
  await expect(page.getByTestId("list-progress")).toHaveText("2 de 3 en el carrito")
  await expect(page.getByTestId("list-in-cart")).toHaveText("₡11.000")
  await expect(page.getByTestId("list-pending")).toHaveText("1 marca guardada en este teléfono. Se envía sola cuando vuelva la conexión.")
  // One voice: the notice above no longer says that nothing is saved; what cannot be done is not offered.
  await expect(page.getByTestId("offline-banner")).toContainText("Puede marcar productos: quedan en este teléfono y se envían solos.")
  await expect(page.getByTestId("finish-list")).toHaveCount(0)
  await expect(page.getByTestId("add-product")).toHaveCount(0)
  await expect(page.getByTestId("line-edit")).toHaveCount(0)
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => v.id)).toEqual([])
  await shot(page, "20-offline-list", false)

  await page.getByRole("link", { name: "Listas" }).click()
  await card(page, "Cumpleaños").click()
  await tick(page, "Queque")
  await tick(page, "Candelas")
  await tick(page, "Candelas") // changed their mind: only the last word is kept
  await expect(page.getByTestId("list-progress")).toHaveText("1 de 2 en el carrito")
  await expect(page.getByTestId("list-pending")).toContainText("2 marcas guardadas")

  // The app is closed and opened again, still without signal.
  await page.waitForTimeout(300)
  await page.reload()
  await expect(page.getByTestId("list-progress")).toHaveText("1 de 2 en el carrito")
  await page.getByTestId("tab-super").click()
  await expect(card(page, "La quincena").getByTestId("list-progress")).toHaveText("2 de 3 en el carrito · 1 producto sin precio")
  await expect(card(page, "Cumpleaños").getByTestId("list-progress")).toHaveText("1 de 2 en el carrito")
  await expect(page.getByTestId("new-list")).toHaveCount(0)
  await shot(page, "21-offline-overview", false)
  expect(ticks).toEqual(["+Arroz"])
  expect(await inDb()).toEqual([{ name: "Cumpleaños", c: 0, cart: 0 }, { name: "La quincena", c: 1, cart: 3200 }])

  // Back online: each tick reaches its list, once.
  fake.networkDown = false
  await page.context().setOffline(false)
  await expect.poll(inDb).toEqual([{ name: "Cumpleaños", c: 1, cart: 9000 }, { name: "La quincena", c: 2, cart: 11000 }])
  await expect(page.getByTestId("offline-banner")).toHaveCount(0)
  await card(page, "La quincena").click()
  await expect(page.getByTestId("list-progress")).toHaveText("2 de 3 en el carrito")
  await expect(page.getByTestId("list-pending")).toHaveCount(0)
  await expect(page.getByTestId("finish-list")).toBeVisible()
  expect(ticks).toEqual(["+Arroz", "+Pollo", "+Queque", "-Candelas"])
  await db.close()
  expect(errors).toEqual([])
})
