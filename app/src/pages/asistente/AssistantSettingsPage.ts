// "Ajustes del asistente" (#/asistente/ajustes): what it has cost this month against the
// monthly cap, whether it applies changes without asking, and what it remembers about the
// household (each thing can be forgotten).
import { Backend } from "#backend/Backend"
import { type AssistantMemory, type AssistantStatus, usdCents } from "#domain/Assistant"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { dayMonth } from "#domain/Format"
import { GetAssistantStatus, ListAssistantMemory } from "#queries/AssistantQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, Saved, SwitchRow, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

export const AssistantSettingsMessage = UiSchema.TaggedEnum({
  UpdatedCap: { value: Schema.String },
  SubmittedCap: {},
  ClickedAutoApply: { next: Schema.Boolean },
  ClickedForget: { memoryId: Schema.String },
  SucceededSave: { what: Schema.Literals(["cap", "mode", "memory"]) },
  FailedSave: { error: BackendError }
})

export class SaveAssistantSettings extends Command.Service<SaveAssistantSettings>()("assistant/SaveAssistantSettings", {
  args: { monthlyCapUsd: Schema.NullOr(Schema.Number), autoApply: Schema.NullOr(Schema.Boolean) },
  success: AssistantSettingsMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ autoApply, monthlyCapUsd }) =>
      backend.updateAssistantSettings({
        ...(monthlyCapUsd !== null ? { monthlyCapUsd } : {}),
        ...(autoApply !== null ? { autoApply } : {})
      }).pipe(
        Effect.match({
          onSuccess: () => AssistantSettingsMessage.SucceededSave({ what: monthlyCapUsd !== null ? "cap" : "mode" }),
          onFailure: (error) => AssistantSettingsMessage.FailedSave({ error })
        })
      )
    )
  )
}

export class ForgetAssistantMemory extends Command.Service<ForgetAssistantMemory>()("assistant/ForgetAssistantMemory", {
  args: { memoryId: Schema.String },
  success: AssistantSettingsMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ memoryId }) =>
      backend.deleteAssistantMemory(memoryId).pipe(
        Effect.match({
          onSuccess: () => AssistantSettingsMessage.SucceededSave({ what: "memory" }),
          onFailure: (error) => AssistantSettingsMessage.FailedSave({ error })
        })
      )
    )
  )
}

