// "Editar mes" (#/mes/:monthId/editar): which month it is, its name, salary in USD, planned BAC rate and
// its date, both pay dates, and the subscriptions note in USD (informational, never in totals).
// Saved in ONE transaction by update_month_details (Backend.updateMonthDetails).
import { Backend } from "#backend/Backend"
import { BackendError, type MonthView as MonthViewT, MonthView } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, monthLabel, monthOfLabel, numberField, parseAmount } from "#domain/Format"
import { GetMonthView, PreviewSalary } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ClosedNotice, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../../routes.ts"
import { Leave } from "../../../pwa/back.ts"

export const EditMonthMessage = UiSchema.TaggedEnum({
  LoadedMonth: { view: MonthView },
  UpdatedField: {
    field: Schema.Literals(["month", "label", "salary", "rate", "rateDate", "payDate30", "payDate15", "subs"]),
    value: Schema.String
  },
  SubmittedForm: {},
  SucceededSaveMonth: {},
  FailedSaveMonth: { error: BackendError }
})

export class SaveMonth extends Command.Service<SaveMonth>()("budget/SaveMonth", {
  args: {
    monthId: Schema.String,
    label: Schema.String,
    periodStart: Schema.String,
    salaryUsd: Schema.Number,
    exchangeRate: Schema.Number,
    rateDate: Schema.NullOr(Schema.String),
    subsUsd: Schema.NullOr(Schema.Number),
    payDate30: Schema.String,
    payDate15: Schema.String
  },
  success: EditMonthMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId, ...input }) =>
      backend.updateMonthDetails(monthId, input).pipe(
        Effect.match({
          onSuccess: () => EditMonthMessage.SucceededSaveMonth(),
          onFailure: (error) => EditMonthMessage.FailedSaveMonth({ error })
        })
      )
    )
  )
}

const MonthForm = Schema.Struct({
  month: Schema.String, // "YYYY-MM"
  label: Schema.String,
  salary: Schema.String,
  rate: Schema.String,
  rateDate: Schema.String,
  payDate30: Schema.String,
  payDate15: Schema.String,
  subs: Schema.String
})
type MonthForm = typeof MonthForm.Type
type Field = keyof MonthForm

const EditMonthModel = Schema.Struct({
  form: Schema.NullOr(MonthForm),
  /** The person changed something: later loads no longer replace the form. */
  touched: Schema.Boolean,
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.NullOr(BackendError)
})
type EditMonthModel = typeof EditMonthModel.Type

const isMonth = (s: string) => /^\d{4}-\d{2}$/.test(s)
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s)
const positive = (s: string) => {
  const n = parseAmount(s)
  return n !== undefined && n > 0 ? n : undefined
}

const validate = (form: MonthForm, submitted: boolean) => {
  const subs = form.subs.trim() === "" ? null : parseAmount(form.subs)
  return {
    month: submitted && !isMonth(form.month) && "Elija el mes.",
    label: submitted && form.label.trim() === "" && "Escriba el nombre del mes.",
    salary: submitted && positive(form.salary) === undefined && "Escriba el salario en dólares.",
    rate: submitted && positive(form.rate) === undefined && "Escriba el tipo de cambio de compra del BAC.",
    rateDate: submitted && form.rateDate !== "" && !isDate(form.rateDate) && "Elija una fecha o déjela vacía.",
    payDates: submitted && (!isDate(form.payDate30) || !isDate(form.payDate15)) && "Elija las dos fechas de pago.",
    subs: submitted && subs === undefined && "Escriba un monto en dólares o déjelo vacío."
  }
}

const formOf = (view: MonthViewT): MonthForm => {
  const s = view.summary
  const date = (slot: 30 | 15) => view.payPeriods.find((p) => p.slot === slot)?.payDate ?? ""
  return {
    month: s.periodStart.slice(0, 7),
    label: s.label,
    salary: numberField(s.salaryUsd),
    rate: numberField(s.exchangeRate),
    rateDate: s.rateDate ?? "",
    payDate30: date(30),
    payDate15: date(15),
    subs: s.subsUsd === null ? "" : numberField(s.subsUsd)
  }
}

/**
 * A field changed. Choosing another month also renames it when its name is a month's name
 * ("Enero 2027"); a name of one's own stays.
 */
const withField = (form: MonthForm, field: Field, value: string): MonthForm => ({
  ...form,
  ...(field === "month" && isMonth(value) && monthOfLabel(form.label) !== null ? { label: monthLabel(`${value}-01`) } : {}),
  [field]: value
})

const EditMonthDef = Html.component({
  name: "EditMonthPage",
  props: Schema.Struct({ monthId: Schema.String }),
  model: EditMonthModel,
  message: EditMonthMessage,
  queries: {
    view: {
      query: GetMonthView,
      args: ({ props }) => ({ monthId: props.monthId }),
      onChange: (result: AsyncResult.AsyncResult<MonthViewT, BackendError>) =>
        AsyncResult.isSuccess(result) ? EditMonthMessage.LoadedMonth({ view: result.value }) : undefined
    },
    preview: {
      query: PreviewSalary,
      debounce: "150 millis",
      args: ({ model }) => {
        const salary = model.form === null ? undefined : positive(model.form.salary)
        const rate = model.form === null ? undefined : positive(model.form.rate)
        return salary !== undefined && rate !== undefined ? { salaryUsd: salary, exchangeRate: rate } : undefined
      }
    }
  }
})

