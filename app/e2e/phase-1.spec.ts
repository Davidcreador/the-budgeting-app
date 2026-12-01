// Phase 1 e2e: the foundation, against the production build with LocalBackend.
// Screenshots go to docs/evidence/phase-1/ (listed in docs/evidence/README.md).
import { collectErrors, colones, createMonth, expect, shot, signInAs, sqlTruth, test } from "./fixtures.ts"

test("app boots and shows the local sign-in with David and Pau", async ({ page }) => {
  const errors = collectErrors(page)
  await page.goto("./?local=1")
  await expect(page.getByRole("heading", { name: "Presupuesto" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "¿Quién es?" })).toBeVisible()
  await expect(page.getByTestId("sign-in-David")).toBeVisible()
  await expect(page.getByTestId("sign-in-Pau")).toBeVisible()
  await expect(page).toHaveTitle(/Entrar/)
  await shot(page, "01-sign-in-local", false)
  expect(errors).toEqual([])
})

test("local sign-in as David shows the empty state leading to Nuevo mes", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  await expect(page.getByTestId("empty-state")).toContainText("Todavía no hay ningún mes")
  await shot(page, "02-empty-state")
  await page.getByTestId("empty-state").getByRole("link", { name: "Nuevo mes" }).click()
  await expect(page).toHaveURL(/#\/nuevo-mes$/)
  expect(errors).toEqual([])
})

test("Nuevo mes creates Diciembre 2026 (3975 × 436) and the Mes screen shows the SQL totals", async ({ page }) => {
  const errors = collectErrors(page)
  const truth = await sqlTruth({ periodStart: "2026-12-01", salary: 3975, rate: 436 })
  expect(truth.salaryCrc).toBe(1_733_100)

  await signInAs(page, "David")
  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  // Preview comes from the database rule salary_crc().
  await expect(page.getByTestId("salary-preview")).toHaveText("₡1.733.100")
  await expect(page.getByLabel("Pago del 30")).toHaveValue("2026-11-30")
  await expect(page.getByLabel("Pago del 15")).toHaveValue("2026-12-15")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nuevo mes")
  await expect(page.getByText("Diciembre 2026", { exact: true })).toBeVisible()
  await shot(page, "03-new-month-form")

  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page).toHaveURL(/#\/mes\/[0-9a-f-]{36}$/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("salary")).toHaveText("₡1.733.100")
  await expect(page.getByTestId("total-expenses")).toHaveText(colones(truth.totalExpensesSalary))
  await expect(page.getByTestId("remaining")).toHaveText(colones(truth.remaining))
  for (const split of truth.splits) {
    const section = page.getByTestId(`split-${split.slot}`)
    await expect(section.getByTestId("split-total")).toHaveText(colones(split.totalPlanned))
    await expect(section.getByTestId("split-left")).toHaveText(colones(split.leftToPay))
  }
  await expect(page.getByTestId("split-30").getByTestId("expense-row")).toHaveCount(9)
  await expect(page.getByTestId("split-15").getByTestId("expense-row")).toHaveCount(3)
  await expect(page.getByTestId("split-30").getByRole("heading")).toHaveText("30 noviembre")
  await expect(page.getByTestId("split-15").getByRole("heading")).toHaveText("15 diciembre")
  await expect(page.getByTestId("rate-line")).toContainText("$3.975 × ₡436 (BAC, plan)")
  await expect(page.getByTestId("rate-line")).toContainText("Tipo de cambio real: pendiente")
  await expect(page.getByTestId("history-card")).toContainText("15 cambios")
  await expect(page.getByTestId("history-card")).toContainText("por David")
  await expect(page.getByTestId("extra-available")).toHaveText("₡0")
  await shot(page, "04-month-diciembre-2026")

  // The home route shows the latest month too, and survives a reload (IndexedDB).
  await page.goto("./?local=1#/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("remaining")).toHaveText(colones(truth.remaining))
  expect(errors).toEqual([])
})

test("Nuevo mes: excluding a base expense leaves it out of the month", async ({ page }) => {
  await signInAs(page, "David")
  await createMonth(page, { month: "2027-01", salary: "3975", rate: "440,5" })
  await expect(page.getByTestId("salary-preview")).toHaveText("₡1.750.988")
  await page.getByTestId("base-checklist").getByRole("checkbox", { name: /Hanna/ }).uncheck()
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  await expect(page.getByTestId("split-30").getByTestId("expense-row")).toHaveCount(8)
  await expect(page.getByTestId("split-30")).not.toContainText("Hanna")
})

test("Nuevo mes validates salary and rate before creating", async ({ page }) => {
  await signInAs(page, "David")
  await page.getByTestId("empty-state").getByRole("link", { name: "Nuevo mes" }).click()
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByText("Escriba el salario en dólares.")).toBeVisible()
  await expect(page.getByText("Escriba el tipo de cambio de compra del BAC.")).toBeVisible()
  await expect(page.getByLabel("Salario (USD)")).toHaveAttribute("aria-invalid", "true")
  await expect(page.getByText("Revise los campos marcados arriba.")).toBeVisible()
  await shot(page, "05-new-month-validation")
  await expect(page).toHaveURL(/#\/nuevo-mes$/)
})

test("switching to Pau keeps the data and records who did what", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")
  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")

  await page.getByRole("button", { name: "Cambiar a Pau" }).click()
  await expect(page.getByTestId("current-user")).toHaveText("Pau")
  await expect(page.getByRole("button", { name: "Cambiar a David" })).toBeVisible()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("history-card")).toContainText("por David")
  await shot(page, "06-switched-to-pau", false)

  // Pau creates the next month: history of that month names Pau.
  await createMonth(page, { month: "2027-01", salary: "3975", rate: "436" })
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  await expect(page.getByTestId("history-card")).toContainText("por Pau")

  await page.getByRole("button", { name: "Salir" }).click()
  await expect(page.getByRole("heading", { name: "¿Quién es?" })).toBeVisible()
  expect(errors).toEqual([])
})

