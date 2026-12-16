// Phase 5: the "Quedarían" shader with a real WebGPU adapter (SwiftShader, a software GPU).
// Runs in the "webgpu" project: headed Chrome on a virtual display (see playwright.config.ts).
// `__presupuestoStillShaders` draws at speed 0 and stops after a few frames, so the committed
// screenshots do not depend on time.
import type { Page } from "@playwright/test"
import { collectErrors, colones, createDecember, expect, localCall, localSql, shotIn, test } from "./fixtures.ts"

const shot = shotIn("phase-5")

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { __presupuestoStillShaders: boolean }).__presupuestoStillShaders = true
  })
})

type Rgb = readonly [number, number, number]

/** Decodes a PNG (in the page) and returns the RGB of each point. */
const pixels = async (page: Page, png: Buffer, points: ReadonlyArray<readonly [number, number]>): Promise<ReadonlyArray<Rgb>> =>
  page.evaluate(async ([b64, pts]) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement("canvas")
    c.width = img.width
    c.height = img.height
    const x = c.getContext("2d")!
    x.drawImage(img, 0, 0)
    return pts.map(([px, py]) => Array.from(x.getImageData(px, py, 1, 1).data.slice(0, 3)) as unknown as Rgb)
  }, [png.toString("base64"), points] as const)

const lin = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)
const lum = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
const contrast = (a: Rgb, b: Rgb) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

/** A grid of points inside a box (relative to the hero). */
const grid = (box: { x: number; y: number; width: number; height: number }, n = 6) => {
  const out: Array<[number, number]> = []
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      out.push([Math.round(box.x + (box.width * (i + 0.5)) / n), Math.round(box.y + (box.height * (j + 0.5)) / n)])
    }
  }
  return out
}

/**
 * The illustrated background with the shader tint as displayed, with the
 * text hidden. Returns the colours behind the big number and behind the label.
 */
const backgroundUnderText = async (page: Page) => {
  const hero = page.getByTestId("hero")
  const heroBox = (await hero.boundingBox())!
  // Sample just the text bounds. The right edge of the landscape contains trees and sky.
  const text = async (selector: string) => hero.locator(selector).evaluate((el, origin) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const b = range.getBoundingClientRect()
    const color = getComputedStyle(el).color.match(/\d+/g)!.map(Number) as unknown as Rgb
    return { x: b.x - origin.x, y: b.y - origin.y, width: b.width, height: b.height, color }
  }, heroBox)
  const amount = await text(".hero__amount")
  const label = await text(".hero__label")
  const style = await page.addStyleTag({ content: ".panorama > * { visibility: hidden !important; }" })
  const png = await hero.screenshot()
  await style.evaluate((el) => (el as HTMLElement).remove())
  // Check the shader separately from its subtle blend with the illustrated background.
  const isolate = await page.addStyleTag({ content: ".hero > .hero__backdrop { opacity: 1; mix-blend-mode: normal; }" })
  const canvas = await page.getByTestId("hero-canvas").screenshot()
  await isolate.evaluate((el) => (el as HTMLElement).remove())
  const box = (await page.getByTestId("hero-canvas").boundingBox())!
  return {
    amount: (await pixels(page, png, grid(amount))).map((bg) => contrast(amount.color, bg)),
    label: (await pixels(page, png, grid(label))).map((bg) => contrast(label.color, bg)),
    whole: await pixels(page, canvas, grid({ x: 4, y: 4, width: box.width - 8, height: box.height - 8 }, 8))
  }
}

const setSalary = async (page: Page, monthId: string, salaryUsd: number) => {
  await localCall(page, "updateMonth", monthId, { salaryUsd })
  const [s] = await localSql<{ remaining: number }>(page, "select remaining::float8 as remaining from public.month_summary where month_id = $1", [monthId])
  await expect(page.getByTestId("remaining")).toHaveText(colones(s!.remaining))
  return s!.remaining
}

