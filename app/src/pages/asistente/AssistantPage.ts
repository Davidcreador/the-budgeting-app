// "Asistente" (#/asistente): the conversation with the finance helper. The person writes,
// the assistant looks things up and answers; when it wants to change the budget the changes
// show as a card to approve or reject (unless "aplicar sin preguntar" is on). Everything it
// changes goes through the same Backend calls as the screens, so it is in the month's
// history and can be undone there. The loop itself is src/assistant/engine.ts.
import { type AssistantInput, runAssistant } from "#assistant/engine"
import { Backend } from "#backend/Backend"
import { type AssistantItem, type AssistantView } from "#domain/Assistant"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { GetAssistantStatus, GetAssistantView } from "#queries/AssistantQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Semaphore } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, PillLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

export const AssistantMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  SubmittedForm: {},
  ClickedSuggestion: { text: Schema.String },
  ClickedDecision: { approve: Schema.Boolean },
  ClickedRetry: {},
  ClickedNewConversation: {},
  FinishedRun: {},
  FailedRun: { error: BackendError },
  StartedConversation: {}
})

// One run at a time, even when the screen was left and opened again while one was going.
const oneAtATime = Semaphore.makeUnsafe(1)

/** Keeps the newest message in view. */
const scrollToEnd = Effect.sync(() => {
  if (typeof requestAnimationFrame !== "function") return
  requestAnimationFrame(() => globalThis.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" }))
})

export class RunAssistant extends Command.Service<RunAssistant>()("assistant/RunAssistant", {
  args: { kind: Schema.Literals(["say", "decide", "resume"]), text: Schema.String, approve: Schema.Boolean },
  success: AssistantMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ approve, kind, text }) => {
      const input: AssistantInput = kind === "say" ? { kind, text } : kind === "decide" ? { kind, approve } : { kind }
      return Semaphore.withPermit(oneAtATime)(runAssistant(backend, input)).pipe(
        Effect.match({
          onSuccess: () => AssistantMessage.FinishedRun(),
          onFailure: (error) => AssistantMessage.FailedRun({ error })
        }),
        Effect.tap(() => scrollToEnd)
      )
    })
  )
}

export class StartAssistantConversation
  extends Command.Service<StartAssistantConversation>()("assistant/StartAssistantConversation", { success: AssistantMessage })
{
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => () =>
      backend.startAssistantConversation.pipe(
        Effect.match({
          onSuccess: () => AssistantMessage.StartedConversation(),
          onFailure: (error) => AssistantMessage.FailedRun({ error })
        })
      )
    )
  )
}

