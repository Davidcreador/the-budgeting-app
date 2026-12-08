// Phase 5 on LocalBackend (the "local" project: Chrome without a WebGPU adapter).
//  - live updates between people (local realtime path: NOTIFY on public.changes)
//  - the "Quedarían" card's fallback: plain green card, nothing animated, no errors; the
//    shader chunk never delays the first paint; reduced motion loads nothing
//  - coverage left from earlier phases: loading states (?delay), the empty split, redo
import type { Page } from "@playwright/test"
import { collectErrors, colones, createDecember, expect, localCall, localCallAs, localPersist, localSql, setClock, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-5")

const expenseRow = (page: Page, name: string, slot: 30 | 15 = 30) =>
  page.getByTestId(`split-${slot}`).getByTestId("expense-row").filter({ has: page.getByRole("link", { name: new RegExp(`^${name},`) }) })

const expenseId = async (page: Page, name: string, slot: 30 | 15 = 30) =>
  (await localSql<{ id: string }>(page, "select id from public.month_expenses where name = $1 and slot = $2", [name, slot]))[0]!.id

const remainingFromSql = async (page: Page, monthId: string) =>
  (await localSql<{ r: number }>(page, "select remaining::float8 as r from public.month_summary where month_id = $1", [monthId]))[0]!.r

// ---- live updates ----

test("live updates: a change Pau makes elsewhere refreshes David's open Mes and Historial without a reload, with an 'Actualizado' notice", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page, "David")
  const aguaId = await expenseId(page, "Agua")
  // Proof that nothing reloads: a value on window survives only without a reload.
  await page.evaluate(() => ((window as unknown as { __noReload: number }).__noReload = 1))

  await setClock(page, "16:05")
  // Written as Pau, outside this screen: the app does not refresh it itself; the local
  // realtime path (NOTIFY on public.changes) announces it.
  await localCallAs(page, "Pau", "updateExpense", aguaId, { amountCrc: 60_000 })
  await expect(expenseRow(page, "Agua").getByTestId("row-amount")).toHaveText("₡60.000")
  await expect(page.getByTestId("remaining")).toHaveText(colones(await remainingFromSql(page, monthId)))
  const notice = page.getByTestId("update-notice")
  await expect(notice).toContainText("Actualizado · Pau cambió Agua (₡48.800 → ₡60.000) · hoy 4:05 p. m.")
  await expect(notice.getByRole("link", { name: "Ver" })).toHaveAttribute("href", /historial\?cambio=\d+/)
  const [author] = await localSql<{ by: string }>(page, "select changed_by_name as by from public.change_history where row_id = $1 order by id desc limit 1", [aguaId])
  expect(author!.by).toBe("Pau")
  expect(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload)).toBe(1)
  await shot(page, "04-live-update-mes", false)

  // The same on Historial: Pau adds an expense, the entry appears by itself.
  await page.getByTestId("history-card").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Historial")
  const [p15] = await localSql<{ id: string }>(page, "select id from public.pay_periods where month_id = $1 and slot = 15", [monthId])
  await setClock(page, "16:07")
  await localCallAs(page, "Pau", "addExpense", {
    payPeriodId: p15!.id, name: "Pan", amountCrc: 3_000, fundedBy: "salary", note: null, repeatMonthly: false
  })
  const added = page.locator('[data-testid="history-entry"][data-kind="Agregado"]').first()
  await expect(added.getByTestId("entry-meta")).toHaveText("Agregado · Pau · 4:07 p. m.")
  await expect(added.getByTestId("entry-title")).toHaveText("Pan · ₡3.000")
  await expect(notice).toContainText("Actualizado · Pau agregó Pan (₡3.000)")
  expect(await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload)).toBe(1)
  await shot(page, "05-live-update-historial", false)

  // Dismiss; David's own changes never raise the notice.
  await notice.getByRole("button", { name: "Cerrar aviso" }).click()
  await expect(notice).toHaveCount(0)
  await localCall(page, "updateExpense", aguaId, { amountCrc: 61_000 })
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(expenseRow(page, "Agua").getByTestId("row-amount")).toHaveText("₡61.000")
  await expect(notice).toHaveCount(0)
  expect(errors).toEqual([])
})

