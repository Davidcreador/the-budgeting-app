// Phase 14 e2e: a swipe to the left takes a product off its list, on an open list and on the usual
// one. Real touch events (CDP), so the browser decides what is a scroll, a tap or a swipe.
// Production build, LocalBackend; screen AND database checked. Screenshots: docs/evidence/phase-14/.
import type { Locator, Page } from "@playwright/test"
import { collectErrors, expect, localSql, shotIn, signInAs, test } from "./fixtures.ts"
import { h1, line, newList, product, seedUsual } from "./lists.ts"

const shot = shotIn("phase-14")

const usual = (page: Page, name: string) => page.getByTestId("usual-product").filter({ hasText: name })
const remove = (page: Page, name: string) => page.getByRole("button", { name: `Quitar ${name}`, exact: true })
const toast = (page: Page) => page.getByTestId("undo-toast")
const onList = (page: Page, id: string) =>
  localSql<{ name: string }>(page, "select name from public.grocery_trip_list where trip_id = $1 order by sort_order", [id]).then((r) => r.map((x) => x.name))
const onUsual = (page: Page) =>
  localSql<{ name: string }>(page, "select name from public.grocery_items where active order by sort_order").then((r) => r.map((x) => x.name))

/** How far the row is from its place, in px. */
const offset = (row: Locator) =>
  row.evaluate((el) => new DOMMatrix(getComputedStyle(el.closest(".swipe")!.querySelector(".swipe__front")!).transform).m41)

/** One finger from the middle-right of the row, `dx` and `dy` px away in small slow steps. `hold` = do not lift it. */
const drag = async (page: Page, row: Locator, dx: number, options: { dy?: number; hold?: boolean; stepMs?: number } = {}) => {
  await row.scrollIntoViewIfNeeded()
  const box = (await row.boundingBox())!
  const from = { x: box.x + box.width * (dx < 0 ? 0.9 : 0.3), y: box.y + box.height / 2 }
  const cdp = await page.context().newCDPSession(page)
  const steps = 12
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: from.x + (dx * i) / steps, y: from.y + ((options.dy ?? 0) * i) / steps }]
    })
    await page.waitForTimeout(options.stepMs ?? 30)
  }
  if (options.hold !== true) {
    await page.waitForTimeout(60)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  }
  return () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
}

