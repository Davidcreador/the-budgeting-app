// "Asistente" (#/asistente): the conversation with the finance helper. The person writes,
// the assistant looks things up and answers; when it wants to change the budget the changes
// show as a card to approve or reject (unless "aplicar sin preguntar" is on). Everything it
// changes goes through the same Backend calls as the screens, so it is in the month's
// history and can be undone there. The loop itself is src/assistant/engine.ts.
import { type AssistantInput, runAssistant } from "#assistant/engine"
import { liveText, reportLiveText } from "#assistant/live"
import type { AssistantMessage as ApiMessage } from "#assistant/model"
import { boldParts, richBlocks } from "#assistant/richText"
import { toView } from "#assistant/transcript"
import { listen, speak, spokenDecision, stopSpeaking, unlockSpeech, voiceSupport } from "#assistant/voice"
import { Backend } from "#backend/Backend"
import { type AssistantItem, type AssistantView } from "#domain/Assistant"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { GetAssistantStatus, GetAssistantView } from "#queries/AssistantQueries"
import { Command, Component, Head, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Semaphore, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

/** Where the voice conversation is: not on, hearing the person, waiting for the answer, or reading it aloud. */
const VoiceState = Schema.Literals(["off", "listening", "thinking", "speaking"])

export const AssistantMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  SubmittedForm: {},
  ClickedSuggestion: { text: Schema.String },
  ClickedDecision: { approve: Schema.Boolean },
  ClickedRetry: {},
  ClickedNewConversation: {},
  /** `say`: what to read aloud when the voice conversation is on. */
  FinishedRun: { say: Schema.String },
  FailedRun: { error: BackendError },
  StartedConversation: {},
  /** The answer being written, so far. */
  ReceivedLive: { text: Schema.String },
  Scrolled: {},
  ClickedVoice: {},
  ClickedStopVoice: {},
  ClickedInterrupt: {},
  /** kind: interim | final | ended. For "ended", text is the reason (silence | denied | failed). */
  Heard: { kind: Schema.String, text: Schema.String },
  FinishedSpeaking: {}
})

// One run at a time, even when the screen was left and opened again while one was going.
const oneAtATime = Semaphore.makeUnsafe(1)

const nearEnd = () => document.documentElement.scrollHeight - (globalThis.scrollY + globalThis.innerHeight) < 260

/** Keeps the newest message in view. */
const scrollToEnd = (behavior: ScrollBehavior) =>
  Effect.sync(() => {
    if (typeof requestAnimationFrame !== "function") return
    requestAnimationFrame(() => globalThis.scrollTo({ top: document.documentElement.scrollHeight, behavior }))
  })

// The tap that starts the voice conversation also lets the phone speak later (see unlockSpeech).
if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("[data-voice-start]") !== null) unlockSpeech()
  }, true)
}

/** What is new on screen after a run, as one text to read aloud. */
export const spokenReply = (before: AssistantView, after: AssistantView): string => {
  const known = new Set(before.items.map((i) => `${i.kind}:${i.key}`))
  const fresh = after.items.filter((i) => !known.has(`${i.kind}:${i.key}`))
  const said = fresh.filter((i) => i.kind === "assistant").map((i) => i.text)
  const proposals = after.items.filter((i) => i.kind === "proposal").map((i) => i.text)
  if (proposals.length > 0) {
    said.push(`${proposals.length === 1 ? "Propongo este cambio" : `Propongo ${proposals.length} cambios`}: ${proposals.join(" ")} ¿Lo aprueba?`)
  }
  return said.join("\n")
}

