// Phase 5 on the SUPABASE build (dist-e2e-supabase, VITE_SUPABASE_URL = a fake project) with
// the fake Supabase API of e2e/fake-supabase.ts answering every request. What this proves:
// SupabaseBackend + the sign-in screens + the offline cache in a real browser against
// Supabase-shaped HTTP (GoTrue / PostgREST request and response formats as supabase-js sends
// and parses them), with rows taken from the real SQL views. What it does NOT prove: the real
// Supabase project (emails, tokens, RLS through PostgREST, Realtime). See docs/SETUP.md.
import AxeBuilder from "@axe-core/playwright"
import type { Page } from "@playwright/test"
import { collectErrors, colones, expect, shotIn, test } from "./fixtures.ts"
import { DAVID, FAKE_PASSWORD, type FakeSupabase, fakeJwt, installFakeSupabase, loadFakeData } from "./fake-supabase.ts"

const shot = shotIn("phase-5")
let data: Awaited<ReturnType<typeof loadFakeData>>

test.beforeAll(async () => {
  data = await loadFakeData()
})

const axeViolations = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => v.id)

/** The email way in ("Primera vez u olvidé la contraseña"), from the password step or the email step. */
const requestCode = async (page: Page, email: string) => {
  // Wait for the sign-in screen itself before asking which step it shows.
  await expect(page.getByTestId("password-step").or(page.getByTestId("email-step")).or(page.getByTestId("code-step"))).toBeVisible()
  const useEmail = page.getByTestId("use-email")
  if (await useEmail.isVisible()) await useEmail.click()
  await page.getByRole("textbox", { name: "Correo", exact: true }).fill(email)
  await page.getByRole("button", { name: "Enviar enlace" }).click()
}

const signIn = async (page: Page) => {
  await page.goto("./")
  await requestCode(page, DAVID.email)
  await page.getByRole("textbox", { name: "Código de 6 dígitos" }).fill("123456")
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
}

test("sign-in (fake Supabase API): email, neutral 'sent' screen, 6-digit code, errors, session restore on reload, sign-out", async ({ page }) => {
  const errors = collectErrors(page)
  const fake = await installFakeSupabase(page, data)
  await page.goto("./")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Presupuesto")
  // The first screen is email + password; the email way is one tap away.
  await expect(page.getByTestId("password-step")).toBeVisible()
  await page.getByTestId("use-email").click()
  await expect(page.getByRole("button", { name: "Enviar enlace" })).toBeVisible()
  expect(await axeViolations(page)).toEqual([])
  await shot(page, "10-sign-in-email", false)

  // Not an address: said next to the field, nothing sent.
  await requestCode(page, "david@")
  await expect(page.getByText("Escriba un correo válido, por ejemplo nombre@correo.com.")).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Correo", exact: true })).toHaveAttribute("aria-invalid", "true")
  expect(fake.requests.filter((r) => r.includes("/auth/v1/otp"))).toEqual([])

  // Rate limited (429).
  await requestCode(page, "rapido@example.test")
  await expect(page.getByTestId("sign-in-error")).toHaveText(
    "Se pidieron demasiados correos seguidos. Espere unos minutos y vuelva a intentarlo."
  )
  await shot(page, "11-sign-in-rate-limited", false)

  // An address that may not sign in gets exactly the same screen as one that may.
  await requestCode(page, "nadie@example.test")
  const sent = page.getByTestId("sent-notice")
  await expect(sent).toHaveText(/^Si nadie@example\.test tiene acceso, le llegó un correo con un enlace y un código de 6 dígitos\./)
  const refusedText = (await sent.textContent())!.replace("nadie@example.test", "<correo>")
  await page.getByRole("button", { name: "Usar otro correo" }).click()
  await requestCode(page, DAVID.email)
  await expect(sent).toBeVisible()
  expect((await sent.textContent())!.replace(DAVID.email, "<correo>")).toBe(refusedText)
  expect(await axeViolations(page)).toEqual([])
  await shot(page, "12-sign-in-code", false)

  // Wrong / expired code (GoTrue answers otp_expired for both).
  await page.getByRole("textbox", { name: "Código de 6 dígitos" }).fill("12345")
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByText("El código tiene 6 dígitos.")).toBeVisible()
  await page.getByRole("textbox", { name: "Código de 6 dígitos" }).fill("000000")
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByTestId("sign-in-error")).toHaveText(/^El código no es correcto, o el código o el enlace ya venció/)
  await shot(page, "13-sign-in-expired-code", false)

  // The right code: signed in, the month from the (fake) API with the SQL's own numbers.
  await page.getByRole("textbox", { name: "Código de 6 dígitos" }).fill("123456")
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  const summary = data.month_summary[0]!
  await expect(page.getByTestId("remaining")).toHaveText(colones(Number(summary.remaining)))
  await expect(page.getByTestId("current-user")).toHaveText("David")
  await expect(page.getByTestId("account-bar")).not.toContainText("Modo local")

  // Reload: the session is restored from the device (no sign-in screen).
  await page.reload()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("current-user")).toHaveText("David")
  await shot(page, "14-supabase-month-after-reload", false)

  // Sign out: back to the sign-in screen; a reload stays signed out.
  await page.getByRole("button", { name: "Salir" }).click()
  await expect(page.getByTestId("password-step")).toBeVisible()
  await expect.poll(() => fake.requests).toContain("POST /auth/v1/logout")
  await page.reload()
  await expect(page.getByTestId("password-step")).toBeVisible()
  expect(errors).toEqual([])
})

