// The month itself: "Nuevo mes" suggests the 1st and the 15th, and "Editar mes" can correct which
// month it is. The first test is what happened with the first real month.
import { collectErrors, createDecember, expect, localSql, shotIn, signInAs, test } from "./fixtures.ts"

const shot = shotIn("phase-12")

test("a month created as the wrong one is corrected in Editar mes, and the right one can then be created", async ({ page }) => {
  const errors = collectErrors(page)
  await signInAs(page, "David")

  // Created as January by mistake; the suggested dates are the 1st and the 15th of that month.
  await page.getByRole("link", { name: "Nuevo mes" }).first().click()
  await page.getByLabel("Mes", { exact: true }).fill("2027-01")
  await expect(page.getByLabel("Pago del 30")).toHaveValue("2027-01-01")
  await expect(page.getByLabel("Pago del 15")).toHaveValue("2027-01-15")
  await expect(page.getByText("Enero 2027: pagos el 1 enero y el 15 enero.")).toBeVisible()
  await page.getByLabel("Salario (USD)").fill("3975")
  await page.getByLabel("Tipo de cambio BAC").fill("436")
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  const remaining = await page.getByTestId("remaining").textContent()

  // Changing only the name says that the month is still another one.
  await page.getByRole("link", { name: "Editar mes" }).click()
  await expect(page.getByLabel("Mes", { exact: true })).toHaveValue("2027-01")
  await expect(page.getByText(/^El nombre dice/)).toHaveCount(0)
  await page.getByLabel("Nombre del mes").fill("Diciembre 2026")
  await expect(page.getByText(/^El nombre dice/)).toHaveText(
    "El nombre dice Diciembre 2026, pero el mes es Enero 2027. Si lo que está mal es el mes, cámbielo en \"Mes\"."
  )
  await shot(page, "01-name-of-another-month")

  await page.getByLabel("Mes", { exact: true }).fill("2026-12")
  await expect(page.getByText(/^El nombre dice/)).toHaveCount(0)
  await page.getByLabel("Pago del 30").fill("2026-12-01")
  await page.getByLabel("Pago del 15").fill("2026-12-15")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("split-30").getByRole("heading")).toHaveText("1 diciembre")
  await expect(page.getByTestId("remaining")).toHaveText(remaining!)
  expect(await localSql(page, "select label, period_start::text from public.months")).toEqual([
    { label: "Diciembre 2026", period_start: "2026-12-01" }
  ])

  // The Historial says it in words, with who.
  await page.getByTestId("history-card").click()
  const entry = page.getByTestId("history-entry").filter({ hasText: "Enero 2027" }).filter({ hasText: "David" }).first()
  await expect(entry).toContainText("Mes")
  await shot(page, "02-history")

  // January is free: it is the one suggested, with its own two dates.
  await page.goto("./?local=1#/nuevo-mes")
  await expect(page.getByLabel("Mes", { exact: true })).toHaveValue("2027-01")
  await expect(page.getByLabel("Pago del 30")).toHaveValue("2027-01-01")
  await expect(page.getByLabel("Pago del 15")).toHaveValue("2027-01-15")
  await page.getByLabel("Salario (USD)").fill("3975")
  await page.getByLabel("Tipo de cambio BAC").fill("440")
  await expect(page.getByTestId("salary-preview")).toHaveText("₡1.749.000")
  await shot(page, "03-new-month-first-and-fifteenth")
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")
  expect(errors).toEqual([])
})

test("Editar mes: choosing another month renames it, a name of one's own stays, and a month that exists is refused", async ({ page }) => {
  await createDecember(page)
  await page.goto("./?local=1#/nuevo-mes")
  await expect(page.getByLabel("Mes", { exact: true })).toHaveValue("2027-01")
  await page.getByLabel("Salario (USD)").fill("3975")
  await page.getByLabel("Tipo de cambio BAC").fill("436")
  await page.getByRole("button", { name: "Crear mes" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enero 2027")

  await page.getByRole("link", { name: "Editar mes" }).click()
  const month = page.getByLabel("Mes", { exact: true })
  const name = page.getByLabel("Nombre del mes")
  await expect(month).toHaveValue("2027-01")
  await month.fill("2026-12")
  await expect(name).toHaveValue("Diciembre 2026")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByText("Ese mes ya existe.")).toBeVisible()
  await shot(page, "04-month-already-exists")
  expect(await localSql(page, "select label, period_start::text from public.months order by period_start")).toEqual([
    { label: "Diciembre 2026", period_start: "2026-12-01" },
    { label: "Enero 2027", period_start: "2027-01-01" }
  ])

  await name.fill("Vacaciones")
  await month.fill("2027-02")
  await expect(name).toHaveValue("Vacaciones")
  await page.getByRole("button", { name: "Guardar cambios" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Vacaciones")
  expect(await localSql(page, "select label, period_start::text from public.months order by period_start desc limit 1")).toEqual([
    { label: "Vacaciones", period_start: "2027-02-01" }
  ])
})