export class RunAssistant extends Command.Service<RunAssistant>()("assistant/RunAssistant", {
  // "voice": something said aloud; a short yes or no answers a waiting proposal, anything else is a message.
  args: { kind: Schema.Literals(["say", "decide", "resume", "voice"]), text: Schema.String, approve: Schema.Boolean },
  success: AssistantMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ approve, kind, text }) => {
      const view = Effect.map(backend.getAssistantConversation, (c) => toView(c.id, c.messages as ReadonlyArray<ApiMessage>, c.descriptions))
      const run = Effect.gen(function*() {
        const before = yield* view
        const spoken = kind === "voice" && before.pendingCount > 0 ? spokenDecision(text) : null
        const input: AssistantInput = kind === "decide"
          ? { kind, approve }
          : kind === "resume"
          ? { kind }
          : spoken !== null
          ? { kind: "decide", approve: spoken === "approve" }
          : { kind: "say", text }
        yield* runAssistant(backend, input, { onText: reportLiveText })
        return spokenReply(before, yield* view)
      })
      return Semaphore.withPermit(oneAtATime)(run).pipe(
        Effect.match({
          onSuccess: (say) => AssistantMessage.FinishedRun({ say }),
          onFailure: (error) => AssistantMessage.FailedRun({ error })
        }),
        Effect.tap(() => scrollToEnd("smooth"))
      )
    })
  )
}

/** While the answer is written: follow it, unless the person scrolled up to read. */
export class FollowAnswer extends Command.Service<FollowAnswer>()("assistant/FollowAnswer", { success: AssistantMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.suspend(() => (nearEnd() ? scrollToEnd("auto") : Effect.void)).pipe(Effect.as(AssistantMessage.Scrolled())))
  )
}

export class Speak extends Command.Service<Speak>()("assistant/Speak", { args: { text: Schema.String }, success: AssistantMessage }) {
  static readonly layer = this.toLayer(Effect.succeed(({ text }) => Effect.as(speak(text), AssistantMessage.FinishedSpeaking())))
}

export class StopSpeaking extends Command.Service<StopSpeaking>()("assistant/StopSpeaking", { success: AssistantMessage }) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.as(stopSpeaking, AssistantMessage.Scrolled())))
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
    error: Schema.NullOr(BackendError),
    /** The answer being written. */
    live: Schema.String,
    voice: VoiceState,
    /** What has been heard in this turn. */
    heard: Schema.String,
    /** Why the voice conversation stopped or cannot start, to show. */
    voiceNote: Schema.NullOr(Schema.String),
    /** Counts the turns of listening: each one is a new subscription. */
    round: Schema.Number,
    /** Turns in a row with nothing said. */
    quiet: Schema.Number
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

const Bold = AssistantDef.fragment((h, line: string) =>
  boldParts(line).map((part, j) => (j % 2 === 1 ? h.strong.key(String(j)).children(part) : part)))

/** The answer's text: paragraphs, lists and **negrita** (src/assistant/richText.ts). */
const Rich = AssistantDef.fragment((h, text: string) =>
  h.div.class("chat__text").children(
    ...richBlocks(text).map((block, i) =>
      block.kind === "text"
        ? h.p.key(String(i)).children(...block.lines.map((line, j) => h.span.key(String(j)).class("chat__line").children(...Bold(h, line))))
        : (block.kind === "bullets" ? h.ul : h.ol).key(String(i)).children(
          ...block.items.map((item, j) => h.li.key(String(j)).children(...Bold(h, item)))
        )
    )
  ))

const Icon = AssistantDef.fragment((h, name: "new" | "settings" | "send" | "mic" | "stop") => {
  const svg = h.svg.attr("aria-hidden", "true").attr("width", "22").attr("height", "22").attr("viewBox", "0 0 24 24")
    .attr("fill", "none").attr("stroke", "currentColor").attr("stroke-width", "2").attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
  return name === "new"
    ? svg.children(h.path.attr("d", "M12 20h8"), h.path.attr("d", "M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"))
    : name === "settings"
    ? svg.children(
      h.path.attr("d", "M4 6h10"), h.path.attr("d", "M18 6h2"), h.path.attr("d", "M4 12h2"), h.path.attr("d", "M10 12h10"),
      h.path.attr("d", "M4 18h10"), h.path.attr("d", "M18 18h2"), h.path.attr("d", "M16 4v4"), h.path.attr("d", "M8 10v4"), h.path.attr("d", "M16 16v4")
    )
    : name === "send"
    ? svg.children(h.path.attr("d", "M12 19V5"), h.path.attr("d", "M5 12l7-7 7 7"))
    : name === "mic"
    ? svg.children(h.path.attr("d", "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"), h.path.attr("d", "M5 11a7 7 0 0 0 14 0"), h.path.attr("d", "M12 18v3"))
    : svg.children(h.path.attr("d", "M7 7h10v10H7z"))
})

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
    h.span.class("small muted").children("Lo que cambia en el presupuesto queda en el historial y se puede deshacer."),
    h.div.class("chat__actions").children(
      h.button.class("btn btn--primary").attr("type", "button").attr("data-testid", "chat-approve").disabled(model.busy)
        .on("click", AssistantMessage.ClickedDecision({ approve: true })).children(proposals.length === 1 ? "Aprobar" : "Aprobar todo"),
      h.button.class("btn btn--outline").attr("type", "button").attr("data-testid", "chat-reject").disabled(model.busy)
        .on("click", AssistantMessage.ClickedDecision({ approve: false })).children("Rechazar")
    )
  )
})

