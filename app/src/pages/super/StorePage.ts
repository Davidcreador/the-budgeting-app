// The form of one supermarket: #/super/supermercados/nuevo (add) and #/super/supermercados/:storeId
// (name, colour, hide or show again). The colour is one of the app's five; a hidden supermarket is
// not offered on a product any more, and what already has it keeps it.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { type GroceryStore, STORE_COLORS, STORE_NAME_MAX } from "#domain/Groceries"
import { ListGroceryStores } from "#queries/GroceryQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, TextField, TextLink } from "#components/Ui"
import { Leave } from "../../pwa/back.ts"
import { AppRoute } from "../../routes.ts"

const Form = Schema.Struct({ name: Schema.String, color: Schema.String, active: Schema.Boolean })
type Form = typeof Form.Type

export const StoreMessage = UiSchema.TaggedEnum({
  LoadedStores: { stores: Schema.Array(Schema.Struct({ id: Schema.String, form: Form })) },
  UpdatedName: { value: Schema.String },
  ChoseColor: { color: Schema.String },
  SubmittedForm: {},
  ClickedHide: {},
  ClickedCancelHide: {},
  ClickedConfirmHide: {},
  ClickedShow: {},
  SucceededSave: {},
  FailedSave: { error: BackendError }
})

export class SaveStore extends Command.Service<SaveStore>()("groceries/SaveStore", {
  args: { id: Schema.NullOr(Schema.String), name: Schema.String, color: Schema.String },
  success: StoreMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ id, ...input }) =>
      (id === null ? Effect.asVoid(backend.addGroceryStore(input)) : backend.updateGroceryStore(id, input)).pipe(
        Effect.match({
          onSuccess: () => StoreMessage.SucceededSave(),
          onFailure: (error) => StoreMessage.FailedSave({ error })
        })
      )
    )
  )
}

export class SetStoreActive extends Command.Service<SetStoreActive>()("groceries/SetStoreActive", {
  args: { id: Schema.String, active: Schema.Boolean },
  success: StoreMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ active, id }) =>
      backend.setGroceryStoreActive(id, active).pipe(
        Effect.match({
          onSuccess: () => StoreMessage.SucceededSave(),
          onFailure: (error) => StoreMessage.FailedSave({ error })
        })
      )
    )
  )
}