test("Quedarían card: the WebGPU shader follows the month (plenty, little, negative) and the text stays at 4.5:1", async ({ page }) => {
  const errors = collectErrors(page)
  const external: Array<string> = []
  page.on("request", (r) => {
    const host = new URL(r.url()).hostname
    if (host !== "localhost") external.push(r.url())
  })
  const monthId = await createDecember(page)
  const hero = page.getByTestId("hero")
  await expect(hero).toHaveAttribute("data-shader", "running", { timeout: 30_000 })
  await expect(page.getByTestId("hero-canvas")).toBeVisible()

  const states = [
    { salary: 6000, tone: "plenty", file: "01-hero-shader-plenty", hue: (c: Rgb) => c[1] > c[0] },
    { salary: 2700, tone: "little", file: "02-hero-shader-little", hue: (c: Rgb) => c[0] > c[1] },
    { salary: 2300, tone: "negative", file: "03-hero-shader-negative", hue: (c: Rgb) => c[0] > c[1] && c[2] > c[1] }
  ] as const
  for (const state of states) {
    const remaining = await setSalary(page, monthId, state.salary)
    await expect(hero).toHaveAttribute("data-tone", state.tone)
    // A live update eases the colours over several frames; for a picture that is the same on
    // every run, open the screen again so the shader starts directly with this month's colours.
    await page.waitForTimeout(700) // PGlite relaxed durability: let IndexedDB catch up first
    await page.reload()
    await expect(page.getByTestId("remaining")).toHaveText(colones(remaining))
    await expect(hero).toHaveAttribute("data-shader", "running", { timeout: 30_000 })
    if (state.tone === "negative") expect(remaining).toBeLessThan(0)
    await page.waitForTimeout(1500) // a few frames on the software GPU, then the still frame
    const bg = await backgroundUnderText(page)
    // Not blank: the canvas drew colours of this state, not the flat CSS green, and it varies.
    const avg = [0, 1, 2].map((i) => bg.whole.reduce((n, c) => n + c[i]!, 0) / bg.whole.length) as unknown as Rgb
    expect(state.hue(avg), `${state.tone}: average ${avg}`).toBe(true)
    const spread = Math.max(...bg.whole.map((c) => c[0] + c[1] + c[2])) - Math.min(...bg.whole.map((c) => c[0] + c[1] + c[2]))
    expect(spread, `${state.tone}: a gradient, not a flat fill`).toBeGreaterThan(6)
    // Text contrast over every sampled background pixel.
    expect(Math.min(...bg.amount), `${state.tone}: balance`).toBeGreaterThanOrEqual(4.5)
    expect(Math.min(...bg.label), `${state.tone}: balance label`).toBeGreaterThanOrEqual(4.5)
    await page.evaluate(() => window.scrollTo(0, 0))
    await shot(page, state.file, false)
  }
  expect(external, "no requests outside this origin (shaders telemetry is off)").toEqual([])
  expect(errors).toEqual([])
})

test("Quedarían shader pauses when the card is off-screen or the tab is hidden", async ({ page }) => {
  await createDecember(page)
  const hero = page.getByTestId("hero")
  await expect(hero).toHaveAttribute("data-shader", "running", { timeout: 30_000 })
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(hero).toHaveAttribute("data-shader", "paused")
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(hero).toHaveAttribute("data-shader", "running")
  // Tab hidden (the page sees visibilityState "hidden" and the visibilitychange event).
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect(hero).toHaveAttribute("data-shader", "paused")
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect(hero).toHaveAttribute("data-shader", "running")
})

test("closing effect: plays once over the card after the close is saved, then goes away", async ({ page }) => {
  const errors = collectErrors(page)
  const monthId = await createDecember(page)
  await page.getByTestId("close-action").click()
  await page.getByRole("button", { name: "Sí, cerrar mes" }).click()
  // The close is written first; the effect runs on the Mes screen afterwards.
  await expect(page.getByTestId("close-effect")).toBeAttached()
  await expect(page).toHaveURL(/efecto=cierre/)
  const [m] = await localSql<{ closed: boolean }>(page, "select closed_at is not null as closed from public.months where id = $1", [monthId])
  expect(m!.closed).toBe(true)
  await expect(page.getByTestId("closed-month")).toBeVisible()
  // About 1.5 s later it is gone and the address no longer asks for it (a reload won't replay it).
  await expect(page.getByTestId("close-effect")).toHaveCount(0, { timeout: 8_000 })
  await expect(page).not.toHaveURL(/efecto/)
  expect(errors).toEqual([])
})
