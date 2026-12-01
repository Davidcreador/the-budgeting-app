// "Gasto base" (#/gastos-base/:baseId and #/gastos-base/nuevo): add or edit one base expense
// (name, default amount, split, note) and deactivate / reactivate it (never deleted).
//
// Editing says before saving what will change (base_expense_impact: each linked expense in the
// current and later months, and whether it follows the base or is skipped because it is paid,
// edited by hand or in a closed month). Saving is ONE write (update_base_expense); the database
// propagates and returns how many expenses it updated in which months, shown after saving.
import { Backend } from "#backend/Backend"
import { BackendError, BaseExpense, type BaseImpact, BaseUpdateCount, Slot } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { colonesField, crc, parseColones, typedColones } from "#domain/Format"
import { GetBaseExpenseImpact, ListAllBaseExpenses } from "#queries/BudgetQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChoiceGroup, Loading, Page, PageHeader, Saved, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { Leave } from "../../pwa/back.ts"

export const BaseEditMessage = UiSchema.TaggedEnum({
  LoadedBases: { bases: Schema.Array(BaseExpense) },
  UpdatedName: { value: Schema.String },
  UpdatedAmount: { value: Schema.String },
  PickedSlot: { slot: Slot },
  UpdatedNote: { value: Schema.String },
  SubmittedForm: {},
  SucceededSaveBase: { result: Schema.Array(BaseUpdateCount) },
  SucceededAddBase: {},
  FailedSaveBase: { error: BackendError },
  ClickedSetActive: { active: Schema.Boolean },
  SucceededSetActive: { active: Schema.Boolean },
  FailedSetActive: { error: BackendError }
})

const BaseFields = {
  name: Schema.String,
  defaultAmountCrc: Schema.Number,
  periodSlot: Slot,
  note: Schema.NullOr(Schema.String)
}

export class SaveBaseExpense extends Command.Service<SaveBaseExpense>()("budget/SaveBaseExpense", {
  args: { id: Schema.String, ...BaseFields },
  success: BaseEditMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ id, ...input }) =>
      backend.saveBaseExpense(id, input).pipe(
        Effect.match({
          onSuccess: (result) => BaseEditMessage.SucceededSaveBase({ result }),
          onFailure: (error) => BaseEditMessage.FailedSaveBase({ error })
        })
      )
    )
  )
}

export class AddBaseExpense extends Command.Service<AddBaseExpense>()("budget/AddBaseExpense", {
  args: BaseFields,
  success: BaseEditMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => (input) =>
      backend.addBaseExpense(input).pipe(
        Effect.match({
          onSuccess: () => BaseEditMessage.SucceededAddBase(),
          onFailure: (error) => BaseEditMessage.FailedSaveBase({ error })
        })
      )
    )
  )
}

export class SetBaseActive extends Command.Service<SetBaseActive>()("budget/SetBaseActive", {
  args: { id: Schema.String, active: Schema.Boolean },
  success: BaseEditMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ id, active }) =>
      backend.updateBaseExpense(id, { active }).pipe(
        Effect.match({
          onSuccess: () => BaseEditMessage.SucceededSetActive({ active }),
          onFailure: (error) => BaseEditMessage.FailedSetActive({ error })
        })
      )
    )
  )
}

const BaseForm = Schema.Struct({ name: Schema.String, amount: Schema.String, slot: Slot, note: Schema.String })
type BaseForm = typeof BaseForm.Type

const BaseEditModel = Schema.Struct({
  form: Schema.NullOr(BaseForm),
  touched: Schema.Boolean,
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.NullOr(BackendError),
  /** What the last save updated (null = not saved on this visit). */
  result: Schema.NullOr(Schema.Array(BaseUpdateCount)),
  activeBusy: Schema.Boolean,
  activeChanged: Schema.NullOr(Schema.Boolean),
  activeError: Schema.NullOr(BackendError)
})
type BaseEditModel = typeof BaseEditModel.Type

const EMPTY: BaseForm = { name: "", amount: "", slot: 30, note: "" }

const formOf = (b: BaseExpense): BaseForm => ({
  name: b.name,
  amount: colonesField(b.defaultAmountCrc),
  slot: b.periodSlot,
  note: b.note ?? ""
})


const searchOf = (monthId: string | null) => (monthId !== null ? { mes: monthId } : {})

const validate = (form: BaseForm, submitted: boolean) => {
  if (!submitted) return { name: false as const, amount: false as const }
  const amount = parseColones(form.amount)
  return {
    name: form.name.trim() === "" && "Escriba el concepto.",
    amount: (amount === undefined || amount <= 0) && "Escriba el monto en colones (mayor que cero)."
  }
}