test("an open list: a short swipe uncovers Quitar, a long one removes at once, Deshacer brings it back; taps and scrolling as before", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  await seedUsual(page, [["Leche", "6", 900], ["Arroz", "3", 1500], ["Pan", null, 1200], ["Sal", null, 400]])
  const list = await newList(page, { from: "usual", name: "Compra" })
  await expect(page.getByTestId("list-total")).toHaveText("₡11.500")

  // Short: the row stays open on its button, and nothing was ticked or removed.
  await drag(page, line(page, "Arroz"), -90)
  await expect.poll(() => offset(line(page, "Arroz"))).toBe(-96)
  await shot(page, "01-swipe-uncovers-quitar")
  await expect(page.getByTestId("in-cart")).toHaveCount(0)
  expect(await onList(page, list)).toEqual(["Leche", "Arroz", "Pan", "Sal"])

  // A tap on the open row only closes it; the next one ticks, as always.
  await line(page, "Arroz").getByTestId("line-toggle").tap({ position: { x: 150, y: 20 } })
  await expect.poll(() => offset(line(page, "Arroz"))).toBe(0)
  await expect(page.getByTestId("in-cart")).toHaveCount(0)
  await line(page, "Arroz").getByTestId("line-toggle").tap()
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(1)

  // Opening another closes the first; a swipe back to the right closes it too.
  await drag(page, line(page, "Leche"), -90)
  await drag(page, line(page, "Pan"), -90)
  await expect.poll(() => offset(line(page, "Leche"))).toBe(0)
  await expect.poll(() => offset(line(page, "Pan"))).toBe(-96)
  await drag(page, line(page, "Pan"), 90)
  await expect.poll(() => offset(line(page, "Pan"))).toBe(0)

  // Quitar: gone at once, the totals follow, and the notice can undo it.
  await drag(page, line(page, "Leche"), -90)
  await remove(page, "Leche").tap()
  await expect(line(page, "Leche")).toHaveCount(0)
  await expect(toast(page)).toContainText("Se quitó «Leche».")
  await expect(page.getByTestId("list-total")).toHaveText("₡6.100")
  await shot(page, "02-removed-undo", false)
  expect(await onList(page, list)).toEqual(["Arroz", "Pan", "Sal"])
  await toast(page).getByRole("button", { name: "Deshacer" }).tap()
  await expect(line(page, "Leche")).toBeVisible()
  await expect(toast(page)).toHaveCount(0)
  await expect(page.getByTestId("list-total")).toHaveText("₡11.500")
  expect(await onList(page, list)).toEqual(["Leche", "Arroz", "Pan", "Sal"])

  // Long, also on a product in the cart: removed when the finger lifts, without another touch.
  const lift = await drag(page, line(page, "Arroz"), -260, { hold: true })
  await shot(page, "03-long-swipe", false)
  await lift()
  await expect(line(page, "Arroz")).toHaveCount(0)
  await expect(page.getByTestId("in-cart")).toHaveCount(0)
  await toast(page).getByRole("button", { name: "Deshacer" }).tap()
  await expect(page.getByTestId("in-cart").getByTestId("shop-line")).toHaveCount(1)   // back where it was: in the cart

  // Up or down, or a little to a side, is not a swipe.
  await drag(page, line(page, "Pan"), -30, { dy: -120 })
  expect(await offset(line(page, "Pan"))).toBe(0)
  await drag(page, line(page, "Pan"), -30)
  await expect.poll(() => offset(line(page, "Pan"))).toBe(0)
  expect(await onList(page, list)).toEqual(["Leche", "Arroz", "Pan", "Sal"])

  // The notice leaves by itself, and as soon as a product is added.
  await drag(page, line(page, "Sal"), -260)
  await expect(toast(page)).toContainText("Se quitó «Sal».")
  await product(page).fill("Sal")
  await page.getByRole("button", { name: "Agregar", exact: true }).click()
  await expect(line(page, "Sal")).toBeVisible()
  await expect(toast(page)).toHaveCount(0)
  await drag(page, line(page, "Pan"), -260)
  await expect(toast(page)).toBeVisible()
  await expect(toast(page)).toHaveCount(0, { timeout: 9_000 })
  expect(await onList(page, list)).toEqual(["Leche", "Arroz", "Sal"])
  expect(await onUsual(page)).toEqual(["Leche", "Arroz", "Pan", "Sal"])   // the usual list is not touched
  expect(errors).toEqual([])
})

test("the usual list: the same swipe; a tap still opens the product; with the keyboard, Quitar is uncovered and works", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  await seedUsual(page, [["Leche", "6", 900], ["Arroz", "3", 1500], ["Pan", null, 1200]])
  await page.goto("./?local=1#/super/lista")
  await expect(page.getByTestId("usual-product")).toHaveCount(3)

  // The swipe ends on a link: it must not open the product.
  await drag(page, usual(page, "Leche"), -90)
  await expect.poll(() => offset(usual(page, "Leche"))).toBe(-96)
  await expect(h1(page)).toHaveText("La lista de siempre")
  await shot(page, "04-usual-list")
  await remove(page, "Leche").tap()
  await expect(usual(page, "Leche")).toHaveCount(0)
  await expect(page.getByTestId("usual-total")).toHaveText("₡5.700")
  expect(await onUsual(page)).toEqual(["Arroz", "Pan"])
  await toast(page).getByRole("button", { name: "Deshacer" }).tap()
  await expect(page.getByTestId("usual-product")).toHaveCount(3)
  await expect(page.getByTestId("usual-total")).toHaveText("₡11.100")

  await drag(page, usual(page, "Arroz"), -260)
  await expect(usual(page, "Arroz")).toHaveCount(0)
  expect(await onUsual(page)).toEqual(["Leche", "Pan"])

  // Keyboard: Tab from the product reaches its button, which shows.
  await usual(page, "Pan").focus()
  await page.keyboard.press("Tab")
  await expect(remove(page, "Pan")).toBeFocused()
  await expect.poll(() => offset(usual(page, "Pan"))).toBe(-96)
  await page.keyboard.press("Enter")
  await expect(toast(page)).toContainText("Se quitó «Pan».")
  expect(await onUsual(page)).toEqual(["Leche"])

  await usual(page, "Leche").tap()
  await expect(page.getByRole("textbox", { name: "Producto", exact: true })).toHaveValue("Leche")
  expect(errors).toEqual([])
})
