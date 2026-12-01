// "Editar gasto" (#/mes/:monthId/gasto/:expenseId), opened by tapping a row on Mes.
// Same fields as Agregar gasto, prefilled, plus "Pagado" with "Monto real" (only while paid;
// unmarking paid clears it, as the database does), the expense's own history ("Cambios de
// este gasto", old value crossed out -> new, who, when) and "Eliminar gasto" with an
// in-page confirmation. "Guardar cambios" is ONE write (Backend.saveExpense): all or nothing.
import { Backend } from "#backend/Backend"
import {
  BackendError,
  Expense,
  FundedBy,
  type HistoryEntry,
  type MonthView
} from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { colonesField, dayMonth, parseColones, typedColones } from "#domain/Format"
import { changeByline, describeChange } from "#domain/HistoryText"
import { GetExpense, GetMonthHistory, GetMonthView } from "#queries/BudgetQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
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
import { ChangeList } from "#components/ChangeList"
import { AppRoute } from "../../../routes.ts"

const SlotKey = Schema.Literals(["30", "15"])
type SlotKey = typeof SlotKey.Type

export const EditExpenseMessage = UiSchema.TaggedEnum({
  LoadedExpense: { expense: Expense },
  UpdatedName: { value: Schema.String },
  UpdatedAmount: { value: Schema.String },
  ToggledPaid: {},
  UpdatedActual: { value: Schema.String },
  PickedSlot: { slot: SlotKey },
  PickedFundedBy: { fundedBy: FundedBy },
  UpdatedNote: { value: Schema.String },
  SubmittedForm: {},
  SucceededSaveExpense: {},
  FailedSaveExpense: { error: BackendError },
  ClickedDelete: {},
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDeleteExpense: {},
  FailedDeleteExpense: { error: BackendError }
})

export class SaveExpense extends Command.Service<SaveExpense>()("budget/SaveExpense", {
  args: {
    expenseId: Schema.String,
    name: Schema.String,
    amountCrc: Schema.Number,
    fundedBy: FundedBy,
    note: Schema.NullOr(Schema.String),
    payPeriodId: Schema.String,
    paid: Schema.Boolean,
    actualAmountCrc: Schema.NullOr(Schema.Number)
  },
  success: EditExpenseMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ expenseId, ...edit }) =>
      backend.saveExpense(expenseId, edit).pipe(
        Effect.match({
          onSuccess: () => EditExpenseMessage.SucceededSaveExpense(),
          onFailure: (error) => EditExpenseMessage.FailedSaveExpense({ error })
        })
      )
    )
  )
}

export class DeleteExpense extends Command.Service<DeleteExpense>()("budget/DeleteExpense", {
  args: { expenseId: Schema.String },
  success: EditExpenseMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ expenseId }) =>
      backend.deleteExpense(expenseId).pipe(
        Effect.match({
          onSuccess: () => EditExpenseMessage.SucceededDeleteExpense(),
          onFailure: (error) => EditExpenseMessage.FailedDeleteExpense({ error })
        })
      )
    )
  )
}

const ExpenseForm = Schema.Struct({
  name: Schema.String,
  amount: Schema.String,
  paid: Schema.Boolean,
  actual: Schema.String,
  slot: SlotKey,
  fundedBy: FundedBy,
  note: Schema.String
})
type ExpenseForm = typeof ExpenseForm.Type

const EditExpenseModel = Schema.Struct({
  form: Schema.NullOr(ExpenseForm),
  /** The person changed something: later loads no longer replace the form. */
  touched: Schema.Boolean,
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  confirmingDelete: Schema.Boolean,
  deleting: Schema.Boolean,
  error: Schema.NullOr(BackendError),
  deleteError: Schema.NullOr(BackendError)
})
type EditExpenseModel = typeof EditExpenseModel.Type

const formOf = (e: Expense): ExpenseForm => ({
  name: e.name,
  amount: colonesField(e.amountCrc),
  paid: e.paidAt !== null,
  actual: e.actualAmountCrc === null ? "" : colonesField(e.actualAmountCrc),
  slot: e.slot === 30 ? "30" : "15",
  fundedBy: e.fundedBy,
  note: e.note ?? ""
})

const AppNavigation = Router.navigable(AppRoute)

