// Phase 6 e2e: moving around. The bottom bar, the totals under each pay block, and the phone's
// back gesture (browser history): "Cancelar" and saving go BACK to where the person was, at the
// same scroll position, and never leave a saved form one step behind. Production build,
// LocalBackend. Screenshots: docs/evidence/phase-6/.
import type { Page } from "@playwright/test"
import { collectErrors, colones, createDecember, expect, localCall, localSql, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-6")

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
const entryIndex = (page: Page) =>
  page.evaluate(() => (window.history.state as { "@effect/ui"?: { index?: number } } | null)?.["@effect/ui"]?.index)

test('bottom bar: four places and "Más" for the rest on every screen, the current one marked, Mes and Historial keep the month', async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const bar = page.getByTestId("tab-bar")
  await expect(bar.getByRole("link")).toHaveText(["Mes", "Súper", "Asistente", "Más"])
  await expect(bar.locator("[aria-current=page]")).toHaveText("Mes")
  await shot(page, "01-month-with-tab-bar", false)

  await page.getByTestId("tab-more").click()
  await page.getByTestId("tab-history").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Historial")
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}/historial$`))
  await expect(bar.locator("[aria-current=page]")).toHaveText("Más")

  await page.getByTestId("tab-more").click()
  await page.getByTestId("tab-months").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Meses")
  await expect(bar.locator("[aria-current=page]")).toHaveText("Más")

  // "Mes" returns to the month that was open, by its own address.
  await page.getByTestId("tab-month").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))

  // A sub-screen keeps the bar, and its way back is a button above the title.
  await page.getByTestId("split-30").getByTestId("expense-row").first().getByRole("link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar gasto")
  await expect(bar).toBeVisible()
  await expect(bar.locator("[aria-current=page]")).toHaveText("Mes")
  const back = page.getByRole("link", { name: "Cancelar" })
  const title = page.getByRole("heading", { level: 1 })
  expect((await back.boundingBox())!.y).toBeLessThan((await title.boundingBox())!.y)
  await shot(page, "02-edit-with-back-button", false)
  expect(errors).toEqual([])
})

test("totals under each pay block come from pay_period_summary and follow a paid toggle", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const truth = async (slot: number) =>
    (await localSql<{ total_planned: string; total_paid: string; left_to_pay: string }>(
      page,
      "select total_planned, total_paid, left_to_pay from public.pay_period_summary where month_id = $1 and slot = $2",
      [monthId, slot]
    ))[0]!
  for (const slot of [30, 15]) {
    const t = await truth(slot)
    const block = page.getByTestId(`split-${slot}`)
    await expect(block.getByTestId("split-totals-total")).toHaveText(colones(Number(t.total_planned)))
    await expect(block.getByTestId("split-totals-paid")).toHaveText(colones(0))
    await expect(block.getByTestId("split-totals-left")).toHaveText(colones(Number(t.left_to_pay)))
  }
  const block = page.getByTestId("split-30")
  await block.getByTestId("toggle-paid").first().click()
  await expect(block.getByTestId("split-paid-count")).toHaveText("1 de 9 pagados")
  const after = await truth(30)
  expect(Number(after.total_paid)).toBe(420000)
  await expect(block.getByTestId("split-totals-paid")).toHaveText(colones(420000))
  await expect(block.getByTestId("split-totals-left")).toHaveText(colones(Number(after.left_to_pay)))
  await expect(block.getByTestId("split-totals-total")).toHaveText(colones(Number(after.total_planned)))
  await block.getByTestId("split-totals").scrollIntoViewIfNeeded()
  await shot(page, "03-block-totals", false)
  expect(errors).toEqual([])
})

test("back gesture: Cancelar and Guardar return to the month at the same place, and history holds no saved form", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  const row = page.getByTestId("split-15").getByTestId("expense-row").last()
  await row.scrollIntoViewIfNeeded()
  await page.evaluate(() => window.scrollBy(0, 150))
  const start = await entryIndex(page)
  const y = await scrollY(page)
  expect(y).toBeGreaterThan(500)

  // Open an expense and cancel: one step back, not a new entry, same scroll position.
  await row.getByRole("link").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Editar gasto")
  expect(await entryIndex(page)).toBe(start! + 1)
  await page.getByRole("link", { name: "Cancelar" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  expect(await entryIndex(page)).toBe(start)
  await expect.poll(() => scrollY(page)).toBe(y)

  // Save: the same. The phone's back gesture from the month does not reopen the saved form.
  await row.getByRole("link").click()
  await page.getByRole("textbox", { name: "Monto (₡)" }).fill("26.000")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(row.getByTestId("row-amount")).toHaveText(colones(26000))
  expect(await entryIndex(page)).toBe(start)
  await expect.poll(() => scrollY(page)).toBe(y)

  // The gesture itself (history back / forward) walks the screens in the order they were opened.
  await page.getByTestId("tab-more").click()
  await page.getByTestId("tab-history").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Historial")
  await page.getByTestId("tab-more").click()
  await page.getByTestId("tab-base").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gastos base")
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Más")
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Historial")
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Más")
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect.poll(() => scrollY(page)).toBe(y)
  await page.goForward()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Más")

  // A screen opened by its address (nothing behind it in the app): Cancelar still leads to the month.
  const addHref = await page.evaluate(() => window.location.href.replace(/#.*$/, ""))
  await page.goto("about:blank")
  await page.goto(`${addHref}#/nuevo-mes`)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nuevo mes")
  await page.getByRole("link", { name: "Cancelar" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  expect(errors).toEqual([])
})

test("payment groups collapse independently and the quick action uses the open date", async ({ page }) => {
  await createDecember(page)
  const first = page.getByTestId("split-30")
  const second = page.getByTestId("split-15")
  const toggle = first.getByRole("button", { name: /30 noviembre/ })
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(first.getByTestId("expense-row").first()).toBeHidden()
  await second.getByTestId("toggle-paid").first().click()
  await expect(page.getByText("1 de 12 pagados")).toBeVisible()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await page.evaluate(() => window.scrollTo(0, 0))
  await shot(page, "04-payment-checklist", false)
  await page.getByTestId("add-expense").click()
  await expect(page.getByTestId("pick-slot").getByRole("button", { name: "15 diciembre" }))
    .toHaveAttribute("aria-pressed", "true")
})

test("a completed period folds with the real amount paid and can be reopened to undo a check", async ({ page }) => {
  const monthId = await createDecember(page)
  const expenses = await localSql<{ id: string }>(
    page, "select id from public.month_expenses where month_id = $1 and slot = 15", [monthId]
  )
  expect(expenses).toHaveLength(3)
  for (const { id } of expenses) await localCall(page, "setExpensePaid", id, true, 12_000)
  const period = page.getByTestId("split-15")
  const toggle = period.getByRole("button", { name: /15 diciembre/ })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(period.getByTestId("split-total")).toHaveText(colones(36_000))
  await expect(period.getByTestId("split-total")).toBeVisible()
  await page.getByTestId("split-30").getByRole("button", { name: /30 noviembre/ }).click()
  await shot(page, "05-completed-payment", false)
  await toggle.click()
  await expect(period.getByTestId("split-totals-paid")).toHaveText(colones(36_000))
  await period.getByTestId("toggle-paid").first().click()
  await expect(page.getByText("2 de 12 pagados")).toBeVisible()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(period.getByTestId("split-totals-paid")).toHaveText(colones(24_000))
})
