// The assistant's loop against the real database rules (LocalBackend on PGlite) with a
// scripted model: what it is sent, what runs at once, what waits for "Aprobar", and what the
// screen shows at each point.
import { BackendError } from "#domain/Budget"
import type { BackendShape } from "#backend/Backend"
import { makeLocalBackend, LOCAL_USERS, memoryKeyStore, openLocalDatabase } from "#backend/LocalBackend"
import { sqlSources } from "#backend/sql"
import type { PGlite } from "@electric-sql/pglite"
import { Effect, Exit } from "effect"
import { Reactivity } from "effect/reactivity"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type AssistantInput, runAssistant } from "./engine.ts"
import type { AssistantBlock, AssistantMessage, AssistantReply, AssistantRequest } from "./model.ts"
import { ASSISTANT_SYSTEM_PROMPT } from "./prompt.ts"
import { ASSISTANT_TOOLS } from "./tools.ts"
import { REJECTED_PREFIX, toView } from "./transcript.ts"

const [DAVID] = LOCAL_USERS

let template: PGlite
beforeAll(async () => {
  template = await openLocalDatabase({ sql: sqlSources })
}, 60_000)
afterAll(async () => {
  await template.close()
})

const run = <A>(effect: Effect.Effect<A, BackendError>) => Effect.runPromise(effect)

type Step = (request: AssistantRequest) => AssistantReply
const reply = (content: ReadonlyArray<unknown>, stop_reason = "end_turn"): AssistantReply =>
  ({ id: "msg", type: "message", role: "assistant", model: "scripted", content, stop_reason, stop_sequence: null, usage: {} }) as unknown as AssistantReply
const text = (t: string) => ({ type: "text", text: t })
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input })
const asks = (...calls: ReadonlyArray<unknown>) => reply(calls, "tool_use")

/** The tool results of the newest message of a request, by tool call id. */
const resultsOf = (request: AssistantRequest) => {
  const last = request.messages[request.messages.length - 1] as AssistantMessage
  const out: Record<string, { readonly error: boolean; readonly content: string }> = {}
  for (const b of last.content as ReadonlyArray<AssistantBlock>) {
    if (b.type === "tool_result") out[b.tool_use_id] = { error: b.is_error === true, content: String(b.content) }
  }
  return out
}

const setup = async () => {
  const db = (await template.clone()) as PGlite
  const local = await Effect.runPromise(
    makeLocalBackend(db, { sql: sqlSources, keyStore: memoryKeyStore() }).pipe(Effect.provide(Reactivity.layer))
  )
  const script: Array<Step> = []
  const requests: Array<AssistantRequest> = []
  const backend: BackendShape = {
    ...local,
    assistantComplete: (request) =>
      Effect.suspend(() => {
        // A snapshot: the loop keeps appending to the same list.
        requests.push({ ...request, messages: JSON.parse(JSON.stringify(request.messages)) })
        const step = script.shift()
        return step === undefined
          ? Effect.fail(new BackendError({ reason: "unknown", message: "the script ran out" }))
          : Effect.sync(() => step(requests[requests.length - 1] as AssistantRequest))
      })
  }
  await run(backend.signInAs(DAVID.id))
  const monthId = await run(backend.createMonthFromBase({
    label: "Diciembre 2026",
    periodStart: "2026-12-01",
    salaryUsd: 3975,
    exchangeRate: 436,
    rateDate: "2026-11-30",
    payDate30: "2026-11-30",
    payDate15: "2026-12-15",
    excludeBaseIds: []
  }))
  const go = (input: AssistantInput, maxSteps?: number) =>
    run(runAssistant(backend, input, { now: () => new Date("2026-12-16T15:00:00Z"), maxSteps }))
  const view = async () => {
    const c = await run(backend.getAssistantConversation)
    return toView(c.id, c.messages as ReadonlyArray<AssistantMessage>, c.descriptions)
  }
  const expenses = async () => (await run(backend.getMonthView(monthId))).expenses
  return { backend, script, requests, monthId, go, view, expenses }
}

describe("tool definitions", () => {
  it("are well formed: unique names, required fields declared, every change can say what it does", () => {
    const names = ASSISTANT_TOOLS.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
    for (const t of ASSISTANT_TOOLS) {
      expect(t.name).toMatch(/^[a-z_]{3,64}$/)
      expect(t.description.length).toBeGreaterThan(20)
      for (const key of t.required) expect(Object.keys(t.properties), `${t.name}.${key}`).toContain(key)
      expect(t.label.length).toBeGreaterThan(2)
    }
  })
})