interface Errors {
  readonly name: string | false
  readonly amount: string | false
  readonly actual: string | false
}

const validate = (form: ExpenseForm, submitted: boolean): Errors => {
  if (!submitted) return { name: false, amount: false, actual: false }
  const amount = parseColones(form.amount)
  const actual = parseColones(form.actual)
  return {
    name: form.name.trim() === "" && "Escriba el concepto.",
    amount: (amount === undefined || amount <= 0) && "Escriba el monto en colones (mayor que cero).",
    actual: form.paid && form.actual.trim() !== "" && (actual === undefined || actual <= 0) &&
      "Escriba el monto real en colones, o déjelo vacío si fue igual al plan."
  }
}

const EditExpenseDef = Html.component({
  name: "EditExpensePage",
  props: Schema.Struct({ monthId: Schema.String, expenseId: Schema.String }),
  model: EditExpenseModel,
  message: EditExpenseMessage,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) },
    expense: {
      query: GetExpense,
      args: ({ props }) => ({ expenseId: props.expenseId }),
      onChange: (result: AsyncResult.AsyncResult<Expense, BackendError>) =>
        AsyncResult.isSuccess(result) ? EditExpenseMessage.LoadedExpense({ expense: result.value }) : undefined
    },
    history: { query: GetMonthHistory, args: ({ props }) => ({ monthId: props.monthId }) }
  }
})

const updateForm = (model: EditExpenseModel, f: (form: ExpenseForm) => ExpenseForm): EditExpenseModel =>
  model.form === null ? model : { ...model, form: f(model.form), touched: true }

const History = EditExpenseDef.fragment((h, view: MonthView) => {
  const ownChanges = (entries: ReadonlyArray<HistoryEntry>) =>
    entries.filter((e) => e.tableName === "expenses" && e.rowId === h.props.expenseId)
  const payPeriodLabel = (id: string) => {
    const p = view.payPeriods.find((x) => x.id === id)
    return p === undefined ? undefined : dayMonth(p.payDate)
  }
  return h.section.class("split").attr("aria-labelledby", "changes-title").attr("data-testid", "expense-changes").children(
    h.div.class("split__head").children(
      h.h2.class("section-title").attr("id", "changes-title").children("Cambios de este gasto"),
      h.a.class("text-link").attr("href", AppRoute.MonthHistory.href({ params: { monthId: h.props.monthId } }))
        .children("Ver todo")
    ),
    AsyncResult.match(h.queries.history, {
      onInitial: () => Loading(h, "Cargando cambios…"),
      onFailure: () => Alert(h, "No se pudieron cargar los cambios."),
      onSuccess: ({ value }) => {
        const mine = ownChanges(value)
        return mine.length === 0
          ? h.p.class("card muted").children("Sin cambios todavía.")
          : ChangeList(h, mine.slice(0, 5).map((entry) => ({
            key: String(entry.id),
            lines: describeChange(entry, { payPeriodLabel }),
            byline: changeByline(entry)
          })))
      }
    })
  )
})

const DeleteBlock = EditExpenseDef.fragment((h, model: EditExpenseModel, name: string) =>
  model.confirmingDelete
    ? h.div.class("confirm").attr("role", "group").attr("aria-labelledby", "confirm-title").attr("data-testid", "confirm-delete")
      .children(
        h.strong.attr("id", "confirm-title").children(`¿Eliminar «${name}»?`),
        h.span.class("small muted").children(
          "Sale del mes y de los totales. Queda en el historial y se puede restaurar."
        ),
        model.deleteError !== null && Alert(h, errorText(model.deleteError)),
        h.div.class("confirm__buttons").children(
          h.button.class("btn btn--outline").attr("type", "button").disabled(model.deleting)
            .on("click", EditExpenseMessage.ClickedCancelDelete()).children("No, volver"),
          h.button.class("btn btn--danger").attr("type", "button").disabled(model.deleting)
            .on("click", EditExpenseMessage.ClickedConfirmDelete()).children(model.deleting ? "Eliminando…" : "Sí, eliminar")
        )
      )
    : h.div.class("form-actions").children(
      h.button.class("btn btn--danger-text").attr("type", "button").disabled(model.submitting)
        .on("click", EditExpenseMessage.ClickedDelete()).children("Eliminar gasto"),
      h.span.class("small muted center").children("Si lo elimina, queda en el historial y se puede restaurar.")
    ))