const BaseEditDef = Html.component({
  name: "BaseExpenseEditPage",
  props: Schema.Struct({ baseId: Schema.NullOr(Schema.String), fromMonthId: Schema.NullOr(Schema.String) }),
  model: BaseEditModel,
  message: BaseEditMessage,
  queries: {
    base: {
      query: ListAllBaseExpenses,
      args: () => ({}),
      onChange: (result: AsyncResult.AsyncResult<ReadonlyArray<BaseExpense>, BackendError>) =>
        AsyncResult.isSuccess(result) ? BaseEditMessage.LoadedBases({ bases: result.value }) : undefined
    },
    impact: {
      query: GetBaseExpenseImpact,
      args: ({ props }) => (props.baseId === null ? undefined : { baseId: props.baseId })
    }
  }
})

const update = (model: BaseEditModel, f: (form: BaseForm) => BaseForm): BaseEditModel =>
  model.form === null ? model : { ...model, form: f(model.form), touched: true, result: null }

const STATUS_TEXT: Readonly<Record<BaseImpact["status"], string>> = {
  follows: "se actualiza",
  paid: "no cambia: ya está pagado",
  hand_edited: "no cambia: se cambió a mano en ese mes",
  closed: "no cambia: el mes está cerrado"
}

const Impact = BaseEditDef.fragment((h) =>
  h.section.class("card").attr("aria-labelledby", "impact-title").attr("data-testid", "base-impact").children(
    h.h2.class("card__title").attr("id", "impact-title").children("Qué cambia al guardar"),
    h.p.class("small").attr("data-testid", "impact-sentence").children(
      "Un nombre o monto nuevo se aplica también al mes actual y a los siguientes que estén abiertos, menos a los gastos ya pagados o cambiados a mano en ese mes. Los meses cerrados y los anteriores no cambian. Cambiar el pago (30 o 15) solo aplica a los meses nuevos."
    ),
    AsyncResult.match(h.queries.impact, {
      onInitial: () => Loading(h, "Revisando los meses…"),
      onFailure: () => Alert(h, "No se pudo revisar qué meses cambian."),
      onSuccess: ({ value }) =>
        value.length === 0
          ? h.p.class("small muted").attr("data-testid", "impact-none").children(
            "Ningún mes abierto, actual o siguiente, tiene este gasto todavía."
          )
          : h.ul.class("plain-list small").attr("data-testid", "impact-list").children(
            ...value.map((i) =>
              h.li.key(i.expenseId).attr("data-testid", "impact-row").attr("data-status", i.status).children(
                h.strong.children(i.label),
                ` · ${STATUS_TEXT[i.status]}`
              )
            )
          )
    })
  ))

const Result = BaseEditDef.fragment((h, result: ReadonlyArray<BaseUpdateCount>) => {
  const total = result.reduce((n, r) => n + r.updatedCount, 0)
  return h.p.class("notice").attr("role", "status").attr("data-testid", "base-result").children(
    total === 0
      ? "Guardado. No se actualizó ningún gasto de los meses."
      : `Guardado. Se ${total === 1 ? "actualizó 1 gasto" : `actualizaron ${total} gastos`}: ${
        result.map((r) => `${r.label} (${r.updatedCount})`).join(", ")
      }.`
  )
})

const ActiveBlock = BaseEditDef.fragment((h, model: BaseEditModel, base: BaseExpense) =>
  h.section.class("card").attr("data-testid", "base-active").children(
    h.span.class("card__title").children(base.active ? "Activo" : "Desactivado"),
    h.span.class("small muted").children(
      base.active
        ? "Si lo desactiva, ya no se copia a los meses nuevos. Los meses que ya existen no cambian y se puede volver a activar."
        : "No se copia a los meses nuevos. Actívelo para que vuelva a copiarse."
    ),
    model.activeError !== null && Alert(h, errorText(model.activeError)),
    h.div.class("inline-actions").children(
      h.button.class(base.active ? "btn btn--outline" : "btn btn--accent-outline").attr("type", "button")
        .disabled(model.activeBusy)
        .on("click", BaseEditMessage.ClickedSetActive({ active: !base.active }))
        .children(base.active ? "Desactivar" : "Activar otra vez"),
      model.activeChanged !== null && model.activeChanged === base.active &&
        Saved(h, base.active ? "Activado" : "Desactivado")
    )
  ))