const VOICE_STATUS = {
  listening: "Escuchando…",
  thinking: "Pensando…",
  speaking: "Respondiendo…"
} as const

/** The voice conversation, in place of the message box: what it is doing, what it heard, and how to stop. */
const VoicePanel = AssistantDef.fragment((h, model: Model, waiting: boolean) => {
  const state = model.voice === "off" ? "listening" : model.voice
  return h.section.class("voice", `voice--${state}`).attr("aria-label", "Conversación por voz").attr("data-testid", "voice-panel")
    .attr("data-voice", state).children(
      h.div.class("voice__orb").attr("aria-hidden", "true").children(h.span, h.span, h.span),
      h.div.class("voice__words").children(
        h.strong.attr("role", "status").attr("data-testid", "voice-status").children(VOICE_STATUS[state]),
        h.span.class("small muted voice__heard").attr("data-testid", "voice-heard").children(
          model.heard !== ""
            ? `«${model.heard}»`
            : state === "listening"
            ? (waiting ? "Diga «sí» para aprobar, «no» para rechazar, o lo que prefiera." : "Hable con normalidad. Al callarse, le respondo.")
            : ""
        )
      ),
      h.div.class("voice__actions").children(
        state === "speaking" &&
          h.button.class("btn btn--outline").attr("type", "button").attr("data-testid", "voice-interrupt")
            .on("click", AssistantMessage.ClickedInterrupt()).children("Interrumpir"),
        h.button.class("btn btn--primary").attr("type", "button").attr("data-testid", "voice-stop")
          .on("click", AssistantMessage.ClickedStopVoice()).children("Terminar")
      )
    )
})

const Composer = AssistantDef.fragment((h, model: Model, waiting: boolean) =>
  h.form.class("chat__form").attr("aria-label", "Mensaje para el asistente").attr("novalidate", "")
    .on("submit", AssistantMessage.SubmittedForm()).children(
      h.label.class("visually-hidden").attr("for", "mensaje").children("Mensaje"),
      h.textarea.class("chat__input").id("mensaje").attr("name", "mensaje").attr("rows", "1").attr("enterkeyhint", "send")
        .attr("placeholder", waiting ? "O escriba qué prefiere…" : "Pregunte o pida un cambio…")
        .attr("data-testid", "chat-input")
        .value(model.draft).on("input", ({ value }) => AssistantMessage.UpdatedDraft({ value }))
        // Enter sends (as in any chat); Shift+Enter is a new line. On a phone the keyboard's own key sends.
        .on("keydown", ({ composing, key, shift }) => (key === "Enter" && !shift && !composing ? AssistantMessage.SubmittedForm() : undefined), {
          preventDefault: true
        }),
      model.draft.trim() === ""
        ? h.button.class("chat__round chat__round--voice").attr("type", "button").attr("aria-label", "Hablar con el asistente")
          .attr("data-testid", "chat-voice").attr("data-voice-start", "").disabled(model.busy)
          .on("click", AssistantMessage.ClickedVoice()).children(Icon(h, "mic"))
        : h.button.class("chat__round").attr("type", "submit").attr("aria-label", "Enviar").attr("data-testid", "chat-send")
          .disabled(model.busy).children(Icon(h, "send"))
    ))

