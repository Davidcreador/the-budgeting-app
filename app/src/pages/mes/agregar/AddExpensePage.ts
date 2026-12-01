// "Agregar gasto" (#/mes/:monthId/agregar?slot=30|15): concepto, monto, which split pays it
// (labelled with the split's real date), salary or extra, note, and "Repetir cada mes"
// (add_expense with repeat: also creates the base expense). Saving returns to the month.
import { Backend } from "#backend/Backend"
import { BackendError, FundedBy, type MonthView } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { dayMonth, parseColones, typedColones } from "#domain/Format"
import { GetMonthView } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  Alert,
  ChoiceGroup,
  ClosedNotice,
  Loading,
  Page,
  PageHeader,
  SwitchRow,
  TextField,
  TextLink
} from "#components/Ui"
import { AppRoute } from "../../../routes.ts"
import { Leave } from "../../../pwa/back.ts"

const SlotKey = Schema.Literals(["30", "15"])
type SlotKey = typeof SlotKey.Type

export const AddExpenseMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  UpdatedAmount: { value: Schema.String },
  PickedSlot: { slot: SlotKey },
  PickedFundedBy: { fundedBy: FundedBy },
  UpdatedNote: { value: Schema.String },
  ToggledRepeat: {},
  SubmittedForm: {},
  SucceededAddExpense: {},
  FailedAddExpense: { error: BackendError }
})

export class AddExpense extends Command.Service<AddExpense>()("budget/AddExpense", {
  args: {
    payPeriodId: Schema.String,
    name: Schema.String,
    amountCrc: Schema.Number,
    fundedBy: FundedBy,
    note: Schema.NullOr(Schema.String),
    repeatMonthly: Schema.Boolean
  },
  success: AddExpenseMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => (input) =>
      backend.addExpense(input).pipe(
        Effect.match({
          onSuccess: () => AddExpenseMessage.SucceededAddExpense(),
          onFailure: (error) => AddExpenseMessage.FailedAddExpense({ error })
        })
      )
    )
  )
}

const AddExpenseModel = Schema.Struct({
  name: Schema.String,
  amount: Schema.String,
  slot: SlotKey,
  fundedBy: FundedBy,
  note: Schema.String,
  repeat: Schema.Boolean,
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.NullOr(BackendError)
})
type AddExpenseModel = typeof AddExpenseModel.Type


const nameError = (m: AddExpenseModel) => m.submitted && m.name.trim() === "" && "Escriba el concepto."
const amountError = (m: AddExpenseModel) => {
  if (!m.submitted) return false
  const n = parseColones(m.amount)
  return n === undefined || n <= 0 ? "Escriba el monto en colones (mayor que cero)." : false
}

const payPeriodOf = (view: MonthView, slot: SlotKey) => view.payPeriods.find((p) => String(p.slot) === slot)

const AddExpenseDef = Html.component({
  name: "AddExpensePage",
  props: Schema.Struct({ monthId: Schema.String, slot: Schema.NullOr(SlotKey) }),
  model: AddExpenseModel,
  message: AddExpenseMessage,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) }
  }
})

