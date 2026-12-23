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
import { errorText, undoErrorText } from "#domain/Errors"
import { colonesField, crc, dayMonth, parseColones, typedColones } from "#domain/Format"
import { changeByline, describeChange, historyKind, undoLabel } from "#domain/HistoryText"
import { GetExpense, GetMonthHistory, GetMonthView } from "#queries/BudgetQueries"
import { GetExpenseLists } from "#queries/GroceryQueries"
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
  Saved,
  SwitchRow,
  TextField,
  TextLink
} from "#components/Ui"
import { ChangeList } from "#components/ChangeList"
import { AppRoute } from "../../../routes.ts"
import { Leave } from "../../../pwa/back.ts"
import { finishedDetail, ListRow } from "../../super/pieces.ts"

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
  FailedDeleteExpense: { error: BackendError },
  ClickedUndo: { changeId: Schema.Number, label: Schema.String },
  SucceededUndo: { changeId: Schema.Number, label: Schema.String },
  FailedUndo: { changeId: Schema.Number, error: BackendError },
  ClickedRepeat: {},
  SucceededRepeat: {},
  FailedRepeat: { error: BackendError }
})

/** "Deshacer" / "Restaurar" on one of this expense's changes (undo_change). */
export class UndoExpenseChange extends Command.Service<UndoExpenseChange>()("budget/UndoExpenseChange", {
  args: { changeId: Schema.Number, label: Schema.String },
  success: EditExpenseMessage,
  group: ["changeId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ changeId, label }) =>
      backend.undoChange(changeId).pipe(
        Effect.match({
          onSuccess: () => EditExpenseMessage.SucceededUndo({ changeId, label }),
          onFailure: (error) => EditExpenseMessage.FailedUndo({ changeId, error })
        })
      )
    )
  )
}

/** "Repetir cada mes" on an existing expense (make_expense_repeat). */
export class MakeRepeat extends Command.Service<MakeRepeat>()("budget/MakeRepeat", {
  args: { expenseId: Schema.String },
  success: EditExpenseMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ expenseId }) =>
      backend.makeExpenseRepeat(expenseId).pipe(
        Effect.match({
          onSuccess: () => EditExpenseMessage.SucceededRepeat(),
          onFailure: (error) => EditExpenseMessage.FailedRepeat({ error })
        })
      )
    )
  )
}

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
  deleteError: Schema.NullOr(BackendError),
  undoDone: Schema.Array(Schema.Struct({ changeId: Schema.Number, label: Schema.String })),
  undoErrors: Schema.Array(Schema.Struct({ changeId: Schema.Number, error: BackendError })),
  repeating: Schema.Boolean,
  repeated: Schema.Boolean,
  repeatError: Schema.NullOr(BackendError)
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
    history: { query: GetMonthHistory, args: ({ props }) => ({ monthId: props.monthId }) },
    lists: { query: GetExpenseLists, args: ({ props }) => ({ expenseId: props.expenseId }) }
  }
})

const updateForm = (model: EditExpenseModel, f: (form: ExpenseForm) => ExpenseForm): EditExpenseModel =>
  model.form === null ? model : { ...model, form: f(model.form), touched: true }

/**
 * The shopping lists noted on this expense: together with what was put by hand they add up to its
 * real amount (expense_grocery_notes works out the parts). Nothing when there are none.
 */
const Lists = EditExpenseDef.fragment((h) => {
  const result = h.queries.lists
  if (!AsyncResult.isSuccess(result) || result.value.lists.length === 0) return h.section.attr("hidden", "")
  const { handCrc, lists, realCrc } = result.value
  const sum = (testId: string, label: string, amount: number, strong = false) =>
    h.div.class("row row--sum").attr("data-testid", testId).children(
      strong ? h.strong.children(label) : h.span.children(label),
      h.span.class("row__amount").children(crc(amount))
    )
  return h.section.class("split expense-lists").attr("aria-labelledby", "expense-lists-title").attr("data-testid", "expense-lists").children(
    h.h2.class("section-title").attr("id", "expense-lists-title").children(lists.length === 1 ? "La lista de este gasto" : "Las listas de este gasto"),
    h.div.class("rows").children(
      ...lists.map((l) => ListRow(h, l, { testId: "expense-list", detail: finishedDetail(l) })),
      handCrc !== null && handCrc !== 0 && sum("expense-by-hand", handCrc > 0 ? "Puesto a mano" : "Ajuste a mano", handCrc),
      realCrc !== null ? sum("expense-real", "Monto real", realCrc, true) : h.p.class("row muted small").children("El gasto está sin pagar.")
    )
  )
})