test("buttons for screens not built yet lead to labelled placeholders", async ({ page }) => {
  await signInAs(page, "David")
  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  const monthUrl = page.url()

  const cases: ReadonlyArray<readonly [() => Promise<void>, string]> = [
    [() => page.getByTestId("history-card").click(), "Historial del mes"],
    [() => page.getByTestId("split-30").getByRole("link", { name: "Agregar gasto" }).click(), "Agregar gasto"],
    [() => page.getByRole("link", { name: /^Hanna/ }).click(), "Editar gasto"],
    [() => page.getByRole("link", { name: "Agregar extra" }).click(), "Agregar extra"],
    [() => page.getByRole("link", { name: "Cerrar mes" }).click(), "Cerrar mes"]
  ]
  for (const [open, title] of cases) {
    await open()
    await expect(page.getByTestId("placeholder")).toBeVisible()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title)
    await expect(page.getByText("En construcción")).toBeVisible()
    if (title === "Historial del mes") await shot(page, "07-placeholder-historial", false)
    await page.getByRole("link", { name: "Volver al mes" }).click()
    await expect(page).toHaveURL(monthUrl)
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  }
  await page.goto("./?local=1#/no-existe")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Página no encontrada")
})

test("PWA: manifest, icons and service worker are served; the shell opens offline", async ({ page, request }) => {
  const manifest = await (await request.get("./manifest.webmanifest")).json()
  expect(manifest).toMatchObject({
    name: "Presupuesto",
    lang: "es-CR",
    display: "standalone",
    theme_color: "#0E6B50",
    background_color: "#F4F5F2"
  })
  for (const icon of manifest.icons as Array<{ src: string }>) {
    expect((await request.get(`./${icon.src}`)).status(), icon.src).toBe(200)
  }
  expect((await request.get("./sw.js")).status()).toBe(200)

  await page.goto("./?local=1")
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "./manifest.webmanifest")
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)
  expect(scope).toBe("http://localhost:4173/")

  // Under the worker's control, load once (caches the local database code), then go offline.
  await page.reload()
  await page.getByTestId("sign-in-David").click()
  await expect(page.getByTestId("empty-state")).toBeVisible()
  await page.context().setOffline(true)
  await page.reload()
  await expect(page.getByTestId("empty-state")).toBeVisible()
  await expect(page.getByTestId("current-user")).toHaveText("David")
  await shot(page, "08-offline-shell", false)
  await page.context().setOffline(false)
})

test("Instalar card: shows the browser prompt path or short instructions", async ({ page }) => {
  await signInAs(page, "David")
  const card = page.getByTestId("install-card")
  await expect(card).toContainText("Instalar en el teléfono")
  // Headless Chrome on a local server fires no beforeinstallprompt, so the card shows steps.
  await card.getByRole("button", { name: "Instalar" }).click()
  await expect(page.getByTestId("install-steps")).toContainText("Agregar a inicio")
})

test("desktop width keeps one readable column", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await signInAs(page, "David")
  await createMonth(page, { month: "2026-12", salary: "3975", rate: "436" })
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  const box = await page.getByTestId("hero").boundingBox()
  expect(box!.width).toBeLessThanOrEqual(560)
  await shot(page, "09-desktop-month", false)
})
