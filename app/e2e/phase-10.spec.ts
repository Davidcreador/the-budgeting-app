// Phase 10 e2e: "Asistente", the finance agent. Production build, LocalBackend; the Claude API
// is a scripted server (e2e/fake-assistant.ts), everything else is real: the agent's tools run
// the same Backend methods as the screens, against the in-browser database.
// Screenshots: docs/evidence/phase-10/.
import { collectErrors, createDecember, expect, localSql, shotIn, test } from "./fixtures.ts"
import { fakeAssistant, resultsOf, say, use } from "./fake-assistant.ts"

const shot = shotIn("phase-10")

test("without the assistant function the screen says it is not connected", async ({ page }) => {
  const errors = collectErrors(page)
  await createDecember(page)
  await page.getByTestId("tab-assistant").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Asistente")
  await expect(page.getByTestId("chat-suggestion")).toHaveCount(3)
  await shot(page, "01-empty", false)
  await page.getByTestId("chat-suggestion").first().click()
  await expect(page.getByTestId("chat-error")).toContainText("todavía no está conectado")
  await expect(page.getByTestId("chat-user")).toHaveText("¿Cómo vamos este mes?")
  expect(errors).toEqual([])
})

test("a question is answered from the app's own numbers; a change waits for Aprobar, then is in the month and the history", async ({ page }) => {
  const errors = collectErrors(page)
  const assistant = await fakeAssistant(page)
  const monthId = await createDecember(page)
  await page.getByTestId("tab-assistant").click()

  // A question: the model asks for the overview, gets the real one, answers.
  assistant.script.push(
    (request) => {
      expect(request.model).toBe("claude-opus-5-5")
      expect(request.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["get_overview", "add_expense", "undo_change", "remember"]))
      expect(JSON.stringify(request.messages[0])).toContain("David")
      return [use("t1", "get_overview", {})]
    },
    (request) => {
      const overview = resultsOf(request).t1 ?? ""
      expect(overview).toContain(monthId)
      expect(overview).toContain("Diciembre 2026")
      return [say("En **Diciembre 2026** van bien: todavía no han pagado nada y el plan cierra.\nLa quincena del 30 es la más cargada.")]
    }
  )
  await page.getByTestId("chat-input").fill("¿Cómo vamos este mes?")
  await page.getByTestId("chat-send").click()
  await expect(page.getByTestId("chat-assistant")).toContainText("van bien")
  await expect(page.getByTestId("chat-assistant").locator("strong")).toHaveText("Diciembre 2026")
  await expect(page.getByTestId("chat-looked")).toContainText("Consultó:")
  await expect(page.getByTestId("chat-busy")).toHaveCount(0)
  await shot(page, "02-answer", false)

  // A change: nothing is written until "Aprobar".
  const count = async () => (await localSql<{ n: number }>(page, "select count(*)::int n from public.expenses"))[0]!.n
  const before = await count()
  assistant.script.push(() => [
    say("Agrego las clases en la quincena del 15."),
    use("t2", "add_expense", { month_id: monthId, slot: 15, name: "Clases de natación", amount_crc: 25000 })
  ])
  await page.getByTestId("chat-input").fill("Agregue las clases de natación, 25 mil, en la del 15")
  await page.getByTestId("chat-send").click()
  const proposal = page.getByTestId("chat-proposal")
  await expect(proposal).toContainText("Agregar el gasto «Clases de natación» por ₡25.000 en Diciembre 2026, quincena del 15.")
  expect(await count()).toBe(before)
  await shot(page, "03-proposal", false)

  assistant.script.push((request) => {
    expect(resultsOf(request).t2).toContain("expense_id")
    return [say("Listo, quedó agregado.")]
  })
  await page.getByTestId("chat-approve").click()
  await expect(page.getByTestId("chat-change")).toHaveAttribute("data-outcome", "done")
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Listo, quedó agregado.")
  await expect(proposal).toHaveCount(0)
  expect(await localSql(page, "select amount_crc::int amount from public.expenses where name = 'Clases de natación'")).toEqual([{ amount: 25000 }])
  await shot(page, "04-done", false)

  // The same row is on the month screen and in the history, like one added by hand.
  await page.getByTestId("tab-month").click()
  await expect(page.getByRole("main")).toContainText("Clases de natación")
  await page.getByTestId("tab-history").click()
  await expect(page.getByRole("main")).toContainText("Clases de natación")

  // "Rechazar" writes nothing and tells the model so.
  await page.getByTestId("tab-assistant").click()
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Listo, quedó agregado.")
  assistant.script.push(() => [use("t3", "add_expense", { month_id: monthId, slot: 30, name: "Cine", amount_crc: 9000 })])
  await page.getByTestId("chat-input").fill("y el cine")
  await page.getByTestId("chat-send").click()
  await expect(proposal).toContainText("«Cine»")
  assistant.script.push((request) => {
    expect(resultsOf(request).t3).not.toContain("expense_id")
    return [say("De acuerdo, no lo agrego.")]
  })
  await page.getByTestId("chat-reject").click()
  await expect(page.getByTestId("chat-change").last()).toHaveAttribute("data-outcome", "rejected")
  expect(await localSql(page, "select 1 from public.expenses where name = 'Cine'")).toEqual([])

  expect(assistant.failures).toEqual([])
  expect(errors).toEqual([])
})