test("an expired magic link opens the sign-in screen with a clear notice and a clean address", async ({ page }) => {
  await installFakeSupabase(page, data)
  await page.goto("./#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired")
  await expect(page.getByTestId("auth-notice")).toHaveText(
    "El enlace venció o ya se usó. Pida uno nuevo abajo, o use el código de 6 dígitos del correo más reciente."
  )
  await expect(page.getByRole("button", { name: "Enviar enlace" })).toBeVisible()
  expect(new URL(page.url()).hash).toBe("#/")
  await shot(page, "15-sign-in-expired-link", false)
})

test("offline (network failure simulated): the last loaded month opens read-only with 'Sin conexión · datos de …' and writes are refused, never queued", async ({ page }) => {
  const errors = collectErrors(page)
  const fake: FakeSupabase = await installFakeSupabase(page, data)
  // Online: sign in and load the month once (saved in IndexedDB), with the service worker in control.
  await page.goto("./")
  await page.evaluate(async () => navigator.serviceWorker.ready)
  await signIn(page)
  const remaining = colones(Number(data.month_summary[0]!.remaining))
  await expect(page.getByTestId("remaining")).toHaveText(remaining)
  await expect(page.getByTestId("offline-banner")).toHaveCount(0)
  await page.waitForTimeout(300)

  // The network goes away (browser offline + every request to the project refused) and the
  // app is opened again from the home screen.
  fake.networkDown = true
  await page.context().setOffline(true)
  await page.reload()
  const banner = page.getByTestId("offline-banner")
  await expect(banner).toContainText("Sin conexión · datos de 3:41 p. m.")
  await expect(banner).toContainText("Solo lectura: para guardar cambios hace falta conexión.")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("remaining")).toHaveText(remaining)
  await expect(page.getByTestId("current-user")).toHaveText("David")

  // Read-only: no paid toggles, no add links, no notes, no close; the reason is on screen.
  const toggles = page.getByTestId("toggle-paid")
  expect(await toggles.count()).toBeGreaterThan(0)
  for (const toggle of await toggles.all()) await expect(toggle).toBeDisabled()
  await expect(page.getByRole("link", { name: "Agregar gasto" })).toHaveCount(0)
  await expect(page.getByTestId("real-rate-action")).toHaveCount(0)
  // The month's notes, from the saved copy: readable, nothing to press.
  await expect(page.getByTestId("notes-board").getByTestId("note-body")).toHaveText("Aguinaldo llega el 20")
  await expect(page.getByTestId("notes-locked")).toHaveText("Sin conexión: las notas se pueden leer, pero no cambiar.")
  await expect(page.getByTestId("notes-board").getByRole("button")).toHaveCount(0)
  await expect(page.getByTestId("notes-board").getByRole("link", { name: /Nueva nota/ })).toHaveCount(0)
  await expect(page.getByTestId("close-action")).toHaveCount(0)
  await expect(page.getByTestId("close-section")).toContainText("Sin conexión")
  expect(await axeViolations(page)).toEqual([])
  await shot(page, "16-offline-month", false)

  // A write reached by its address (Agregar gasto) is refused with the reason; nothing is sent.
  const monthId = String(data.month_summary[0]!.month_id)
  await page.goto(`./#/mes/${monthId}/agregar?slot=30`)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Agregar gasto")
  await page.getByLabel("Concepto").fill("Pan")
  await page.getByLabel("Monto (₡)").fill("3000")
  await page.getByRole("button", { name: /Guardar/ }).click()
  await expect(page.getByRole("alert").filter({ hasText: "Sin conexión: está viendo los datos guardados" })).toBeVisible()
  await shot(page, "17-offline-write-refused")
  expect(fake.writes).toEqual([])

  // Back online: the banner goes on the next read.
  fake.networkDown = false
  await page.context().setOffline(false)
  await page.goto(`./#/mes/${monthId}`)
  await page.reload()
  await expect(page.getByTestId("remaining")).toHaveText(remaining)
  await expect(page.getByTestId("offline-banner")).toHaveCount(0)
  expect(errors).toEqual([])
})