const SettingsDef = Html.component({
  name: "AssistantSettingsPage",
  model: Schema.Struct({
    /** What is typed in the cap field; null = not touched (shows the saved cap). */
    cap: Schema.NullOr(Schema.String),
    capInvalid: Schema.Boolean,
    busy: Schema.Boolean,
    savedCap: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: AssistantSettingsMessage,
  queries: {
    status: { query: GetAssistantStatus, args: () => ({}) },
    memory: { query: ListAssistantMemory, args: () => ({}) }
  }
})

type Model = typeof SettingsDef.model.Type

/** A cap in whole or decimal dollars between 0 and 500, or undefined. */
export const parseCap = (text: string): number | undefined => {
  const clean = text.trim().replace("$", "").replace(",", ".")
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return undefined
  const value = Number(clean)
  return value >= 0 && value <= 500 ? value : undefined
}

const Spending = SettingsDef.fragment((h, model: Model, status: AssistantStatus) => {
  const share = status.monthlyCapUsd > 0 ? Math.min(1, status.spentUsd / status.monthlyCapUsd) : 1
  return h.section.class("card").attr("data-testid", "assistant-spend").children(
    h.span.class("card__title").children("Gasto de este mes"),
    h.span.class("big-number").attr("data-testid", "assistant-spent").children(
      `${usdCents(status.spentUsd)} de ${usdCents(status.monthlyCapUsd)}`
    ),
    h.div.class("progress").attr("aria-hidden", "true").children(
      h.div.class("progress__bar").attr("style", `width: ${Math.round(share * 100)}%`)
    ),
    h.span.class("small muted").children(
      "Es lo que el asistente ha usado de sus créditos de Anthropic este mes (estimado). Al llegar al límite deja de responder hasta el mes siguiente, o hasta que suba el límite."
    ),
    h.form.class("stack stack--tight").attr("aria-label", "Límite mensual").attr("novalidate", "")
      .on("submit", AssistantSettingsMessage.SubmittedCap()).children(
        TextField(h, {
          id: "limite",
          label: "Límite mensual (US$)",
          value: model.cap ?? String(status.monthlyCapUsd),
          inputMode: "decimal",
          disabled: model.busy,
          error: model.capInvalid && "Escriba un monto entre 0 y 500 dólares.",
          onInput: (value) => AssistantSettingsMessage.UpdatedCap({ value })
        }),
        h.div.class("chat__actions").children(
          h.button.class("btn btn--accent-outline").attr("type", "submit").attr("data-testid", "assistant-save-cap")
            .disabled(model.busy || model.cap === null).children("Guardar límite"),
          model.savedCap && Saved(h)
        )
      )
  )
})

const Memory = SettingsDef.fragment((h, model: Model, memory: ReadonlyArray<AssistantMemory>) =>
  h.section.class("split").attr("data-testid", "assistant-memory").children(
    h.h2.class("section-title").children(`Lo que recuerda (${memory.length})`),
    memory.length === 0
      ? h.p.class("small muted").attr("data-testid", "assistant-memory-empty").children(
        "Todavía nada. Cuando aprenda algo de cómo manejan la plata (una meta, una costumbre, una preferencia) lo guarda aquí y lo usa en las próximas conversaciones."
      )
      : h.div.class("rows").children(
        ...memory.map((m) =>
          h.div.key(m.id).class("row row--memory").attr("data-testid", "assistant-memory-row").children(
            h.span.class("grocery-name").children(
              h.span.class("row__name").children(m.content),
              h.span.class("small muted").children(`Guardado el ${dayMonth(m.createdAt.slice(0, 10))}`)
            ),
            h.button.class("btn btn--danger-text").attr("type", "button").attr("aria-label", `Olvidar: ${m.content}`)
              .disabled(model.busy).on("click", AssistantSettingsMessage.ClickedForget({ memoryId: m.id })).children("Olvidar")
          )
        )
      )
  ))

export const AssistantSettingsPageNoDeps = SettingsDef.make({
  init: () => ({ cap: null, capInvalid: false, busy: false, savedCap: false, error: null }),
  update: {
    UpdatedCap: ($, { value }) => $.evolve({ cap: value, capInvalid: false, savedCap: false, error: null }),
    SubmittedCap: ($) => {
      if ($.model.busy || $.model.cap === null) return $.model
      const cap = parseCap($.model.cap)
      if (cap === undefined) return $.evolve({ capInvalid: true })
      return $.evolve({ busy: true, error: null }).run(SaveAssistantSettings.make({ monthlyCapUsd: cap, autoApply: null }))
    },
    ClickedAutoApply: ($, { next }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(SaveAssistantSettings.make({ monthlyCapUsd: null, autoApply: next })),
    ClickedForget: ($, { memoryId }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(ForgetAssistantMemory.make({ memoryId })),
    SucceededSave: ($, { what }) => $.evolve(what === "cap" ? { busy: false, cap: null, savedCap: true } : { busy: false }),
    FailedSave: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: () => [Head.title("Ajustes del asistente")],
  view: (h, model) =>
    Page(h, "Ajustes del asistente").children(
      PageHeader(h, { title: "Ajustes", eyebrow: "Asistente" }).children(
        TextLink(h, AppRoute.Assistant.href()).children("Volver")
      ),
      AsyncResult.match(h.queries.status, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar los ajustes.")
        },
        onSuccess: ({ value }) =>
          h.div.class("stack").children(
            Spending(h, model, value),
            h.section.class("card").children(
              SwitchRow(h, {
                label: "Aplicar cambios sin preguntar",
                description: value.autoApply
                  ? "El asistente hace los cambios de una vez. Quedan en el historial y se pueden deshacer."
                  : "El asistente propone cada cambio y usted lo aprueba o lo rechaza.",
                checked: value.autoApply,
                disabled: model.busy,
                onClick: AssistantSettingsMessage.ClickedAutoApply({ next: !value.autoApply })
              })
            ),
            model.error !== null && Alert(h, errorText(model.error)),
            AsyncResult.isSuccess(h.queries.memory) && Memory(h, model, h.queries.memory.value)
          )
      })
    )
})

export const AssistantSettingsPage = AssistantSettingsPageNoDeps.pipe(
  Component.provide([GetAssistantStatus.layer, ListAssistantMemory.layer, SaveAssistantSettings.layer, ForgetAssistantMemory.layer])
)