export const BaseExpenseEditPageNoDeps = BaseEditDef.make({
  init: ($) => ({
    form: $.props.baseId === null ? EMPTY : null,
    touched: false,
    submitted: false,
    submitting: false,
    error: null,
    result: null,
    activeBusy: false,
    activeChanged: null,
    activeError: null
  }),
  update: {
    LoadedBases: ($, { bases }) => {
      const base = bases.find((b) => b.id === $.props.baseId)
      return $.model.touched || base === undefined ? $.model : $.evolve({ form: formOf(base) })
    },
    UpdatedName: ($, { value }) => update($.model, (f) => ({ ...f, name: value })),
    UpdatedAmount: ($, { value }) => update($.model, (f) => ({ ...f, amount: typedColones(value) })),
    PickedSlot: ($, { slot }) => update($.model, (f) => ({ ...f, slot })),
    UpdatedNote: ($, { value }) => update($.model, (f) => ({ ...f, note: value })),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.submitting) return $.model
      const errors = validate(form, true)
      const amount = parseColones(form.amount)
      if (errors.name !== false || errors.amount !== false || amount === undefined) return $.evolve({ submitted: true })
      const input = {
        name: form.name.trim(),
        defaultAmountCrc: amount,
        periodSlot: form.slot,
        note: form.note.trim() === "" ? null : form.note.trim()
      }
      const next = $.evolve({ submitted: true, submitting: true, error: null, result: null })
      return $.props.baseId === null
        ? next.run(AddBaseExpense.make(input))
        : next.run(SaveBaseExpense.make({ id: $.props.baseId, ...input }))
    },
    // Stay on the screen and say what was updated; later loads refill the form again.
    SucceededSaveBase: ($, { result }) => $.evolve({ submitting: false, touched: false, result }),
    SucceededAddBase: ($) =>
      $.evolve({ submitting: false }).run(
        Leave.make({ to: AppRoute.BaseExpenses.href({ search: searchOf($.props.fromMonthId) }) }).pipe(Command.asNoop)
      ),
    FailedSaveBase: ($, { error }) => $.evolve({ submitting: false, error }),
    ClickedSetActive: ($, { active }) =>
      $.props.baseId === null || $.model.activeBusy
        ? $.model
        : $.evolve({ activeBusy: true, activeError: null, activeChanged: null })
          .run(SetBaseActive.make({ id: $.props.baseId, active })),
    SucceededSetActive: ($, { active }) => $.evolve({ activeBusy: false, activeChanged: active }),
    FailedSetActive: ($, { error }) => $.evolve({ activeBusy: false, activeError: error })
  },
  head: ({ props }) => [Head.title(props.baseId === null ? "Agregar gasto base" : "Gasto base")],
  view: (h, model) => {
    const isNew = h.props.baseId === null
    const back = AppRoute.BaseExpenses.href({ search: searchOf(h.props.fromMonthId) })
    const base = AsyncResult.isSuccess(h.queries.base) && h.props.baseId !== null
      ? h.queries.base.value.find((b) => b.id === h.props.baseId)
      : undefined
    const form = model.form
    const errors = form === null ? { name: false as const, amount: false as const } : validate(form, model.submitted)
    return Page(h, isNew ? "Agregar gasto base" : "Gasto base").children(
      PageHeader(h, { title: isNew ? "Agregar gasto base" : "Gasto base", eyebrow: "Gastos base" }).children(
        TextLink(h, back).children("Volver")
      ),
      AsyncResult.isFailure(h.queries.base)
        ? Alert(h, "No se pudieron cargar los gastos base.")
        : !isNew && AsyncResult.isSuccess(h.queries.base) && base === undefined
        ? Alert(h, "Ese gasto base no existe.")
        : form === null
        ? Loading(h)
        : h.div.class("stack").children(
          h.form.class("stack").attr("aria-label", isNew ? "Agregar gasto base" : "Editar gasto base").attr("novalidate", "")
            .on("submit", BaseEditMessage.SubmittedForm()).children(
              h.fieldset.class("plain").disabled(model.submitting).children(
                TextField(h, {
                  id: "concepto",
                  label: "Concepto",
                  value: form.name,
                  error: errors.name,
                  onInput: (value) => BaseEditMessage.UpdatedName({ value })
                }),
                TextField(h, {
                  id: "monto",
                  label: "Monto de cada mes (₡)",
                  value: form.amount,
                  inputMode: "numeric",
                  big: true,
                  error: errors.amount,
                  onInput: (value) => BaseEditMessage.UpdatedAmount({ value })
                }),
                ChoiceGroup(h, {
                  label: "¿Cuándo se paga?",
                  testId: "pick-slot",
                  choices: ([30, 15] as const).map((slot) => ({
                    key: String(slot),
                    label: `Pago ${slot}`,
                    pressed: form.slot === slot,
                    onClick: BaseEditMessage.PickedSlot({ slot })
                  }))
                }),
                TextField(h, {
                  id: "nota",
                  label: "Nota (opcional)",
                  value: form.note,
                  placeholder: "Agregar una nota",
                  onInput: (value) => BaseEditMessage.UpdatedNote({ value })
                })
              ),
              !isNew && Impact(h),
              isNew && h.p.class("small muted").children(
                "Se copia a los meses nuevos. Para agregarlo también a un mes que ya existe, use \"Agregar gasto\" en ese mes."
              ),
              model.error !== null && Alert(h, errorText(model.error)),
              model.result !== null && Result(h, model.result),
              h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.submitting)
                .children(model.submitting ? "Guardando…" : isNew ? "Agregar" : "Guardar cambios")
            ),
          base !== undefined && ActiveBlock(h, model, base),
          base !== undefined && h.p.class("small muted center").children(
            `Monto actual: ${crc(base.defaultAmountCrc)} · Pago ${base.periodSlot}`
          )
        )
    )
  }
})

export const BaseExpenseEditPage = BaseExpenseEditPageNoDeps.pipe(
  Component.provide([ListAllBaseExpenses.layer, GetBaseExpenseImpact.layer, SaveBaseExpense.layer, AddBaseExpense.layer, SetBaseActive.layer, Leave.layer])
)