// ---- the shader's fallback ----

test("Quedarían card without WebGPU: the plain green card is painted first and stays; nothing animated, no errors", async ({ page }) => {
  const errors = collectErrors(page)
  // Hold the lazy shader chunk back for 3 s: the card must not wait for it.
  let chunkDone = false
  await page.route(/heroShaderGpu/, async (route) => {
    await new Promise((r) => setTimeout(r, 3_000))
    await route.continue()
    chunkDone = true
  })
  await createDecember(page)
  const hero = page.getByTestId("hero")
  await expect(page.getByTestId("remaining")).toHaveText("₡676.300")
  expect(chunkDone, "the card is on screen before the shader code arrives").toBe(false)
  expect(await hero.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(14, 107, 80)")
  const before = await hero.boundingBox()

  // This Chrome has navigator.gpu but no adapter: the shader gives up, the canvas goes.
  await expect(hero).toHaveAttribute("data-shader", "unavailable", { timeout: 15_000 })
  await expect(page.getByTestId("hero-canvas")).toHaveCount(0)
  await expect(hero.locator(".hero__scrim")).toHaveCount(0)
  expect(await hero.boundingBox(), "no layout shift").toEqual(before)
  expect(await hero.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(14, 107, 80)")
  await shot(page, "06-hero-fallback", false)
  expect(errors).toEqual([])
})

test("reduced motion: the shader code is never loaded, and closing a month plays nothing (the close just completes)", async ({ page }) => {
  const errors = collectErrors(page)
  await page.emulateMedia({ reducedMotion: "reduce" })
  const shaderRequests: Array<string> = []
  page.on("request", (r) => {
    if (/heroShaderGpu/.test(r.url())) shaderRequests.push(r.url())
  })
  const monthId = await createDecember(page)
  const hero = page.getByTestId("hero")
  await expect(hero).toHaveAttribute("data-shader", "unavailable")
  await expect(page.getByTestId("hero-canvas")).toHaveCount(0)

  await page.getByTestId("close-action").click()
  await page.getByRole("button", { name: "Sí, cerrar mes" }).click()
  await expect(page.getByTestId("closed-month")).toBeVisible()
  await expect(page.getByTestId("close-effect")).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  const [m] = await localSql<{ closed: boolean }>(page, "select closed_at is not null as closed from public.months where id = $1", [monthId])
  expect(m!.closed).toBe(true)
  expect(shaderRequests).toEqual([])
  expect(errors).toEqual([])
})

test("closing without WebGPU: the close completes at once and the address is cleaned (nothing replays on reload)", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await page.getByTestId("close-action").click()
  await page.getByRole("button", { name: "Sí, cerrar mes" }).click()
  await expect(page.getByTestId("closed-month")).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  await expect(page.getByTestId("close-effect")).toHaveCount(0)
  expect(errors).toEqual([])
})

// ---- coverage left by earlier phases ----

test("loading states: with a slow backend (?delay=1500) every screen says 'Cargando…' first", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const aguaId = await expenseId(page, "Agua")
  await page.waitForTimeout(500) // let PGlite persist before the reload
  await localPersist(page) // and make sure it did (under load 500 ms was sometimes not enough)
  // A different delay each time changes the query string, so each goto is a real reload.
  let n = 0
  const slow = (hash: string) => page.goto(`./?local=1&delay=${1500 + n++}${hash}`)
  const status = (text: string) => page.getByRole("status").filter({ hasText: text })

  await slow(`#/mes/${monthId}`)
  await expect(status("Cargando…")).toBeVisible()
  await expect(page.getByTestId("hero")).toHaveCount(0)
  await shot(page, "07-loading-mes", false)
  await expect(page.getByTestId("remaining")).toHaveText("₡676.300", { timeout: 15_000 })

  await slow(`#/mes/${monthId}/historial`)
  await expect(status("Cargando historial…")).toBeVisible()
  await expect(page.getByTestId("history-entry").first()).toBeVisible({ timeout: 15_000 })

  await slow(`#/mes/${monthId}/comparar`)
  await expect(status("Comparando…").or(status("Cargando…"))).toBeVisible()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Contra el mes anterior/, { timeout: 15_000 })

  await slow(`#/mes/${monthId}/gasto/${aguaId}`)
  await expect(status("Cargando…").first()).toBeVisible()
  await expect(page.getByLabel("Concepto")).toHaveValue("Agua", { timeout: 15_000 })

  await slow("#/meses")
  await expect(status("Cargando…")).toBeVisible()
  await expect(page.getByTestId("month-item")).toHaveCount(1, { timeout: 15_000 })
  expect(errors).toEqual([])
})

