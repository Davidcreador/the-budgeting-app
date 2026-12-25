// "Agregar extra" (#/mes/:monthId/extra) and "Editar extra" (#/mes/:monthId/extra/:extraId).
// Money that arrives apart from the salary: concepto, monto, "Fecha en que llegó" (defaults to
// today in Costa Rica) and a note. It never enters "Quedarían"; the balance (carried in,
// received, used, available) comes from the extra_balance view and is shown on Mes.
// Editing offers "Eliminar extra" (soft delete, kept in history) with an in-page confirmation.
import { Backend } from "#backend/Backend"
import { BackendError, ExtraIncome, type MonthView } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { colonesField, costaRicaDate, parseColones, typedColones } from "#domain/Format"
import { GetMonthView, ListExtraIncome } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ClosedNotice, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../../routes.ts"
import { Leave } from "../../../pwa/back.ts"

export const ExtraMessage = UiSchema.TaggedEnum({
  LoadedExtraList: { entries: Schema.Array(ExtraIncome) },
  UpdatedName: { value: Schema.String },
  UpdatedAmount: { value: Schema.String },
  UpdatedDate: { value: Schema.String },
  UpdatedNote: { value: Schema.String },
  SubmittedForm: {},
  SucceededSaveExtra: {},
  FailedSaveExtra: { error: BackendError },
  ClickedDelete: {},
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDeleteExtra: {},
  FailedDeleteExtra: { error: BackendError }
})

const ExtraFields = {
  monthId: Schema.String,
  /** null = a new entry. */
  extraId: Schema.NullOr(Schema.String),
  name: Schema.String,
  amountCrc: Schema.Number,
  receivedOn: Schema.String,
  note: Schema.NullOr(Schema.String)
}

export class SaveExtra extends Command.Service<SaveExtra>()("budget/SaveExtra", {
  args: ExtraFields,
  success: ExtraMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId, extraId, name, amountCrc, receivedOn, note }) =>
      (extraId === null
        ? backend.addExtraIncome({ monthId, name, amountCrc, receivedOn, note })
        : backend.updateExtraIncome(extraId, { name, amountCrc, receivedOn, note })).pipe(
          Effect.match({
            onSuccess: () => ExtraMessage.SucceededSaveExtra(),
            onFailure: (error) => ExtraMessage.FailedSaveExtra({ error })
          })
        )
    )
  )
}

export class DeleteExtra extends Command.Service<DeleteExtra>()("budget/DeleteExtra", {
  args: { extraId: Schema.String },
  success: ExtraMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ extraId }) =>
      backend.deleteExtraIncome(extraId).pipe(
        Effect.match({
          onSuccess: () => ExtraMessage.SucceededDeleteExtra(),
          onFailure: (error) => ExtraMessage.FailedDeleteExtra({ error })
        })
      )
    )
  )
}

const ExtraForm = Schema.Struct({
  name: Schema.String,
  amount: Schema.String,
  date: Schema.String,
  note: Schema.String
})
type ExtraForm = typeof ExtraForm.Type

const ExtraModel = Schema.Struct({
  form: Schema.NullOr(ExtraForm),
  /** The person changed something: later loads no longer replace the form. */
  touched: Schema.Boolean,
  /** Editing: the entry was not found among the month's (deleted, or another month). */
  missing: Schema.Boolean,
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  confirmingDelete: Schema.Boolean,
  deleting: Schema.Boolean,
  error: Schema.NullOr(BackendError),
  deleteError: Schema.NullOr(BackendError)
})
type ExtraModel = typeof ExtraModel.Type

const validate = (form: ExtraForm, submitted: boolean) => {
  const amount = parseColones(form.amount)
  return {
    name: submitted && form.name.trim() === "" && "Escriba el concepto.",
    amount: submitted && (amount === undefined || amount <= 0) && "Escriba el monto en colones (mayor que cero).",
    date: submitted && !/^\d{4}-\d{2}-\d{2}$/.test(form.date) && "Elija la fecha en que llegó."
  }
}