describe("a question", () => {
  it("looks things up at once, sends the results back and stores the answer", async () => {
    const t = await setup()
    t.script.push(
      () => asks(text("Voy a revisar."), use("a", "get_overview", {})),
      (request) => {
        const overview = JSON.parse(resultsOf(request).a?.content ?? "{}")
        return asks(use("b", "get_month", { month_id: overview.months[0].month_id }))
      },
      () => reply([text("Les **quedarían** ₡100.000.")])
    )
    await t.go({ kind: "say", text: "  ¿Cómo vamos este mes?  " })

    const first = t.requests[0] as AssistantRequest
    expect(first.system).toBe(ASSISTANT_SYSTEM_PROMPT)
    expect(first.tools).toBe(ASSISTANT_TOOLS)
    // The first message carries the context (date in Costa Rica, who is talking), then the question.
    const opening = (first.messages[0] as AssistantMessage).content as ReadonlyArray<{ readonly text: string }>
    expect(opening[0]?.text).toContain("Fecha de hoy en Costa Rica: 2026-12-16.")
    expect(opening[0]?.text).toContain("Habla: David.")
    expect(opening[0]?.text).toContain("Recuerdos guardados: ninguno todavía.")
    expect(opening[1]?.text).toBe("¿Cómo vamos este mes?")

    // The month the model read is the database's own summary.
    const month = JSON.parse(resultsOf(t.requests[2] as AssistantRequest).b?.content ?? "{}")
    const summary = await run(t.backend.getMonthSummary(t.monthId))
    expect(month.label).toBe("Diciembre 2026")
    expect(month.remaining_crc).toBe(summary.remaining)
    expect(month.pay_blocks.map((p: { slot: number }) => p.slot).sort()).toEqual([15, 30])

    const view = await t.view()
    expect(view.items.map((i) => [i.kind, i.text])).toEqual([
      ["user", "¿Cómo vamos este mes?"],
      ["assistant", "Voy a revisar."],
      ["looked", "los meses, el mes"],
      ["assistant", "Les **quedarían** ₡100.000."]
    ])
    expect(view.pendingCount).toBe(0)
    expect(view.unanswered).toBe(false)
  })

  it("a model call that fails keeps the question; \"Reintentar\" carries on from there", async () => {
    const t = await setup()
    const exit = await Effect.runPromiseExit(runAssistant(t.backend, { kind: "say", text: "Hola" }))
    expect(Exit.isFailure(exit)).toBe(true)
    expect((await t.view()).unanswered).toBe(true)
    t.script.push(() => reply([text("Hola, David.")]))
    await t.go({ kind: "resume" })
    const view = await t.view()
    expect(view.items.map((i) => i.text)).toEqual(["Hola", "Hola, David."])
    expect(view.unanswered).toBe(false)
    // Nothing left to resume: no further model call.
    await t.go({ kind: "resume" })
    expect(t.requests.length).toBe(2)
  })

  it("stops after the step limit and tells a refusal or an empty answer apart", async () => {
    const t = await setup()
    t.script.push(() => asks(use("a", "get_overview", {})), () => asks(use("b", "get_overview", {})), () => reply([text("fin")]))
    await t.go({ kind: "say", text: "uno" }, 2)
    expect(t.requests.length).toBe(2)
    expect((await t.view()).unanswered).toBe(true)
    await t.go({ kind: "resume" })
    expect((await t.view()).items.at(-1)?.text).toBe("fin")

    t.script.push(() => reply([], "refusal"), () => reply([use("z", "delete_expense", { expense_id: "x" })], "max_tokens"))
    await t.go({ kind: "say", text: "dos" })
    expect((await t.view()).items.at(-1)?.text).toBe("No puedo ayudar con eso.")
    await t.go({ kind: "say", text: "tres" })
    const view = await t.view()
    // The cut-off tool call was dropped: nothing waits, nothing ran.
    expect(view.items.at(-1)?.text).toBe("La respuesta se cortó por larga. Pídame que continúe.")
    expect(view.pendingCount).toBe(0)
  })
})

