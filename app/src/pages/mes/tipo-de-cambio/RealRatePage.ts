// "Tipo de cambio real" (#/mes/:monthId/tipo-de-cambio): the BAC compra rate the salary was
// actually converted at, and its date. Once set, month_summary uses it for "Quedarían"
// (remaining_rate_source = 'actual'). It can be changed or cleared (back to the planned rate).
// The salary preview comes from the database rule salary_crc().
import { Backend } from "#backend/Backend"
import { BackendError, type MonthSummary, MonthView } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { costaRicaDate, crc, numberField, parseAmount, rate, usd } from "#domain/Format"
import { GetMonthView, PreviewSalary } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ClosedNotice, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../../routes.ts"
import { Leave } from "../../../pwa/back.ts"

export const RealRateMessage = UiSchema.TaggedEnum({
  LoadedMonth: { view: MonthView },
  UpdatedRate: { value: Schema.String },
  UpdatedDate: { value: Schema.String },
  SubmittedForm: {},
  ClickedClear: {},
  SucceededSaveRealRate: {},
  FailedSaveRealRate: { error: BackendError }
})

export class SaveRealRate extends Command.Service<SaveRealRate>()("budget/SaveRealRate", {
  args: { monthId: Schema.String, actualRate: Schema.NullOr(Schema.Number), actualRateDate: Schema.NullOr(Schema.String) },
  success: RealRateMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId, actualRate, actualRateDate }) =>
      backend.updateMonth(monthId, { actualRate, actualRateDate }).pipe(
        Effect.match({
          onSuccess: () => RealRateMessage.SucceededSaveRealRate(),
          onFailure: (error) => RealRateMessage.FailedSaveRealRate({ error })
        })
      )
    )
  )
}

const RealRateForm = Schema.Struct({ rate: Schema.String, date: Schema.String })
type RealRateForm = typeof RealRateForm.Type

const RealRateModel = Schema.Struct({
  form: Schema.NullOr(RealRateForm),
  /** The person changed something: later loads no longer replace the form. */
  touched: Schema.Boolean,
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.NullOr(BackendError)
})
type RealRateModel = typeof RealRateModel.Type

const parsedRate = (form: RealRateForm) => {
  const n = parseAmount(form.rate)
  return n !== undefined && n > 0 ? n : undefined
}


const RealRateDef = Html.component({
  name: "RealRatePage",
  props: Schema.Struct({ monthId: Schema.String }),
  model: RealRateModel,
  message: RealRateMessage,
  queries: {
    view: {
      query: GetMonthView,
      args: ({ props }) => ({ monthId: props.monthId }),
      onChange: (result: AsyncResult.AsyncResult<MonthView, BackendError>) =>
        AsyncResult.isSuccess(result) ? RealRateMessage.LoadedMonth({ view: result.value }) : undefined
    },
    preview: {
      query: PreviewSalary,
      debounce: "150 millis",
      args: ({ model, queries }) => {
        const r = model.form === null ? undefined : parsedRate(model.form)
        return r !== undefined && AsyncResult.isSuccess(queries.view)
          ? { salaryUsd: queries.view.value.summary.salaryUsd, exchangeRate: r }
          : undefined
      }
    }
  }
})