const Conversation = AssistantDef.fragment((h, model: Model, view: AssistantView) => {
  const shown = view.items.filter((i) => i.kind !== "proposal")
  const waiting = view.pendingCount > 0
  const last = shown[shown.length - 1]
  // The answer being written, until the saved one takes its place.
  const live = model.busy && model.live.trim() !== "" && !(last !== undefined && last.kind === "assistant" && last.text.trim() === model.live.trim())
  return [
    h.div.class("chat__scroll").children(
      shown.length === 0 && !model.busy
        ? h.section.class("chat__welcome").attr("data-testid", "chat-empty").children(
          h.h2.class("chat__welcome-title").children("¿En qué le ayudo?"),
          h.p.class("muted").children(
            "Veo lo mismo que ustedes en la app: los meses, los gastos, el súper y el historial. Respondo preguntas y también hago los cambios por usted."
          ),
          h.div.class("chat__suggestions").children(
            ...SUGGESTIONS.map((text) =>
              h.button.key(text).class("chat__suggestion").attr("type", "button").attr("data-testid", "chat-suggestion")
                .on("click", AssistantMessage.ClickedSuggestion({ text })).children(text)
            )
          )
        )
        : h.div.class("chat").attr("data-testid", "chat").attr("aria-live", "polite").children(
          ...shown.map((i) => Item(h, i)),
          live && h.div.key("live").class("chat__bubble chat__bubble--assistant chat__bubble--live").attr("data-testid", "chat-live").children(Rich(h, model.live)),
          model.busy && !live &&
            h.p.key("busy").class("chat__typing").attr("role", "status").attr("data-testid", "chat-busy").children(
              h.span.class("visually-hidden").children("Pensando…"),
              h.span.attr("aria-hidden", "true"), h.span.attr("aria-hidden", "true"), h.span.attr("aria-hidden", "true")
            )
        ),
      waiting && !model.busy && Proposals(h, model, view),
      model.error !== null && Alert(h, assistantErrorText(model.error)).attr("data-testid", "chat-error"),
      model.voiceNote !== null && h.p.class("chat__aside small muted").attr("role", "status").attr("data-testid", "voice-note").children(model.voiceNote),
      !model.busy && !waiting && (view.unanswered || model.error !== null) &&
        h.button.class("btn btn--accent-outline").attr("type", "button").attr("data-testid", "chat-retry")
          .on("click", AssistantMessage.ClickedRetry()).children("Reintentar")
    ),
    h.div.class("chat__dock").children(model.voice === "off" ? Composer(h, model, waiting) : VoicePanel(h, model, waiting))
  ]
})

const say = (text: string) => RunAssistant.make({ kind: "say", text, approve: false })

const listening = (model: Model) => ({ voice: "listening" as const, heard: "", round: model.round + 1 })