const Form = EditExpenseDef.fragment((h, model: EditExpenseModel, form: ExpenseForm, view: MonthView) => {
  const closed = view.summary.closedAt !== null
  const errors = validate(form, model.submitted)
  const busy = model.submitting || model.deleting
  return h.div.class("stack").children(
    h.form.class("stack").attr("aria-label", "Editar gasto").attr("novalidate", "")
      .on("submit", EditExpenseMessage.SubmittedForm()).children(
        closed && ClosedNotice(h),
        h.fieldset.class("plain").disabled(closed || busy).children(
          TextField(h, {
            id: "concepto",
            label: "Concepto",
            value: form.name,
            error: errors.name,
            onInput: (value) => EditExpenseMessage.UpdatedName({ value })
          }),
          TextField(h, {
            id: "monto",
            label: "Monto (₡)",
            value: form.amount,
            inputMode: "numeric",
            big: true,
            error: errors.amount,
            onInput: (value) => EditExpenseMessage.UpdatedAmount({ value: typedColones(value) })
          }),
          h.div.class("paid-box").children(
            SwitchRow(h, {
              label: "Pagado",
              description: "Márquelo cuando salga de la cuenta",
              checked: form.paid,
              onClick: EditExpenseMessage.ToggledPaid()
            }),
            TextField(h, {
              id: "real",
              label: "Monto real (₡)",
              value: form.actual,
              inputMode: "numeric",
              placeholder: form.paid ? "Igual al plan" : "Primero márquelo pagado",
              disabled: !form.paid,
              error: errors.actual,
              hint: "Si costó distinto, el plan y lo real quedan guardados los dos.",
              onInput: (value) => EditExpenseMessage.UpdatedActual({ value: typedColones(value) })
            })
          ),
          ChoiceGroup(h, {
            label: "¿Cuándo se paga?",
            testId: "pick-slot",
            choices: view.payPeriods.map((p) => {
              const slot: SlotKey = p.slot === 30 ? "30" : "15"
              return {
                key: slot,
                label: dayMonth(p.payDate),
                pressed: form.slot === slot,
                onClick: EditExpenseMessage.PickedSlot({ slot })
              }
            })
          }),
          ChoiceGroup(h, {
            label: "Se paga con",
            testId: "pick-funded-by",
            choices: [
              { key: "salary", label: "Salario", pressed: form.fundedBy === "salary", onClick: EditExpenseMessage.PickedFundedBy({ fundedBy: "salary" }) },
              { key: "extra", label: "Extra", pressed: form.fundedBy === "extra", onClick: EditExpenseMessage.PickedFundedBy({ fundedBy: "extra" }) }
            ]
          }),
          TextField(h, {
            id: "nota",
            label: "Nota (opcional)",
            value: form.note,
            placeholder: "Agregar una nota",
            onInput: (value) => EditExpenseMessage.UpdatedNote({ value })
          })
        ),
        model.error !== null && Alert(h, errorText(model.error)),
        (errors.name !== false || errors.amount !== false || errors.actual !== false) &&
          Alert(h, "Revise los campos marcados arriba."),
        !closed && h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(busy)
          .children(model.submitting ? "Guardando…" : "Guardar cambios")
      ),
    History(h, view),
    !closed && DeleteBlock(h, model, form.name)
  )
})