test("Ajustes: what it remembers, the monthly limit, and applying changes without asking", async ({ page }) => {
  const errors = collectErrors(page)
  const assistant = await fakeAssistant(page)
  const monthId = await createDecember(page)
  await page.getByTestId("tab-assistant").click()

  // The model saves a fact: no approval needed, and it is in the next request's context.
  assistant.script.push(
    () => [use("m1", "remember", { fact: "El aguinaldo se usa primero para el marchamo." })],
    () => [say("Anotado.")]
  )
  await page.getByTestId("chat-input").fill("El aguinaldo siempre va primero al marchamo")
  await page.getByTestId("chat-send").click()
  await expect(page.getByTestId("chat-assistant")).toHaveText("Anotado.")

  await page.getByTestId("chat-settings").click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ajustes")
  await expect(page.getByTestId("assistant-memory-row")).toHaveText(/El aguinaldo se usa primero para el marchamo\./)
  await expect(page.getByTestId("assistant-spent")).toHaveText("$0.00 de $15.00")
  await shot(page, "05-settings")

  // The limit.
  await page.getByRole("textbox", { name: "Límite mensual (US$)" }).fill("900")
  await page.getByTestId("assistant-save-cap").click()
  await expect(page.getByText("Escriba un monto entre 0 y 500 dólares.")).toBeVisible()
  await page.getByRole("textbox", { name: "Límite mensual (US$)" }).fill("20")
  await page.getByTestId("assistant-save-cap").click()
  await expect(page.getByTestId("assistant-spent")).toHaveText("$0.00 de $20.00")

  // Without asking: the change is made at once.
  await page.getByRole("switch", { name: "Aplicar cambios sin preguntar" }).click()
  await expect.poll(async () => (await localSql<{ a: boolean }>(page, "select auto_apply a from public.assistant_settings"))[0]?.a).toBe(true)
  await page.goBack()
  await expect(page.getByTestId("chat-assistant")).toHaveText("Anotado.")
  assistant.script.push(
    (request) => {
      expect(JSON.stringify(request.messages)).toContain("El aguinaldo se usa primero para el marchamo.")
      return [use("w1", "add_expense", { month_id: monthId, slot: 30, name: "Marchamo", amount_crc: 180000 })]
    },
    () => [say("Agregado.")]
  )
  await page.getByTestId("chat-input").fill("Agregue el marchamo, 180 mil, en la del 30")
  await page.getByTestId("chat-send").click()
  await expect(page.getByTestId("chat-assistant").last()).toHaveText("Agregado.")
  await expect(page.getByTestId("chat-proposal")).toHaveCount(0)
  expect(await localSql(page, "select amount_crc::int amount from public.expenses where name = 'Marchamo'")).toEqual([{ amount: 180000 }])

  // Forgetting, and a new conversation.
  await page.getByTestId("chat-settings").click()
  await page.getByRole("button", { name: /^Olvidar: / }).click()
  await expect(page.getByTestId("assistant-memory-empty")).toBeVisible()
  await page.goBack()
  await page.getByTestId("chat-new").click()
  await expect(page.getByTestId("chat-empty")).toBeVisible()

  expect(assistant.failures).toEqual([])
  expect(errors).toEqual([])
})