const Form = RealRateDef.fragment((h, model: RealRateModel, form: RealRateForm, s: MonthSummary) => {
  const closed = s.closedAt !== null
  const rateError = model.submitted && parsedRate(form) === undefined && "Escriba el tipo de cambio de compra del BAC."
  const dateError = model.submitted && !/^\d{4}-\d{2}-\d{2}$/.test(form.date) && "Elija la fecha."
  const preview = h.queries.preview
  return h.form.class("stack").attr("aria-label", "Tipo de cambio real").attr("novalidate", "")
    .on("submit", RealRateMessage.SubmittedForm()).children(
      h.p.class("muted").children(
        `Plan: ${usd(s.salaryUsd)} × ₡${rate(s.exchangeRate)} = ${crc(s.salaryCrcPlanned)}. ` +
          "Cuando llegue el salario, anote el tipo de compra del BAC de ese día. \"Quedarían\" se calcula con él."
      ),
      closed && ClosedNotice(h),
      h.fieldset.class("plain").disabled(closed || model.submitting).children(
        h.div.class("grid-2").children(
          TextField(h, {
            id: "tc-real",
            label: "Tipo de cambio real",
            value: form.rate,
            placeholder: rate(s.exchangeRate),
            inputMode: "decimal",
            error: rateError,
            onInput: (value) => RealRateMessage.UpdatedRate({ value })
          }),
          TextField(h, {
            id: "tc-fecha",
            label: "Fecha",
            type: "date",
            value: form.date,
            error: dateError,
            onInput: (value) => RealRateMessage.UpdatedDate({ value })
          })
        ),
        h.div.class("preview").attr("aria-live", "polite").children(
          h.span.class("preview__label").children("Salario real en colones"),
          h.span.class("preview__value").attr("data-testid", "real-salary-preview").children(
            AsyncResult.isSuccess(preview) && !AsyncResult.isWaiting(preview) && parsedRate(form) !== undefined
              ? crc(preview.value)
              : AsyncResult.isWaiting(preview)
              ? "…"
              : "—"
          )
        )
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      !closed && h.div.class("form-actions").children(
        h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.submitting)
          .children(model.submitting ? "Guardando…" : "Guardar tipo de cambio real"),
        s.actualRate !== null &&
          h.button.class("btn btn--danger-text").attr("type", "button").disabled(model.submitting)
            .on("click", RealRateMessage.ClickedClear()).children("Quitar el tipo de cambio real"),
        s.actualRate !== null &&
          h.span.class("small muted center").children("Al quitarlo, \"Quedarían\" vuelve a usar el tipo de cambio del plan.")
      )
    )
})

const backToMonth = (monthId: string) => Leave.make({ to: AppRoute.Month.href({ params: { monthId } }) }).pipe(Command.asNoop)

export const RealRatePageNoDeps = RealRateDef.make({
  init: () => ({ form: null, touched: false, submitted: false, submitting: false, error: null }),
  update: {
    LoadedMonth: ($, { view }) =>
      $.model.touched
        ? $.model
        : $.evolve({
          form: {
            rate: view.summary.actualRate === null ? "" : numberField(view.summary.actualRate),
            date: view.summary.actualRateDate ?? costaRicaDate(new Date())
          }
        }),
    UpdatedRate: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, rate: value }) }),
    UpdatedDate: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, date: value }) }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.submitting) return $.model
      const r = parsedRate(form)
      if (r === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return $.evolve({ submitted: true })
      return $.evolve({ submitted: true, submitting: true, error: null }).run(
        SaveRealRate.make({ monthId: $.props.monthId, actualRate: r, actualRateDate: form.date })
      )
    },
    ClickedClear: ($) =>
      $.model.submitting
        ? $.model
        : $.evolve({ submitting: true, error: null }).run(
          SaveRealRate.make({ monthId: $.props.monthId, actualRate: null, actualRateDate: null })
        ),
    SucceededSaveRealRate: ($) => $.evolve({ submitting: false }).run(backToMonth($.props.monthId)),
    FailedSaveRealRate: ($, { error }) => $.evolve({ submitting: false, error })
  },
  head: () => [Head.title("Tipo de cambio real")],
  view: (h, model) =>
    Page(h, "Tipo de cambio real").children(
      PageHeader(h, { title: "Tipo de cambio real" }).children(
        TextLink(h, AppRoute.Month.href({ params: { monthId: h.props.monthId } })).children("Cancelar")
      ),
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => (model.form === null ? Loading(h) : Form(h, model, model.form, value.summary))
      })
    )
})

export const RealRatePage = RealRatePageNoDeps.pipe(
  Component.provide([GetMonthView.layer, PreviewSalary.layer, SaveRealRate.layer, Leave.layer])
)