const ExtraDef = Html.component({
  name: "ExtraPage",
  props: Schema.Struct({ monthId: Schema.String, extraId: Schema.NullOr(Schema.String) }),
  model: ExtraModel,
  message: ExtraMessage,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) },
    entries: {
      query: ListExtraIncome,
      args: ({ props }) => (props.extraId === null ? undefined : { monthId: props.monthId }),
      onChange: (result: AsyncResult.AsyncResult<ReadonlyArray<ExtraIncome>, BackendError>) =>
        AsyncResult.isSuccess(result) ? ExtraMessage.LoadedExtraList({ entries: result.value }) : undefined
    }
  }
})

const title = (extraId: string | null) => (extraId === null ? "Agregar extra" : "Editar extra")

const DeleteBlock = ExtraDef.fragment((h, model: ExtraModel, name: string) =>
  model.confirmingDelete
    ? h.div.class("confirm").attr("role", "group").attr("aria-labelledby", "confirm-title").attr("data-testid", "confirm-delete")
      .children(
        h.strong.attr("id", "confirm-title").children(`¿Eliminar «${name}»?`),
        h.span.class("small muted").children("Sale del Extra del mes. Queda en el historial y se puede restaurar."),
        model.deleteError !== null && Alert(h, errorText(model.deleteError)),
        h.div.class("confirm__buttons").children(
          h.button.class("btn btn--outline").attr("type", "button").disabled(model.deleting)
            .on("click", ExtraMessage.ClickedCancelDelete()).children("No, volver"),
          h.button.class("btn btn--danger").attr("type", "button").disabled(model.deleting)
            .on("click", ExtraMessage.ClickedConfirmDelete()).children(model.deleting ? "Eliminando…" : "Sí, eliminar")
        )
      )
    : h.div.class("form-actions").children(
      h.button.class("btn btn--danger-text").attr("type", "button").disabled(model.submitting)
        .on("click", ExtraMessage.ClickedDelete()).children("Eliminar extra"),
      h.span.class("small muted center").children("Si lo elimina, queda en el historial y se puede restaurar.")
    ))

const Form = ExtraDef.fragment((h, model: ExtraModel, form: ExtraForm, view: MonthView) => {
  const closed = view.summary.closedAt !== null
  const errors = validate(form, model.submitted)
  const editing = h.props.extraId !== null
  const busy = model.submitting || model.deleting
  return h.div.class("stack").children(
    h.form.class("stack").attr("aria-label", title(h.props.extraId)).attr("novalidate", "")
      .on("submit", ExtraMessage.SubmittedForm()).children(
        h.p.class("muted").children(
          "Dinero aparte del salario: no cambia \"Quedarían\". Para usarlo, marque un gasto como pagado con Extra. " +
            "Lo que no use pasa al mes siguiente."
        ),
        closed && ClosedNotice(h),
        h.fieldset.class("plain").disabled(closed || busy).children(
          TextField(h, {
            id: "concepto",
            label: "Concepto",
            value: form.name,
            placeholder: "Ej. Bono",
            error: errors.name,
            onInput: (value) => ExtraMessage.UpdatedName({ value })
          }),
          TextField(h, {
            id: "monto",
            label: "Monto (₡)",
            value: form.amount,
            placeholder: "0",
            inputMode: "numeric",
            big: true,
            error: errors.amount,
            onInput: (value) => ExtraMessage.UpdatedAmount({ value: typedColones(value) })
          }),
          TextField(h, {
            id: "fecha",
            label: "Fecha en que llegó",
            type: "date",
            value: form.date,
            error: errors.date,
            onInput: (value) => ExtraMessage.UpdatedDate({ value })
          }),
          TextField(h, {
            id: "nota",
            label: "Nota (opcional)",
            value: form.note,
            placeholder: "Ej. De dónde vino",
            onInput: (value) => ExtraMessage.UpdatedNote({ value })
          })
        ),
        model.error !== null && Alert(h, errorText(model.error)),
        (errors.name !== false || errors.amount !== false || errors.date !== false) &&
          Alert(h, "Revise los campos marcados arriba."),
        !closed && h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(busy)
          .children(model.submitting ? "Guardando…" : editing ? "Guardar cambios" : "Guardar extra")
      ),
    editing && !closed && DeleteBlock(h, model, form.name)
  )
})