describe("a change", () => {
  it("waits for \"Aprobar\"; approving runs it as the person, with history", async () => {
    const t = await setup()
    const before = (await t.expenses()).length
    t.script.push(() =>
      asks(
        text("Agrego las clases."),
        use("r", "list_base_expenses", {}),
        use("w", "add_expense", { month_id: t.monthId, slot: 15, name: "Clases de natación", amount_crc: 25000 })
      )
    )
    await t.go({ kind: "say", text: "Agregue las clases de natación, 25 mil, en la del 15" })

    let view = await t.view()
    expect(view.pendingCount).toBe(1)
    expect(view.unanswered).toBe(false)
    expect(view.items.filter((i) => i.kind === "proposal").map((i) => i.text)).toEqual([
      "Agregar el gasto «Clases de natación» por ₡25.000 en Diciembre 2026, quincena del 15."
    ])
    expect((await t.expenses()).length).toBe(before)
    expect(t.requests.length).toBe(1)
    // Still waiting after a reload: "Reintentar" does not run it either.
    await t.go({ kind: "resume" })
    expect((await t.expenses()).length).toBe(before)

    t.script.push((request) => {
      const results = resultsOf(request)
      expect(results.r?.error).toBe(false)
      expect(JSON.parse(results.w?.content ?? "{}").expense_id).toMatch(/^[0-9a-f-]{36}$/)
      return reply([text("Listo.")])
    })
    await t.go({ kind: "decide", approve: true })

    const added = (await t.expenses()).find((e) => e.name === "Clases de natación")
    expect(added).toMatchObject({ amountCrc: 25000, slot: 15, fundedBy: "salary", paidAt: null })
    const history = await run(t.backend.getMonthHistory(t.monthId))
    expect(history[0]).toMatchObject({ action: "created", rowName: "Clases de natación", changedByName: "David" })
    view = await t.view()
    expect(view.pendingCount).toBe(0)
    expect(view.items.slice(-3).map((i) => [i.kind, i.text])).toEqual([
      ["looked", "los gastos base"],
      ["change", "Agregar el gasto «Clases de natación» por ₡25.000 en Diciembre 2026, quincena del 15."],
      ["assistant", "Listo."]
    ])
    expect(view.items.find((i) => i.kind === "change")).toMatchObject({ outcome: "done" })
  })

  it("rejecting changes nothing and tells the model not to retry", async () => {
    const t = await setup()
    const target = (await t.expenses())[0]
    if (target === undefined) throw new Error("the month has no expenses")
    t.script.push(() => asks(use("w", "delete_expense", { expense_id: target.id })))
    await t.go({ kind: "say", text: "borre ese" })
    expect((await t.view()).items.at(-1)).toMatchObject({ kind: "proposal", text: `Eliminar el gasto «${target.name}» (₡${target.amountCrc.toLocaleString("es-CR").replace(/\s/g, ".")}).` })

    t.script.push((request) => {
      const result = resultsOf(request).w
      expect(result?.error).toBe(true)
      expect(result?.content.startsWith(REJECTED_PREFIX)).toBe(true)
      return reply([text("Entendido, no lo borro.")])
    })
    await t.go({ kind: "decide", approve: false })
    expect((await t.expenses()).some((e) => e.id === target.id)).toBe(true)
    expect((await t.view()).items.find((i) => i.kind === "change")).toMatchObject({ outcome: "rejected" })
  })

  it("writing a new message instead of deciding rejects what was waiting", async () => {
    const t = await setup()
    const before = (await t.expenses()).length
    t.script.push(() => asks(use("w", "add_expense", { month_id: t.monthId, slot: 30, name: "Cine", amount_crc: 9000 })))
    await t.go({ kind: "say", text: "agregue cine" })
    t.script.push((request) => {
      const last = request.messages[request.messages.length - 1] as AssistantMessage
      const blocks = last.content as ReadonlyArray<AssistantBlock>
      // Results first, then what the person wrote.
      expect(blocks.map((b) => b.type)).toEqual(["tool_result", "text"])
      expect(resultsOf(request).w?.content.startsWith(REJECTED_PREFIX)).toBe(true)
      return reply([text("De acuerdo.")])
    })
    await t.go({ kind: "say", text: "mejor no" })
    expect((await t.expenses()).length).toBe(before)
    expect((await t.view()).pendingCount).toBe(0)
  })

  it("with \"aplicar sin preguntar\" it runs at once; what it said it would do keeps saying it afterwards", async () => {
    const t = await setup()
    await run(t.backend.updateAssistantSettings({ autoApply: true }))
    const target = (await t.expenses())[0]
    if (target === undefined) throw new Error("the month has no expenses")
    t.script.push(
      () => asks(use("w", "update_expense", { expense_id: target.id, amount_crc: target.amountCrc + 5000, paid: true })),
      (request) => {
        expect(resultsOf(request).w).toEqual({ error: false, content: "{\"saved\":true}" })
        return reply([text("Hecho.")])
      }
    )
    await t.go({ kind: "say", text: "súbale 5 mil y márquelo pagado" })
    const after = (await t.expenses()).find((e) => e.id === target.id)
    expect(after?.amountCrc).toBe(target.amountCrc + 5000)
    expect(after?.paidAt).not.toBeNull()
    const change = (await t.view()).items.find((i) => i.kind === "change")
    expect(change?.text).toContain(`Cambiar el gasto «${target.name}»`)
    // The amount before the change, not a re-read after it.
    expect(change?.text).toMatch(/monto ₡[\d.]+ → ₡[\d.]+; marcar pagado\.$/)
    expect(change?.text.split(" → ")[0]).not.toBe(change?.text.split(" → ")[1])
  })

  it("a bad input or a database refusal goes back to the model as an error, not a crash", async () => {
    const t = await setup()
    await run(t.backend.updateAssistantSettings({ autoApply: true }))
    t.script.push(
      () =>
        asks(
          use("bad", "add_expense", { month_id: t.monthId, slot: 20, name: "X", amount_crc: 1000 }),
          use("decimals", "add_expense", { month_id: t.monthId, slot: 30, name: "X", amount_crc: 10.5 }),
          use("unknown", "transfer_money", {}),
          use("missing", "delete_expense", { expense_id: "00000000-0000-4000-8000-000000000000" })
        ),
      (request) => {
        const results = resultsOf(request)
        expect(results.bad).toMatchObject({ error: true })
        expect(results.bad?.content).toContain("\"slot\" must be 30 or 15")
        expect(results.decimals?.content).toContain("whole colones")
        expect(results.unknown?.content).toContain("unknown tool transfer_money")
        expect(results.missing).toMatchObject({ error: true })
        return asks(use("closed", "add_expense", { month_id: t.monthId, slot: 30, name: "Tarde", amount_crc: 1000 }))
      },
      (request) => {
        expect(resultsOf(request).closed?.content).toContain("Este mes está cerrado")
        return reply([text("No se pudo.")])
      }
    )
    const before = (await t.expenses()).length
    await run(t.backend.closeMonth(t.monthId))
    await t.go({ kind: "say", text: "haga cosas" })
    expect((await t.expenses()).length).toBe(before)
    expect((await t.view()).items.filter((i) => i.kind === "change").map((i) => i.kind === "change" && i.outcome)).toEqual([
      "failed", "failed", "failed", "failed"
    ])
  })
})