export const EditExpensePageNoDeps = EditExpenseDef.make({
  init: () => ({
    form: null,
    touched: false,
    submitted: false,
    submitting: false,
    confirmingDelete: false,
    deleting: false,
    error: null,
    deleteError: null
  }),
  update: {
    // Loads fill the form until the person changes something (a cached value may arrive
    // first and the fresh one right after); from then on what they typed stays.
    LoadedExpense: ($, { expense }) => ($.model.touched ? $.model : $.evolve({ form: formOf(expense) })),
    UpdatedName: ($, { value }) => updateForm($.model, (f) => ({ ...f, name: value })),
    UpdatedAmount: ($, { value }) => updateForm($.model, (f) => ({ ...f, amount: value })),
    // Unmarking paid clears the real amount, as the database rule does.
    ToggledPaid: ($) => updateForm($.model, (f) => ({ ...f, paid: !f.paid, actual: f.paid ? "" : f.actual })),
    UpdatedActual: ($, { value }) => updateForm($.model, (f) => ({ ...f, actual: value })),
    PickedSlot: ($, { slot }) => updateForm($.model, (f) => ({ ...f, slot })),
    PickedFundedBy: ($, { fundedBy }) => updateForm($.model, (f) => ({ ...f, fundedBy })),
    UpdatedNote: ($, { value }) => updateForm($.model, (f) => ({ ...f, note: value })),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.submitting || !AsyncResult.isSuccess($.queries.view)) return $.model
      const errors = validate(form, true)
      const amount = parseColones(form.amount)
      const period = $.queries.view.value.payPeriods.find((p) => String(p.slot) === form.slot)
      if (errors.name !== false || errors.amount !== false || errors.actual !== false || amount === undefined || period === undefined) {
        return $.evolve({ submitted: true })
      }
      const note = form.note.trim()
      return $.evolve({ submitted: true, submitting: true, error: null }).run(
        SaveExpense.make({
          expenseId: $.props.expenseId,
          name: form.name.trim(),
          amountCrc: amount,
          fundedBy: form.fundedBy,
          note: note === "" ? null : note,
          payPeriodId: period.id,
          paid: form.paid,
          actualAmountCrc: form.paid ? parseColones(form.actual) ?? null : null
        })
      )
    },
    SucceededSaveExpense: ($) =>
      $.evolve({ submitting: false }).run(
        AppNavigation.Month.push({ params: { monthId: $.props.monthId } }).pipe(Command.asNoop)
      ),
    FailedSaveExpense: ($, { error }) => $.evolve({ submitting: false, error }),
    ClickedDelete: ($) => $.evolve({ confirmingDelete: true, deleteError: null }),
    ClickedCancelDelete: ($) => $.evolve({ confirmingDelete: false, deleteError: null }),
    ClickedConfirmDelete: ($) =>
      $.model.deleting
        ? $.model
        : $.evolve({ deleting: true, deleteError: null }).run(DeleteExpense.make({ expenseId: $.props.expenseId })),
    SucceededDeleteExpense: ($) =>
      $.evolve({ deleting: false }).run(
        AppNavigation.Month.push({ params: { monthId: $.props.monthId } }).pipe(Command.asNoop)
      ),
    FailedDeleteExpense: ($, { error }) => $.evolve({ deleting: false, deleteError: error })
  },
  head: () => [Head.title("Editar gasto")],
  view: (h, model) => {
    const back = AppRoute.Month.href({ params: { monthId: h.props.monthId } })
    const failure = (result: AsyncResult.AsyncResult<unknown, BackendError>) =>
      AsyncResult.isFailure(result)
        ? result.cause.reasons.find((r) => r._tag === "Fail")?.error
        : undefined
    const loadError = failure(h.queries.expense) ?? failure(h.queries.view)
    const expense = h.queries.expense
    const view = h.queries.view
    return Page(h, "Editar gasto").children(
      PageHeader(h, { title: "Editar gasto" }).children(TextLink(h, back).children("Cancelar")),
      loadError !== undefined
        ? Alert(h, errorText(loadError))
        : AsyncResult.isFailure(expense) || AsyncResult.isFailure(view)
        ? Alert(h, "No se pudo cargar el gasto.")
        : !AsyncResult.isSuccess(expense) || !AsyncResult.isSuccess(view) || model.form === null
        ? Loading(h)
        : expense.value.deletedAt !== null
        ? h.section.class("card").attr("data-testid", "deleted-notice").children(
          h.span.class("card__title").children(`«${expense.value.name}» fue eliminado.`),
          h.span.class("small muted").children("Queda en el historial del mes, donde se puede restaurar."),
          h.a.class("btn btn--outline").attr("href", AppRoute.MonthHistory.href({ params: { monthId: h.props.monthId } }))
            .children("Ver historial")
        )
        : Form(h, model, model.form, view.value)
    )
  }
})

export const EditExpensePage = EditExpensePageNoDeps.pipe(
  Component.provide([GetMonthView.layer, GetExpense.layer, GetMonthHistory.layer, SaveExpense.layer, DeleteExpense.layer])
)