const AssistantDef = Html.component({
  name: "AssistantPage",
  model: Schema.Struct({
    draft: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: AssistantMessage,
  queries: {
    view: { query: GetAssistantView, args: () => ({}) },
    status: { query: GetAssistantStatus, args: () => ({}) }
  }
})

type Model = typeof AssistantDef.model.Type

export const SUGGESTIONS: ReadonlyArray<string> = [
  "¿Cómo vamos este mes?",
  "¿Qué falta por pagar en esta quincena?",
  "¿En qué estamos gastando más que el mes pasado?"
]

/** Why a run stopped, in Spanish. */
export const assistantErrorText = (error: BackendError): string =>
  error.reason === "unavailable"
    ? "El asistente todavía no está conectado. Falta guardar la llave de Anthropic en Supabase (vea docs/SETUP.md)."
    : error.reason === "network" || error.reason === "offline"
    ? "No se pudo hablar con el asistente. Revise la conexión y toque «Reintentar»."
    : error.reason === "unknown"
    ? "El asistente no pudo responder. Toque «Reintentar»."
    : errorText(error)

/** The answer's text: paragraphs as written, **negrita** as bold. Nothing else is interpreted. */
const Rich = AssistantDef.fragment((h, text: string) =>
  h.div.class("chat__text").children(
    ...text.split("\n").map((line, i) =>
      h.span.key(String(i)).class("chat__line").children(
        ...line.split(/\*\*(.+?)\*\*/g).map((part, j) => (j % 2 === 1 ? h.strong.key(String(j)).children(part) : part))
      )
    )
  ))

const Item = AssistantDef.fragment((h, item: AssistantItem) =>
  item.kind === "user"
    ? h.div.key(item.key).class("chat__bubble chat__bubble--user").attr("data-testid", "chat-user").children(item.text)
    : item.kind === "assistant"
    ? h.div.key(item.key).class("chat__bubble chat__bubble--assistant").attr("data-testid", "chat-assistant").children(Rich(h, item.text))
    : item.kind === "looked"
    ? h.p.key(item.key).class("chat__aside small muted").attr("data-testid", "chat-looked").children(`Consultó: ${item.text}`)
    : item.kind === "change"
    ? h.p.key(item.key).class("chat__aside chat__change", `chat__change--${item.outcome}`).attr("data-testid", "chat-change")
      .attr("data-outcome", item.outcome).children(
        h.strong.children(item.outcome === "done" ? "Hecho · " : item.outcome === "rejected" ? "Rechazado · " : "No se pudo · "),
        item.text
      )
    : null)

const Proposals = AssistantDef.fragment((h, model: Model, view: AssistantView) => {
  const proposals = view.items.filter((i) => i.kind === "proposal")
  return h.section.class("card chat__proposal").attr("data-testid", "chat-proposal").attr("aria-label", "Cambios propuestos").children(
    h.span.class("card__title").children(proposals.length === 1 ? "El asistente propone este cambio" : `El asistente propone ${proposals.length} cambios`),
    h.ul.class("chat__proposal-list").children(...proposals.map((p) => h.li.key(p.key).children(p.text))),
    h.span.class("small muted").children("Queda en el historial y se puede deshacer."),
    h.div.class("chat__actions").children(
      h.button.class("btn btn--primary").attr("type", "button").attr("data-testid", "chat-approve").disabled(model.busy)
        .on("click", AssistantMessage.ClickedDecision({ approve: true })).children(proposals.length === 1 ? "Aprobar" : "Aprobar todo"),
      h.button.class("btn btn--outline").attr("type", "button").attr("data-testid", "chat-reject").disabled(model.busy)
        .on("click", AssistantMessage.ClickedDecision({ approve: false })).children("Rechazar")
    )
  )
})

const Conversation = AssistantDef.fragment((h, model: Model, view: AssistantView) => {
  const shown = view.items.filter((i) => i.kind !== "proposal")
  const waiting = view.pendingCount > 0
  return h.div.class("stack stack--tight").children(
    shown.length === 0 && !model.busy
      ? h.section.class("card").attr("data-testid", "chat-empty").children(
        h.span.class("card__title").children("Pregúnteme por su plata"),
        h.span.class("small muted").children(
          "Veo lo mismo que ustedes en la app: los meses, los gastos, el súper y el historial. Puedo responder preguntas y también hacer los cambios por usted."
        ),
        h.div.class("chat__suggestions").children(
          ...SUGGESTIONS.map((text) =>
            h.button.key(text).class("btn btn--chip").attr("type", "button").attr("data-testid", "chat-suggestion")
              .on("click", AssistantMessage.ClickedSuggestion({ text })).children(text)
          )
        )
      )
      : h.div.class("chat").attr("data-testid", "chat").attr("aria-live", "polite").children(...shown.map((i) => Item(h, i))),
    waiting && Proposals(h, model, view),
    model.busy && h.p.class("chat__aside small muted").attr("role", "status").attr("data-testid", "chat-busy").children("Pensando…"),
    model.error !== null && Alert(h, assistantErrorText(model.error)).attr("data-testid", "chat-error"),
    !model.busy && !waiting && (view.unanswered || model.error !== null) &&
      h.button.class("btn btn--accent-outline").attr("type", "button").attr("data-testid", "chat-retry")
        .on("click", AssistantMessage.ClickedRetry()).children("Reintentar"),
    h.form.class("chat__form").attr("aria-label", "Mensaje para el asistente").attr("novalidate", "")
      .on("submit", AssistantMessage.SubmittedForm()).children(
        h.label.class("visually-hidden").attr("for", "mensaje").children("Mensaje"),
        h.textarea.class("input chat__input").id("mensaje").attr("name", "mensaje").attr("rows", "2")
          .attr("placeholder", waiting ? "O escriba qué prefiere…" : "Escriba su pregunta…")
          .attr("data-testid", "chat-input").disabled(model.busy)
          .value(model.draft).on("input", ({ value }) => AssistantMessage.UpdatedDraft({ value })),
        h.button.class("btn btn--primary").attr("type", "submit").attr("data-testid", "chat-send")
          .disabled(model.busy || model.draft.trim() === "").children("Enviar")
      )
  )
})

const say = (text: string) => RunAssistant.make({ kind: "say", text, approve: false })

export const AssistantPageNoDeps = AssistantDef.make({
  init: () => ({ draft: "", busy: false, error: null }),
  update: {
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    SubmittedForm: ($) => {
      const text = $.model.draft.trim()
      if ($.model.busy || text === "") return $.model
      return $.evolve({ draft: "", busy: true, error: null }).run(say(text))
    },
    ClickedSuggestion: ($, { text }) => ($.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(say(text))),
    ClickedDecision: ($, { approve }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(RunAssistant.make({ kind: "decide", text: "", approve })),
    ClickedRetry: ($) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(RunAssistant.make({ kind: "resume", text: "", approve: false })),
    ClickedNewConversation: ($) => ($.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(StartAssistantConversation.make())),
    FinishedRun: ($) => $.evolve({ busy: false }),
    FailedRun: ($, { error }) => $.evolve({ busy: false, error }),
    StartedConversation: ($) => $.evolve({ busy: false, draft: "" })
  },
  head: () => [Head.title("Asistente")],
  view: (h, model) => {
    const status = AsyncResult.isSuccess(h.queries.status) ? h.queries.status.value : null
    const hasMessages = AsyncResult.isSuccess(h.queries.view) && h.queries.view.value.items.length > 0
    return Page(h, "Asistente").children(
      PageHeader(h, { title: "Asistente", eyebrow: status !== null && status.autoApply ? "Aplica los cambios sin preguntar" : undefined }).children(
        hasMessages &&
          h.button.class("pill-link").attr("type", "button").attr("data-testid", "chat-new").disabled(model.busy)
            .on("click", AssistantMessage.ClickedNewConversation()).children("Nueva"),
        PillLink(h, AppRoute.AssistantSettings.href()).attr("data-testid", "chat-settings").children("Ajustes")
      ),
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la conversación.")
        },
        onSuccess: ({ value }) => Conversation(h, model, value)
      })
    )
  }
})

export const AssistantPage = AssistantPageNoDeps.pipe(
  Component.provide([GetAssistantView.layer, GetAssistantStatus.layer, RunAssistant.layer, StartAssistantConversation.layer])
)