export const AssistantPageNoDeps = AssistantDef.make({
  init: () => ({ draft: "", busy: false, error: null, live: "", voice: "off", heard: "", voiceNote: null, round: 0, quiet: 0 }),
  update: {
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    SubmittedForm: ($) => {
      const text = $.model.draft.trim()
      if ($.model.busy || text === "") return $.model
      return $.evolve({ draft: "", busy: true, error: null, voiceNote: null }).run(say(text))
    },
    ClickedSuggestion: ($, { text }) => ($.model.busy ? $.model : $.evolve({ busy: true, error: null, voiceNote: null }).run(say(text))),
    ClickedDecision: ($, { approve }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(RunAssistant.make({ kind: "decide", text: "", approve })),
    ClickedRetry: ($) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(RunAssistant.make({ kind: "resume", text: "", approve: false })),
    ClickedNewConversation: ($) => ($.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(StartAssistantConversation.make())),
    FinishedRun: ($, { say: reply }) => {
      const next = $.evolve({ busy: false, live: "" })
      if ($.model.voice === "off") return next
      return reply.trim() !== ""
        ? next.evolve({ voice: "speaking", heard: "" }).run(Speak.make({ text: reply }))
        : next.evolve(listening($.model))
    },
    FailedRun: ($, { error }) => $.evolve({ busy: false, live: "", error, voice: "off", heard: "" }),
    StartedConversation: ($) => $.evolve({ busy: false, draft: "" }),
    ReceivedLive: ($, { text }) => ($.model.busy ? $.evolve({ live: text }).run(FollowAnswer.make()) : $.model),
    Scrolled: ($) => $.model,
    ClickedVoice: ($) => {
      if ($.model.busy) return $.model
      if (!voiceSupport().listen) {
        return $.evolve({
          voiceNote: "Este navegador no deja que la app escuche. Puede dictar con el micrófono del teclado, o abrir la app en Chrome o Safari."
        })
      }
      return $.evolve({ ...listening($.model), error: null, voiceNote: null, quiet: 0 })
    },
    ClickedStopVoice: ($) => $.evolve({ voice: "off", heard: "" }).run(StopSpeaking.make()),
    // Stops the reading; listening starts at once.
    ClickedInterrupt: ($) => ($.model.voice === "speaking" ? $.evolve(listening($.model)).run(StopSpeaking.make()) : $.model),
    Heard: ($, { kind, text }) => {
      if ($.model.voice !== "listening") return $.model
      if (kind === "interim") return $.evolve({ heard: text })
      if (kind === "final") {
        return $.evolve({ voice: "thinking", heard: text, busy: true, error: null, quiet: 0 })
          .run(RunAssistant.make({ kind: "voice", text, approve: false }))
      }
      if (text === "denied") {
        return $.evolve({ voice: "off", heard: "", voiceNote: "Falta el permiso del micrófono. Actívelo para esta página en los ajustes del navegador." })
      }
      if (text === "failed") {
        return $.evolve({ voice: "off", heard: "", voiceNote: "No se pudo usar el micrófono. Revise la conexión e intente de nuevo." })
      }
      // Nothing was said: listen once more, then stop instead of keeping the microphone open.
      return $.model.quiet >= 1
        ? $.evolve({ voice: "off", heard: "", voiceNote: "No escuché nada. Toque el micrófono para seguir hablando." })
        : $.evolve({ ...listening($.model), quiet: $.model.quiet + 1 })
    },
    FinishedSpeaking: ($) => ($.model.voice === "speaking" ? $.evolve(listening($.model)) : $.model)
  },
  subscriptions: ({ model }) => [
    model.busy && Subscription.make("live", liveText.pipe(Stream.map((text) => AssistantMessage.ReceivedLive({ text })))),
    model.voice === "listening" && Subscription.make(
      `listen:${model.round}`,
      listen.pipe(Stream.map((heard) => AssistantMessage.Heard({ kind: heard.kind, text: heard.kind === "ended" ? heard.reason : heard.text })))
    )
  ],
  head: () => [Head.title("Asistente")],
  view: (h, model) => {
    const status = AsyncResult.isSuccess(h.queries.status) ? h.queries.status.value : null
    const hasMessages = AsyncResult.isSuccess(h.queries.view) && h.queries.view.value.items.length > 0
    return Page(h, "Asistente").class("page--chat").children(
      h.header.class("chat__header").children(
        h.div.class("page-header__titles").children(
          status !== null && status.autoApply && h.span.class("eyebrow").children("Aplica los cambios sin preguntar"),
          h.h1.class("page-title").children("Asistente")
        ),
        h.div.class("chat__tools").children(
          hasMessages &&
            h.button.class("chat__tool").attr("type", "button").attr("aria-label", "Nueva conversación").attr("data-testid", "chat-new")
              .disabled(model.busy).on("click", AssistantMessage.ClickedNewConversation()).children(Icon(h, "new")),
          h.a.class("chat__tool").attr("href", AppRoute.AssistantSettings.href()).attr("aria-label", "Ajustes del asistente")
            .attr("data-testid", "chat-settings").children(Icon(h, "settings"))
        )
      ),
      ...AsyncResult.match(h.queries.view, {
        onInitial: () => [Loading(h)],
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return [Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la conversación.")]
        },
        onSuccess: ({ value }) => Conversation(h, model, value)
      })
    )
  }
})

export const AssistantPage = AssistantPageNoDeps.pipe(
  Component.provide([
    GetAssistantView.layer,
    GetAssistantStatus.layer,
    RunAssistant.layer,
    StartAssistantConversation.layer,
    FollowAnswer.layer,
    Speak.layer,
    StopSpeaking.layer
  ])
)