const Form = EditMonthDef.fragment((h, model: EditMonthModel, form: MonthForm, view: MonthViewT) => {
  const closed = view.summary.closedAt !== null
  const errors = validate(form, model.submitted)
  const field = (f: Field) => (value: string) => EditMonthMessage.UpdatedField({ field: f, value })
  const preview = h.queries.preview
  // Renaming a month does not move it: say so when the name is another month's.
  const named = monthOfLabel(form.label)
  const misnamed = isMonth(form.month) && named !== null && named !== form.month
  const anyError = Object.values(errors).some((e) => e !== false)
  return h.form.class("stack").attr("aria-label", "Editar mes").attr("novalidate", "")
    .on("submit", EditMonthMessage.SubmittedForm()).children(
      closed && ClosedNotice(h),
      h.fieldset.class("plain").disabled(closed || model.submitting).children(
        TextField(h, { id: "mes", label: "Mes", type: "month", value: form.month, error: errors.month, onInput: field("month") }),
        TextField(h, {
          id: "nombre", label: "Nombre del mes", value: form.label, error: errors.label,
          hint: misnamed
            ? `El nombre dice ${monthLabel(`${named}-01`)}, pero el mes es ${monthLabel(`${form.month}-01`)}. ` +
              "Si lo que está mal es el mes, cámbielo en \"Mes\"."
            : undefined,
          onInput: field("label")
        }),
        h.div.class("grid-2").children(
          TextField(h, {
            id: "salario", label: "Salario (USD)", value: form.salary, inputMode: "decimal", error: errors.salary,
            onInput: field("salary")
          }),
          TextField(h, {
            id: "tc", label: "Tipo de cambio BAC (plan)", value: form.rate, inputMode: "decimal", error: errors.rate,
            onInput: field("rate")
          })
        ),
        h.div.class("preview").attr("aria-live", "polite").children(
          h.span.class("preview__label").children("Salario en colones (plan)"),
          h.span.class("preview__value").attr("data-testid", "salary-preview").children(
            AsyncResult.isSuccess(preview) && !AsyncResult.isWaiting(preview) ? crc(preview.value)
            : AsyncResult.isWaiting(preview) ? "…" : "—"
          )
        ),
        TextField(h, {
          id: "tc-fecha", label: "Fecha del tipo de cambio", type: "date", value: form.rateDate, error: errors.rateDate,
          onInput: field("rateDate")
        }),
        h.div.class("grid-2").children(
          TextField(h, { id: "pago30", label: "Pago del 30", type: "date", value: form.payDate30, onInput: field("payDate30") }),
          TextField(h, { id: "pago15", label: "Pago del 15", type: "date", value: form.payDate15, onInput: field("payDate15") })
        ),
        errors.payDates !== false && h.span.class("field__error").children(errors.payDates),
        TextField(h, {
          id: "subs", label: "Suscripciones (USD, opcional)", value: form.subs, inputMode: "decimal", error: errors.subs,
          hint: "Solo informativo: se muestra junto al salario y no entra en ningún total.",
          onInput: field("subs")
        })
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      anyError && Alert(h, "Revise los campos marcados arriba."),
      !closed && h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.submitting)
        .children(model.submitting ? "Guardando…" : "Guardar cambios")
    )
})

export const EditMonthPageNoDeps = EditMonthDef.make({
  init: () => ({ form: null, touched: false, submitted: false, submitting: false, error: null }),
  update: {
    LoadedMonth: ($, { view }) => ($.model.touched ? $.model : $.evolve({ form: formOf(view) })),
    UpdatedField: ($, { field, value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : withField(f, field, value)) }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.submitting) return $.model
      const errors = validate(form, true)
      const salary = positive(form.salary)
      const rate = positive(form.rate)
      const subs = form.subs.trim() === "" ? null : parseAmount(form.subs)
      if (Object.values(errors).some((e) => e !== false) || salary === undefined || rate === undefined || subs === undefined) {
        return $.evolve({ submitted: true })
      }
      return $.evolve({ submitted: true, submitting: true, error: null }).run(
        SaveMonth.make({
          monthId: $.props.monthId,
          label: form.label.trim(),
          periodStart: `${form.month}-01`,
          salaryUsd: salary,
          exchangeRate: rate,
          rateDate: form.rateDate === "" ? null : form.rateDate,
          subsUsd: subs,
          payDate30: form.payDate30,
          payDate15: form.payDate15
        })
      )
    },
    SucceededSaveMonth: ($) =>
      $.evolve({ submitting: false }).run(
        Leave.make({ to: AppRoute.Month.href({ params: { monthId: $.props.monthId } }) }).pipe(Command.asNoop)
      ),
    FailedSaveMonth: ($, { error }) => $.evolve({ submitting: false, error })
  },
  head: () => [Head.title("Editar mes")],
  view: (h, model) =>
    Page(h, "Editar mes").children(
      PageHeader(h, { title: "Editar mes" }).children(
        TextLink(h, AppRoute.Month.href({ params: { monthId: h.props.monthId } })).children("Cancelar")
      ),
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => (model.form === null ? Loading(h) : Form(h, model, model.form, value))
      })
    )
})

export const EditMonthPage = EditMonthPageNoDeps.pipe(
  Component.provide([GetMonthView.layer, PreviewSalary.layer, SaveMonth.layer, Leave.layer])
)