describe("memory", () => {
  it("is saved at once, opens the next conversation, and can be forgotten", async () => {
    const t = await setup()
    t.script.push(
      () => asks(use("m", "remember", { fact: "Ahorran ₡100.000 al mes para un carro." })),
      () => reply([text("Lo anoté.")])
    )
    await t.go({ kind: "say", text: "Estamos ahorrando 100 mil al mes para un carro" })
    const memory = await run(t.backend.listAssistantMemory)
    expect(memory.map((m) => m.content)).toEqual(["Ahorran ₡100.000 al mes para un carro."])
    expect((await t.view()).items.find((i) => i.kind === "change")).toMatchObject({
      text: "Recordar: «Ahorran ₡100.000 al mes para un carro.»",
      outcome: "done"
    })

    await run(t.backend.startAssistantConversation)
    expect((await t.view()).items).toEqual([])
    t.script.push(
      (request) => {
        expect(request.messages.length).toBe(1)
        const opening = (request.messages[0] as AssistantMessage).content as ReadonlyArray<{ readonly text: string }>
        expect(opening[0]?.text).toContain(`- ${memory[0]?.id}: Ahorran ₡100.000 al mes para un carro.`)
        return asks(use("f", "forget", { memory_id: memory[0]?.id }))
      },
      () => reply([text("Olvidado.")])
    )
    await t.go({ kind: "say", text: "ya compramos el carro" })
    expect(await run(t.backend.listAssistantMemory)).toEqual([])
  })
})
