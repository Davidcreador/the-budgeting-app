// "Editar lista" (#/super/:listId/editar): its name, the pay split that covers it, and
// "Eliminar lista" (confirmed in the page; it can be restored from "Eliminadas").
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { LIST_NAME_MAX, ShoppingList, type ShoppingListDetail } from "#domain/Groceries"
import { GetShoppingList, ListPayPeriodChoices } from "#queries/GroceryQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { Leave } from "../../pwa/back.ts"
import { AppRoute } from "../../routes.ts"
import { failureOf, listHref, PayChoices } from "./pieces.ts"

export const EditListMessage = UiSchema.TaggedEnum({
  LoadedList: { list: ShoppingList },
  UpdatedName: { value: Schema.String },
  ChosePay: { payPeriodId: Schema.NullOr(Schema.String) },
  SubmittedForm: {},
  SucceededSave: {},
  FailedSave: { error: BackendError },
  ClickedDelete: {},
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDelete: {}
})

export class SaveShoppingList extends Command.Service<SaveShoppingList>()("groceries/SaveShoppingList", {
  args: { listId: Schema.String, name: Schema.String, payPeriodId: Schema.NullOr(Schema.String) },
  success: EditListMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ listId, ...input }) =>
      backend.updateShoppingList(listId, input).pipe(
        Effect.match({
          onSuccess: () => EditListMessage.SucceededSave(),
          onFailure: (error) => EditListMessage.FailedSave({ error })
        })
      )
    )
  )
}

export class DeleteShoppingList extends Command.Service<DeleteShoppingList>()("groceries/DeleteShoppingList", {
  args: { listId: Schema.String },
  success: EditListMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ listId }) =>
      backend.deleteShoppingList(listId).pipe(
        Effect.match({
          onSuccess: () => EditListMessage.SucceededDelete(),
          onFailure: (error) => EditListMessage.FailedSave({ error })
        })
      )
    )
  )
}

const AppNavigation = Router.navigable(AppRoute)

const EditListDef = Html.component({
  name: "EditListPage",
  props: Schema.Struct({ listId: Schema.String }),
  model: Schema.Struct({
    /** null until the list has loaded. */
    form: Schema.NullOr(Schema.Struct({ name: Schema.String, payPeriodId: Schema.NullOr(Schema.String) })),
    touched: Schema.Boolean,
    busy: Schema.Boolean,
    confirming: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: EditListMessage,
  queries: {
    detail: {
      query: GetShoppingList,
      args: ({ props }) => ({ listId: props.listId }),
      onChange: (result: AsyncResult.AsyncResult<ShoppingListDetail, BackendError>) =>
        AsyncResult.isSuccess(result) ? EditListMessage.LoadedList({ list: result.value.list }) : undefined
    },
    pays: { query: ListPayPeriodChoices, args: () => ({}) }
  }
})
type Model = typeof EditListDef.model.Type

const nameError = (name: string): string | false =>
  name.trim() === "" ? "Escriba un nombre." : name.trim().length > LIST_NAME_MAX ? `Máximo ${LIST_NAME_MAX} letras.` : false

const Form = EditListDef.fragment((h, model: Model, form: NonNullable<Model["form"]>, list: ShoppingList) =>
  h.div.class("stack").children(
    h.form.class("stack").attr("aria-label", "Editar lista").attr("novalidate", "").on("submit", EditListMessage.SubmittedForm()).children(
      TextField(h, {
        id: "nombre", label: "Nombre", value: form.name, disabled: model.busy, error: model.touched && nameError(form.name),
        onInput: (value) => EditListMessage.UpdatedName({ value })
      }),
      AsyncResult.isSuccess(h.queries.pays) && PayChoices(h, {
        choices: h.queries.pays.value,
        selected: form.payPeriodId,
        current: list,
        onChoose: (payPeriodId) => EditListMessage.ChosePay({ payPeriodId }),
        disabled: model.busy
      }),
      h.p.class("small muted").children("La lista se ve en ese pago del mes, aparte de los totales. Solo cuenta en el presupuesto si al terminar la anotan en un gasto."),
      model.error !== null && Alert(h, errorText(model.error)),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy).children(model.busy ? "Guardando…" : "Guardar")
    ),
    model.confirming
      ? h.div.class("confirm").attr("role", "group").attr("aria-label", "Eliminar lista").attr("data-testid", "confirm-delete-list").children(
        h.span.class("card__title").children(`¿Eliminar «${list.name}»?`),
        h.span.class("small muted").children("Sale de Súper y del mes. Queda en \"Eliminadas\" y se puede restaurar."),
        h.div.class("confirm__buttons").children(
          h.button.class("btn btn--outline").attr("type", "button").disabled(model.busy)
            .on("click", EditListMessage.ClickedCancelDelete()).children("No, volver"),
          h.button.class("btn btn--danger").attr("type", "button").disabled(model.busy)
            .on("click", EditListMessage.ClickedConfirmDelete()).children("Sí, eliminar")
        )
      )
      : h.button.class("btn btn--danger-text btn--block").attr("type", "button").disabled(model.busy)
        .on("click", EditListMessage.ClickedDelete()).children("Eliminar lista")
  ))

export const EditListPageNoDeps = EditListDef.make({
  init: () => ({ form: null, touched: false, busy: false, confirming: false, error: null }),
  update: {
    LoadedList: ($, { list }) =>
      $.model.touched || $.model.busy ? $.model : $.evolve({ form: { name: list.name, payPeriodId: list.payPeriodId } }),
    UpdatedName: ($, { value }) => $.evolve({ touched: true, error: null, form: (f) => (f === null ? f : { ...f, name: value }) }),
    ChosePay: ($, { payPeriodId }) => $.evolve({ touched: true, error: null, form: (f) => (f === null ? f : { ...f, payPeriodId }) }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.busy) return $.model
      if (nameError(form.name) !== false) return $.evolve({ touched: true })
      return $.evolve({ busy: true, error: null }).run(SaveShoppingList.make({ listId: $.props.listId, ...form }))
    },
    SucceededSave: ($) => $.evolve({ busy: false }).run(Leave.make({ to: listHref($.props.listId) }).pipe(Command.asNoop)),
    FailedSave: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedDelete: ($) => $.evolve({ confirming: true, error: null }),
    ClickedCancelDelete: ($) => $.evolve({ confirming: false }),
    ClickedConfirmDelete: ($) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(DeleteShoppingList.make({ listId: $.props.listId })),
    SucceededDelete: ($) => $.evolve({ busy: false }).run(AppNavigation.Groceries.replace().pipe(Command.asNoop))
  },
  head: () => [Head.title("Editar lista")],
  view: (h, model) =>
    Page(h, "Editar lista").children(
      PageHeader(h, { title: "Editar lista", eyebrow: "Súper" }).children(TextLink(h, listHref(h.props.listId)).children("Cancelar")),
      AsyncResult.match(h.queries.detail, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la lista.")
        },
        onSuccess: ({ value: { list } }) =>
          list.state !== "open"
            ? h.p.class("notice").attr("role", "status").children(
              list.state === "finished" ? "Esta compra ya se terminó: ya no se puede cambiar." : "Esta lista está eliminada. Restáurela para cambiarla."
            )
            : model.form === null
            ? Loading(h)
            : Form(h, model, model.form, list)
      })
    )
})

export const EditListPage = EditListPageNoDeps.pipe(
  Component.provide([GetShoppingList.layer, ListPayPeriodChoices.layer, SaveShoppingList.layer, DeleteShoppingList.layer, Leave.layer])
)