test("invite link (fake Supabase API): the session in the address signs in, the address is cleaned, a bad one falls back to sign-in", async ({ page }) => {
  const errors = collectErrors(page)
  const fake = await installFakeSupabase(page, data)
  // The shape Supabase's invite email redirects to (implicit flow: the session after "#").
  await page.goto(`./#access_token=${fakeJwt(DAVID.id)}&expires_in=3600&refresh_token=fake-refresh&token_type=bearer&type=invite`)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("current-user")).toHaveText("David")
  expect(page.url()).not.toContain("access_token")
  expect(fake.requests.some((r) => r.includes("/auth/v1/user"))).toBe(true)

  // The session was stored: a reload stays signed in.
  await page.reload()
  await expect(page.getByTestId("current-user")).toHaveText("David")

  // A token that is not one: the sign-in screen, not "Página no encontrada".
  await page.getByRole("button", { name: "Salir" }).click()
  await expect(page.getByTestId("password-step")).toBeVisible()
  await page.goto("about:blank")
  await page.goto("./#access_token=nope&refresh_token=nope&type=invite")
  await expect(page.getByTestId("password-step")).toBeVisible()
  expect(page.url()).toMatch(/#\/$/)
  expect(errors).toEqual([])
})

test("password sign-in (fake Supabase API): wrong password, right one, session kept on reload, no email needed", async ({ page }) => {
  const errors = collectErrors(page)
  const fake = await installFakeSupabase(page, data)
  await page.goto("./")
  const email = page.getByRole("textbox", { name: "Correo", exact: true })
  const password = page.getByLabel("Contraseña", { exact: true })
  await expect(password).toHaveAttribute("autocomplete", "current-password")
  await expect(email).toHaveAttribute("autocomplete", "username")
  expect(await axeViolations(page)).toEqual([])
  await shot(page, "18-sign-in-password", false)

  // Nothing is sent until both fields are filled.
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByText("Escriba un correo válido, por ejemplo nombre@correo.com.")).toBeVisible()
  await email.fill(DAVID.email)
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByText("Escriba su contraseña.")).toBeVisible()
  expect(fake.requests.filter((r) => r.includes("/auth/v1/token"))).toEqual([])

  // A wrong password and an address without access read the same.
  await password.fill("no es esta")
  await page.getByRole("button", { name: "Entrar" }).click()
  const wrong = page.getByTestId("sign-in-error")
  await expect(wrong).toHaveText(/^El correo o la contraseña no son correctos\./)
  const wrongText = await wrong.textContent()
  await email.fill("nadie@example.test")
  await password.fill(FAKE_PASSWORD)
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(wrong).toHaveText(wrongText!)

  // The right one: signed in, no email was asked for.
  await email.fill(DAVID.email)
  await password.fill(FAKE_PASSWORD)
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("current-user")).toHaveText("David")
  expect(fake.requests.filter((r) => r.includes("/auth/v1/otp"))).toEqual([])
  await expect(page.getByTestId("password-offer")).toHaveCount(0)

  // The session is kept by the device: reload, and a new visit, stay signed in.
  await page.reload()
  await expect(page.getByTestId("current-user")).toHaveText("David")
  await page.goto("about:blank")
  await page.goto("./")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  expect(errors).toEqual([])
})

test("signed in by email without a password: the app offers to create one, and it then works for sign-in", async ({ page }) => {
  const errors = collectErrors(page)
  const fake = await installFakeSupabase(page, data)
  fake.hasPassword = false
  await signIn(page)
  const offer = page.getByTestId("password-offer")
  await expect(offer).toContainText("Cree una contraseña")
  await offer.getByRole("link", { name: "Crear" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cuenta")
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Crear contraseña")
  await expect(page.getByTestId("account-email")).toHaveText(`Entra con ${DAVID.email}.`)
  const field = page.getByLabel("Contraseña nueva")
  await expect(field).toHaveAttribute("autocomplete", "new-password")

  // Too short: said next to the field, nothing sent.
  await field.fill("corta")
  await page.getByRole("button", { name: "Guardar contraseña" }).click()
  await expect(page.getByText("La contraseña debe tener al menos 8 caracteres.")).toBeVisible()
  expect(fake.requests.filter((r) => r === "PUT /auth/v1/user")).toEqual([])
  expect(await axeViolations(page)).toEqual([])
  await shot(page, "19-account-create-password", false)

  await field.fill("otra clave larga")
  await page.getByRole("button", { name: "Guardar contraseña" }).click()
  await expect(page.getByTestId("saved")).toContainText("Contraseña guardada")
  expect(fake.password).toBe("otra clave larga")
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Cambiar contraseña")

  // The offer is gone, and the new password signs in.
  await page.getByRole("link", { name: "Volver" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Diciembre 2026")
  await expect(offer).toHaveCount(0)
  await page.getByRole("button", { name: "Salir" }).click()
  await page.getByRole("textbox", { name: "Correo", exact: true }).fill(DAVID.email)
  await page.getByLabel("Contraseña", { exact: true }).fill("otra clave larga")
  await page.getByRole("button", { name: "Entrar" }).click()
  await expect(page.getByTestId("current-user")).toHaveText("David")
  expect(errors).toEqual([])
})