const emptyForm = (): ExtraForm => ({ name: "", amount: "", date: costaRicaDate(new Date()), note: "" })

const toMonth = (monthId: string) => Leave.make({ to: AppRoute.Month.href({ params: { monthId } }) }).pipe(Command.asNoop)

export const ExtraPageNoDeps = ExtraDef.make({
  init: ($) => ({
    form: $.props.extraId === null ? emptyForm() : null,
    touched: false,
    missing: false,
    submitted: false,
    submitting: false,
    confirmingDelete: false,
    deleting: false,
    error: null,
    deleteError: null
  }),
  update: {
    LoadedExtraList: ($, { entries }) => {
      if ($.model.touched || $.model.deleting || $.props.extraId === null) return $.model
      const entry = entries.find((x) => x.id === $.props.extraId)
      return entry === undefined
        ? $.evolve({ missing: true })
        : $.evolve({
          missing: false,
          form: {
            name: entry.name,
            amount: colonesField(entry.amountCrc),
            date: entry.receivedOn ?? "",
            note: entry.note ?? ""
          }
        })
    },
    UpdatedName: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, name: value }) }),
    UpdatedAmount: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, amount: value }) }),
    UpdatedDate: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, date: value }) }),
    UpdatedNote: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, note: value }) }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.submitting) return $.model
      const errors = validate(form, true)
      const amount = parseColones(form.amount)
      if (errors.name !== false || errors.amount !== false || errors.date !== false || amount === undefined) {
        return $.evolve({ submitted: true })
      }
      const note = form.note.trim()
      return $.evolve({ submitted: true, submitting: true, error: null }).run(
        SaveExtra.make({
          monthId: $.props.monthId,
          extraId: $.props.extraId,
          name: form.name.trim(),
          amountCrc: amount,
          receivedOn: form.date,
          note: note === "" ? null : note
        })
      )
    },
    SucceededSaveExtra: ($) => $.evolve({ submitting: false }).run(toMonth($.props.monthId)),
    FailedSaveExtra: ($, { error }) => $.evolve({ submitting: false, error }),
    ClickedDelete: ($) => $.evolve({ confirmingDelete: true, deleteError: null }),
    ClickedCancelDelete: ($) => $.evolve({ confirmingDelete: false, deleteError: null }),
    ClickedConfirmDelete: ($) =>
      $.model.deleting || $.props.extraId === null
        ? $.model
        : $.evolve({ deleting: true, deleteError: null }).run(DeleteExtra.make({ extraId: $.props.extraId })),
    SucceededDeleteExtra: ($) => $.evolve({ deleting: false }).run(toMonth($.props.monthId)),
    FailedDeleteExtra: ($, { error }) => $.evolve({ deleting: false, deleteError: error })
  },
  head: ({ props }) => [Head.title(title(props.extraId))],
  view: (h, model) => {
    const back = AppRoute.Month.href({ params: { monthId: h.props.monthId } })
    return Page(h, title(h.props.extraId)).children(
      PageHeader(h, { title: title(h.props.extraId) }).children(TextLink(h, back).children("Cancelar")),
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) =>
          model.missing
            ? h.section.class("card").attr("data-testid", "extra-missing").children(
              h.span.class("card__title").children("Este extra ya no está en el mes."),
              h.span.class("small muted").children("Puede que se haya eliminado. Queda en el historial del mes."),
              h.a.class("btn btn--outline").attr("href", back).children("Volver al mes")
            )
            : AsyncResult.isFailure(h.queries.entries)
            ? Alert(h, "No se pudo cargar el extra.")
            : model.form === null
            ? Loading(h)
            : Form(h, model, model.form, value)
      })
    )
  }
})

export const ExtraPage = ExtraPageNoDeps.pipe(
  Component.provide([GetMonthView.layer, ListExtraIncome.layer, SaveExtra.layer, DeleteExtra.layer, Leave.layer])
)
