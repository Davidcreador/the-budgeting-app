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
  await page.getByTestId("tab-more").click()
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

/** Stand-ins for the browser's speech: the test says what was "heard" and sees what was "read aloud". */
const fakeSpeech = (page: import("@playwright/test").Page) =>
  page.addInitScript(() => {
    interface FakeRecognition { onresult: ((e: unknown) => void) | null; onend: (() => void) | null }
    const voice = {
      started: 0,
      spoken: [] as Array<string>,
      current: null as FakeRecognition | null,
      reading: [] as Array<{ onend: (() => void) | null }>,
      hear(text: string) {
        this.current?.onresult?.({ results: [[{ transcript: text }]] })
        this.current?.onend?.()
      },
      nothing() {
        this.current?.onend?.()
      },
      doneReading() {
        const all = this.reading
        this.reading = []
        for (const u of all) u.onend?.()
      }
    }
    class Recognition {
      onresult = null
      onerror = null
      onend: (() => void) | null = null
      start() {
        voice.current = this
        voice.started++
      }
      stop() {
        this.onend?.()
      }
      abort() {}
    }
    Object.assign(window, { __voice: voice, SpeechRecognition: Recognition })
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [],
        cancel: () => voice.doneReading(),
        speak: (u: { text: string; onend: (() => void) | null }) => {
          if (u.text.trim() === "") return
          voice.spoken.push(u.text)
          voice.reading.push(u)
        }
      }
    })
  })

type Voice = { started: number; spoken: Array<string>; hear(text: string): void; nothing(): void; doneReading(): void }
const voice = <R>(page: import("@playwright/test").Page, fn: (v: Voice, arg: string) => R, arg = "") =>
  page.evaluate(([f, a]) => (new Function("v", "a", `return (${f})(v, a)`))((window as unknown as { __voice: Voice }).__voice, a), [fn.toString(), arg] as const) as Promise<R>

test("voice: it listens, answers aloud and listens again; a spoken «sí» approves a change; silence stops it", async ({ page }) => {
  const errors = collectErrors(page)
  await fakeSpeech(page)
  const assistant = await fakeAssistant(page)
  const monthId = await createDecember(page)
  await page.getByTestId("tab-assistant").click()

  await page.getByTestId("chat-voice").click()
  const panel = page.getByTestId("voice-panel")
  await expect(panel).toHaveAttribute("data-voice", "listening")
  await shot(page, "06-voice-listening", false)

  // A question said aloud: sent as a message, answered on screen and read aloud without the marks.
  assistant.script.push(
    () => [use("v1", "get_overview", {})],
    () => [say("En **Diciembre 2026** les quedarían ₡120.000.\n- La quincena del 30 es la más cargada.")]
  )
  await voice(page, (v, text) => v.hear(text), "cómo vamos este mes")
  await expect(page.getByTestId("chat-user")).toHaveText("cómo vamos este mes")
  await expect(panel).toHaveAttribute("data-voice", "speaking")
  await expect(page.getByTestId("chat-assistant").locator("li")).toHaveText("La quincena del 30 es la más cargada.")
  expect((await voice(page, (v) => v.spoken)).join(" ")).toBe("En Diciembre 2026 les quedarían 120000 colones. La quincena del 30 es la más cargada.")
  await shot(page, "07-voice-answering", false)

  // When the reading ends it listens again, by itself.
  await voice(page, (v) => v.doneReading())
  await expect(panel).toHaveAttribute("data-voice", "listening")
  expect(await voice(page, (v) => v.started)).toBe(2)

  // A change asked aloud is proposed aloud, and a spoken "sí" approves it.
  assistant.script.push(() => [use("v2", "add_expense", { month_id: monthId, slot: 30, name: "Cine", amount_crc: 9000 })])
  await voice(page, (v, text) => v.hear(text), "agregue el cine nueve mil en la del treinta")
  await expect(page.getByTestId("chat-proposal")).toContainText("«Cine»")
  expect((await voice(page, (v) => v.spoken)).join(" ")).toContain("Propongo este cambio: Agregar el gasto Cine por 9000 colones en Diciembre 2026, quincena del 30. ¿Lo aprueba?")
  expect(await localSql(page, "select 1 from public.expenses where name = 'Cine'")).toEqual([])
  await voice(page, (v) => v.doneReading())
  await expect(panel).toHaveAttribute("data-voice", "listening")
  assistant.script.push((request) => {
    expect(resultsOf(request).v2).toContain("expense_id")
    return [say("Listo.")]
  })
  await voice(page, (v, text) => v.hear(text), "Sí, dale")
  await expect(page.getByTestId("chat-change")).toHaveAttribute("data-outcome", "done")
  expect(await localSql(page, "select amount_crc::int amount from public.expenses where name = 'Cine'")).toEqual([{ amount: 9000 }])
  // "Sí, dale" answered the proposal: it is not a message of its own.
  await expect(page.getByTestId("chat-user")).toHaveCount(2)

  // "Interrumpir" stops the reading and listens; nothing said twice in a row ends the conversation.
  await expect(panel).toHaveAttribute("data-voice", "speaking")
  await page.getByTestId("voice-interrupt").click()
  await expect(panel).toHaveAttribute("data-voice", "listening")
  await expect.poll(() => voice(page, (v) => v.started)).toBe(4)
  await voice(page, (v) => v.nothing())
  await expect.poll(() => voice(page, (v) => v.started)).toBe(5)
  await expect(panel).toHaveAttribute("data-voice", "listening")
  await voice(page, (v) => v.nothing())
  await expect(panel).toHaveCount(0)
  await expect(page.getByTestId("voice-note")).toContainText("No escuché nada")
  await expect(page.getByTestId("chat-input")).toBeVisible()

  // "Terminar" goes back to writing.
  await page.getByTestId("chat-voice").click()
  await expect(panel).toBeVisible()
  await page.getByTestId("voice-stop").click()
  await expect(panel).toHaveCount(0)

  expect(assistant.failures).toEqual([])
  expect(errors).toEqual([])
})