const History = EditExpenseDef.fragment((h, model: EditExpenseModel, view: MonthView) => {
  const closed = view.summary.closedAt !== null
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
          : ChangeList(h, mine.slice(0, 5).map((entry) => {
            const label = undoLabel(entry, closed)
            const undoneBy = entry.undoneBy === null ? undefined : value.find((e) => e.id === entry.undoneBy)
            const error = model.undoErrors.find((x) => x.changeId === entry.id)?.error ?? null
            const done = model.undoDone.find((x) => x.changeId === entry.id)?.label ?? null
            return {
              key: String(entry.id),
              lines: describeChange(entry, { payPeriodLabel }),
              byline: `${historyKind(entry)} · ${changeByline(entry)}`,
              note: undoneBy !== undefined ? `${undoneBy.action === "restored" ? "Restaurado" : "Deshecho"} después: ${changeByline(undoneBy)}` : undefined,
              undo: label === null
                ? (error !== null || done !== null
                  ? { label: "Deshacer" as const, target: entry.rowName ?? "", onClick: EditExpenseMessage.ClickedUndo({ changeId: entry.id, label: "Deshecho" }), busy: false, done, error: error !== null ? undoErrorText(error) : null }
                  : null)
                : {
                  label,
                  target: entry.rowName ?? "",
                  onClick: EditExpenseMessage.ClickedUndo({ changeId: entry.id, label: label === "Restaurar" ? "Restaurado" : "Deshecho" }),
                  busy: h.isRunning(UndoExpenseChange, { changeId: entry.id }),
                  done,
                  error: error !== null ? undoErrorText(error) : null
                }
            }
          }))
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

/** "Repetir cada mes": linked to a base expense (link to it), or a button to make it repeat. */
const RepeatBlock = EditExpenseDef.fragment((h, model: EditExpenseModel, expense: Expense, closed: boolean) =>
  expense.baseExpenseId !== null
    ? h.section.class("card").attr("data-testid", "repeat-linked").children(
      h.span.class("card__title").children("Se repite cada mes"),
      h.span.class("small muted").children(
        expense.baseSynced
          ? "Viene de los gastos base: si cambia el gasto base, este también cambia mientras no esté pagado."
          : "Viene de los gastos base, pero se cambió a mano en este mes: los cambios del gasto base no lo tocan."
      ),
      model.repeated && Saved(h, "Ahora se repite cada mes"),
      h.a.class("text-link").attr("data-testid", "base-expense-link")
        .attr("href", AppRoute.EditBaseExpense.href({ params: { baseId: expense.baseExpenseId }, search: { mes: h.props.monthId } }))
        .children("Ver el gasto base")
    )
    : closed
    ? h.span.attr("hidden", "")
    : h.section.class("card").attr("data-testid", "repeat-offer").children(
      h.span.class("card__title").children("Repetir cada mes"),
      h.span.class("small muted").children(
        "Lo agrega a los gastos base con este nombre, monto y pago, para que se copie solo en los meses nuevos."
      ),
      model.repeatError !== null && Alert(h, errorText(model.repeatError)),
      h.button.class("btn btn--accent-outline").attr("type", "button").disabled(model.repeating || model.submitting)
        .on("click", EditExpenseMessage.ClickedRepeat()).children(model.repeating ? "Guardando…" : "Repetir cada mes")
    ))

const Form = EditExpenseDef.fragment((h, model: EditExpenseModel, form: ExpenseForm, view: MonthView, expense: Expense) => {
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
    RepeatBlock(h, model, expense, closed),
    Lists(h),
    History(h, model, view),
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
    deleteError: null,
    undoDone: [],
    undoErrors: [],
    repeating: false,
    repeated: false,
    repeatError: null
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
        Leave.make({ to: AppRoute.Month.href({ params: { monthId: $.props.monthId } }) }).pipe(Command.asNoop)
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
        Leave.make({ to: AppRoute.Month.href({ params: { monthId: $.props.monthId } }) }).pipe(Command.asNoop)
      ),
    FailedDeleteExpense: ($, { error }) => $.evolve({ deleting: false, deleteError: error }),
    ClickedUndo: ($, { changeId, label }) =>
      $.evolve({ undoErrors: (xs) => xs.filter((x) => x.changeId !== changeId) })
        .run(UndoExpenseChange.make({ changeId, label })),
    // The form shows the values from before: reload it from the database.
    SucceededUndo: ($, { changeId, label }) =>
      $.evolve({ undoDone: (xs) => [...xs, { changeId, label }], touched: false }),
    FailedUndo: ($, { changeId, error }) => $.evolve({ undoErrors: (xs) => [...xs, { changeId, error }] }),
    ClickedRepeat: ($) =>
      $.model.repeating ? $.model : $.evolve({ repeating: true, repeatError: null }).run(MakeRepeat.make({ expenseId: $.props.expenseId })),
    SucceededRepeat: ($) => $.evolve({ repeating: false, repeated: true }),
    FailedRepeat: ($, { error }) => $.evolve({ repeating: false, repeatError: error })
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
        ? h.div.class("stack").children(
          h.section.class("card").attr("data-testid", "deleted-notice").children(
            h.span.class("card__title").children(`«${expense.value.name}» fue eliminado.`),
            h.span.class("small muted").children("Queda en el historial del mes. Use \"Restaurar\" abajo para traerlo de vuelta."),
            h.a.class("btn btn--outline").attr("href", AppRoute.MonthHistory.href({ params: { monthId: h.props.monthId }, search: { filtro: "eliminados" } }))
              .children("Ver eliminados del mes")
          ),
          History(h, model, view.value)
        )
        : Form(h, model, model.form, view.value, expense.value)
    )
  }
})

export const EditExpensePage = EditExpensePageNoDeps.pipe(
  Component.provide([
    Leave.layer,
    GetMonthView.layer,
    GetExpense.layer,
    GetMonthHistory.layer,
    GetExpenseLists.layer,
    SaveExpense.layer,
    DeleteExpense.layer,
    UndoExpenseChange.layer,
    MakeRepeat.layer
  ])
)