const Form = AddExpenseDef.fragment((h, model: AddExpenseModel, view: MonthView) => {
  const closed = view.summary.closedAt !== null
  const nError = nameError(model)
  const aError = amountError(model)
  return h.form.class("stack").attr("aria-label", "Agregar gasto").attr("novalidate", "")
    .on("submit", AddExpenseMessage.SubmittedForm()).children(
      closed && ClosedNotice(h),
      h.fieldset.class("plain").disabled(closed || model.submitting).children(
        TextField(h, {
          id: "concepto",
          label: "Concepto",
          value: model.name,
          placeholder: "Ej. Marchamo",
          error: nError,
          onInput: (value) => AddExpenseMessage.UpdatedName({ value })
        }),
        TextField(h, {
          id: "monto",
          label: "Monto (₡)",
          value: model.amount,
          placeholder: "0",
          inputMode: "numeric",
          big: true,
          error: aError,
          onInput: (value) => AddExpenseMessage.UpdatedAmount({ value: typedColones(value) })
        }),
        ChoiceGroup(h, {
          label: "¿Cuándo se paga?",
          testId: "pick-slot",
          choices: view.payPeriods.map((p) => {
            const slot: SlotKey = p.slot === 30 ? "30" : "15"
            return {
              key: slot,
              label: dayMonth(p.payDate),
              pressed: model.slot === slot,
              onClick: AddExpenseMessage.PickedSlot({ slot })
            }
          })
        }),
        ChoiceGroup(h, {
          label: "Se paga con",
          testId: "pick-funded-by",
          choices: [
            { key: "salary", label: "Salario", pressed: model.fundedBy === "salary", onClick: AddExpenseMessage.PickedFundedBy({ fundedBy: "salary" }) },
            { key: "extra", label: "Extra", pressed: model.fundedBy === "extra", onClick: AddExpenseMessage.PickedFundedBy({ fundedBy: "extra" }) }
          ]
        }),
        TextField(h, {
          id: "nota",
          label: "Nota (opcional)",
          value: model.note,
          placeholder: "Ej. Sube en enero",
          onInput: (value) => AddExpenseMessage.UpdatedNote({ value })
        }),
        SwitchRow(h, {
          label: "Repetir cada mes",
          description: "Se agrega a los gastos base",
          checked: model.repeat,
          onClick: AddExpenseMessage.ToggledRepeat()
        })
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      (nError !== false || aError !== false) && Alert(h, "Revise los campos marcados arriba."),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(closed || model.submitting)
        .children(model.submitting ? "Guardando…" : "Guardar")
    )
})

export const AddExpensePageNoDeps = AddExpenseDef.make({
  init: ($) => ({
    name: "",
    amount: "",
    slot: $.props.slot ?? "30",
    fundedBy: "salary",
    note: "",
    repeat: false,
    submitted: false,
    submitting: false,
    error: null
  }),
  update: {
    UpdatedName: ($, { value }) => $.evolve({ name: value }),
    UpdatedAmount: ($, { value }) => $.evolve({ amount: value }),
    PickedSlot: ($, { slot }) => $.evolve({ slot }),
    PickedFundedBy: ($, { fundedBy }) => $.evolve({ fundedBy }),
    UpdatedNote: ($, { value }) => $.evolve({ note: value }),
    ToggledRepeat: ($) => $.evolve({ repeat: (r) => !r }),
    SubmittedForm: ($) => {
      if ($.model.submitting || !AsyncResult.isSuccess($.queries.view)) return $.model
      const view = $.queries.view.value
      const next = { ...$.model, submitted: true }
      const amount = parseColones($.model.amount)
      const period = payPeriodOf(view, $.model.slot)
      if (nameError(next) !== false || amountError(next) !== false || amount === undefined || period === undefined) {
        return $.evolve({ submitted: true })
      }
      const note = $.model.note.trim()
      return $.evolve({ submitted: true, submitting: true, error: null }).run(
        AddExpense.make({
          payPeriodId: period.id,
          name: $.model.name.trim(),
          amountCrc: amount,
          fundedBy: $.model.fundedBy,
          note: note === "" ? null : note,
          repeatMonthly: $.model.repeat
        })
      )
    },
    SucceededAddExpense: ($) =>
      $.evolve({ submitting: false }).run(
        Leave.make({ to: AppRoute.Month.href({ params: { monthId: $.props.monthId } }) }).pipe(Command.asNoop)
      ),
    FailedAddExpense: ($, { error }) => $.evolve({ submitting: false, error })
  },
  head: () => [Head.title("Agregar gasto")],
  view: (h, model) =>
    Page(h, "Agregar gasto").children(
      PageHeader(h, { title: "Agregar gasto" }).children(
        TextLink(h, AppRoute.Month.href({ params: { monthId: h.props.monthId } })).children("Cancelar")
      ),
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => Form(h, model, value)
      })
    )
})

export const AddExpensePage = AddExpensePageNoDeps.pipe(Component.provide([GetMonthView.layer, AddExpense.layer, Leave.layer]))