test("empty split: a pay date with no expenses says 'Sin gastos en este pago.'", async ({ page }) => {
  const monthId = await createDecember(page)
  const ids = await localSql<{ id: string }>(page, "select id from public.month_expenses where month_id = $1 and slot = 15", [monthId])
  expect(ids).toHaveLength(3)
  for (const { id } of ids) await localCall(page, "deleteExpense", id)
  const split = page.getByTestId("split-15")
  await expect(split.getByTestId("split-empty")).toHaveText("Sin gastos en este pago.")
  await expect(split.getByTestId("expense-row")).toHaveCount(0)
  await expect(split.getByTestId("split-left")).toHaveText("₡0")
  await expect(split.getByTestId("split-paid-count")).toHaveText("0 de 0 pagados")
  await expect(split.getByRole("link", { name: "Agregar gasto" })).toBeVisible()
  await split.scrollIntoViewIfNeeded()
  await shot(page, "08-empty-split", false)
})

test("redo: 'Deshacer' on an undo entry brings the change back, and is recorded", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  const aguaId = await expenseId(page, "Agua")
  await setClock(page, "16:00")
  await localCall(page, "updateExpense", aguaId, { amountCrc: 50_000 })
  await page.getByTestId("history-card").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Historial")

  await setClock(page, "16:02")
  const changeEntry = page.locator('[data-testid="history-entry"][data-kind="Cambio"]')
  await changeEntry.getByRole("button", { name: "Deshacer: Agua" }).click()
  await expect(changeEntry.getByTestId("undo-done")).toHaveText("Deshecho")
  const firstUndo = page.locator('[data-testid="history-entry"][data-kind="Deshecho"]').first()
  await expect(firstUndo.getByTestId("entry-meta")).toHaveText("Deshecho · David · 4:02 p. m.")
  const undoId = await firstUndo.getAttribute("data-change-id")
  const undoEntry = page.locator(`[data-testid="history-entry"][data-change-id="${undoId}"]`)

  // The undo entry offers "Deshacer" too: that is the redo.
  await setClock(page, "16:04")
  await undoEntry.getByRole("button", { name: "Deshacer: Agua" }).click()
  await expect(undoEntry.getByTestId("undo-done")).toHaveText("Deshecho")
  const rows = await localSql<{ id: number; undo_of: number | null; after: number }>(
    page,
    `select id::int, undo_of::int, (fields -> 0 ->> 'after')::int as after from public.change_history where row_id = $1 and action = 'updated' order by id`,
    [aguaId]
  )
  expect(rows.map((r) => r.after)).toEqual([50_000, 48_800, 50_000])
  expect(rows[1]!.undo_of).toBe(rows[0]!.id)
  expect(rows[2]!.undo_of).toBe(rows[1]!.id)
  const [amount] = await localSql<{ a: number }>(page, "select amount_crc::int as a from public.expenses where id = $1", [aguaId])
  expect(amount!.a).toBe(50_000)
  await expect(page.locator('[data-testid="history-entry"][data-kind="Deshecho"]')).toHaveCount(2)
  await shot(page, "09-history-redo", false)
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(expenseRow(page, "Agua").getByTestId("row-amount")).toHaveText("₡50.000")
  await expect(page).toHaveURL(new RegExp(`#/mes/${monthId}$`))
  expect(errors).toEqual([])
})