const StoreDef = Html.component({
  name: "StorePage",
  /** The supermarket; null for a new one. */
  props: Schema.Struct({ id: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    /** null while an edit form waits for its supermarket. */
    form: Schema.NullOr(Form),
    touched: Schema.Boolean,
    missing: Schema.Boolean,
    submitted: Schema.Boolean,
    busy: Schema.Boolean,
    confirmingHide: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: StoreMessage,
  queries: {
    stores: {
      query: ListGroceryStores,
      args: ({ props }) => (props.id === null ? undefined : {}),
      onChange: (result: AsyncResult.AsyncResult<ReadonlyArray<GroceryStore>, BackendError>) =>
        AsyncResult.isSuccess(result)
          ? StoreMessage.LoadedStores({
            stores: result.value.map((s) => ({ id: s.id, form: { name: s.name, color: s.color, active: s.active } }))
          })
          : undefined
    }
  }
})
type Model = typeof StoreDef.model.Type

// A function: the address depends on the router, which is not there yet when this file loads.
const back = () => AppRoute.GroceryStores.href()
const title = (id: string | null) => (id === null ? "Agregar supermercado" : "Supermercado")
const nameError = (name: string): string | false =>
  name.trim() === "" ? "Escriba el nombre." : name.trim().length > STORE_NAME_MAX ? `Máximo ${STORE_NAME_MAX} letras.` : false

const FormView = StoreDef.fragment((h, model: Model, form: Form) => {
  const isNew = h.props.id === null
  return h.div.class("stack").children(
    h.form.class("stack").attr("aria-label", title(h.props.id)).attr("novalidate", "").on("submit", StoreMessage.SubmittedForm()).children(
      TextField(h, {
        id: "supermercado-nombre",
        label: "Nombre",
        value: form.name,
        placeholder: "Ej. Walmart",
        error: model.submitted && nameError(form.name),
        disabled: model.busy,
        onInput: (value) => StoreMessage.UpdatedName({ value })
      }),
      h.div.class("field").attr("role", "group").attr("aria-label", "Color").attr("data-testid", "store-colors").children(
        h.span.class("field__label").attr("aria-hidden", "true").children("Color"),
        h.div.class("store-colors").children(
          ...STORE_COLORS.map((c) =>
            h.button.key(c.key).class("store-color", `store--${c.key}`).attr("type", "button")
              .attr("aria-pressed", form.color === c.key ? "true" : "false").attr("data-testid", "store-color")
              .disabled(model.busy).on("click", StoreMessage.ChoseColor({ color: c.key })).children(
                h.span.class("store-totals__swatch").attr("aria-hidden", "true"),
                c.label
              )
          )
        ),
        h.span.class("small muted").children("Las líneas de sus productos se ven de este color.")
      ),
      h.div.class("rows").attr("aria-hidden", "true").children(
        h.div.class("row store-row", `store--${form.color}`).attr("data-testid", "store-preview").children(
          h.span.class("grocery-name").children(
            h.span.class("row__name").children(
              "Un producto",
              h.span.class("row__tags").children(
                h.span.class(`store-tag store--${form.color}`).children(form.name.trim() === "" ? "Supermercado" : form.name.trim())
              )
            )
          )
        )
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
        .children(model.busy ? "Guardando…" : isNew ? "Agregar" : "Guardar cambios")
    ),
    !isNew && (!form.active
      ? h.div.class("confirm").attr("data-testid", "store-hidden").children(
        h.span.class("card__title").children("Este supermercado está oculto."),
        h.span.class("small muted").children("No se ofrece al elegir el supermercado de un producto. Lo que ya lo tiene lo conserva."),
        h.button.class("btn btn--outline").attr("type", "button").disabled(model.busy)
          .on("click", StoreMessage.ClickedShow()).children("Volver a mostrar")
      )
      : model.confirmingHide
      ? h.div.class("confirm").attr("role", "group").attr("aria-label", "Ocultar supermercado").attr("data-testid", "store-hide-confirm").children(
        h.span.class("card__title").children(`¿Ocultar "${form.name}"?`),
        h.span.class("small muted").children(
          "Ya no se ofrece al elegir. Los productos y las listas que lo tienen lo conservan, y se puede volver a mostrar."
        ),
        h.div.class("confirm__buttons").children(
          h.button.class("btn btn--outline").attr("type", "button").disabled(model.busy)
            .on("click", StoreMessage.ClickedCancelHide()).children("No, volver"),
          h.button.class("btn btn--danger").attr("type", "button").disabled(model.busy)
            .on("click", StoreMessage.ClickedConfirmHide()).children("Sí, ocultar")
        )
      )
      : h.button.class("btn btn--danger-text btn--block").attr("type", "button").disabled(model.busy)
        .on("click", StoreMessage.ClickedHide()).children("Ocultar supermercado"))
  )
})

export const StorePageNoDeps = StoreDef.make({
  init: ($) => ({
    form: $.props.id === null ? { name: "", color: "green", active: true } : null,
    touched: false,
    missing: false,
    submitted: false,
    busy: false,
    confirmingHide: false,
    error: null
  }),
  update: {
    LoadedStores: ($, { stores }) => {
      if ($.model.touched || $.model.busy) return $.model
      const mine = stores.find((s) => s.id === $.props.id)
      return mine === undefined ? $.evolve({ missing: true }) : $.evolve({ missing: false, form: mine.form })
    },
    UpdatedName: ($, { value }) => $.evolve({ touched: true, error: null, form: (f) => (f === null ? f : { ...f, name: value }) }),
    ChoseColor: ($, { color }) => $.evolve({ touched: true, error: null, form: (f) => (f === null ? f : { ...f, color }) }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.busy) return $.model
      if (nameError(form.name) !== false) return $.evolve({ submitted: true })
      return $.evolve({ submitted: true, busy: true, error: null })
        .run(SaveStore.make({ id: $.props.id, name: form.name.trim(), color: form.color }))
    },
    ClickedHide: ($) => $.evolve({ confirmingHide: true, error: null }),
    ClickedCancelHide: ($) => $.evolve({ confirmingHide: false }),
    ClickedConfirmHide: ($) =>
      $.model.busy || $.props.id === null
        ? $.model
        : $.evolve({ busy: true, error: null }).run(SetStoreActive.make({ id: $.props.id, active: false })),
    ClickedShow: ($) =>
      $.model.busy || $.props.id === null
        ? $.model
        : $.evolve({ busy: true, error: null }).run(SetStoreActive.make({ id: $.props.id, active: true })),
    SucceededSave: ($) => $.evolve({ busy: false }).run(Leave.make({ to: back() }).pipe(Command.asNoop)),
    FailedSave: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: ({ props }) => [Head.title(title(props.id))],
  view: (h, model) =>
    Page(h, title(h.props.id)).children(
      PageHeader(h, { title: title(h.props.id), eyebrow: "Supermercados" }).children(TextLink(h, back()).children("Cancelar")),
      model.missing
        ? h.section.class("card").attr("data-testid", "store-missing").children(
          h.span.class("card__title").children("Este supermercado no existe."),
          h.a.class("btn btn--outline").attr("href", back()).children("Volver")
        )
        : AsyncResult.isFailure(h.queries.stores)
        ? Alert(h, "No se pudo cargar el supermercado.")
        : model.form === null
        ? Loading(h)
        : FormView(h, model, model.form)
    )
})

export const StorePage = StorePageNoDeps.pipe(
  Component.provide([ListGroceryStores.layer, SaveStore.layer, SetStoreActive.layer, Leave.layer])
)
