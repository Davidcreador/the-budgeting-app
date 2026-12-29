// The form of one product, in three places:
//   line        #/super/:listId/producto/:lineId   a line of a list: change it, or take it off
//   usual-new   #/super/lista/nuevo                add to the usual list
//   usual-edit  #/super/lista/:itemId              a usual product: change it, or remove it
// (Products are added to a list on the list itself.) The price is for one unit and optional; with a
// quantity that is a number ("4") the line is quantity x price, worked out by the database. The
// form shows that total as it is typed.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { colonesField, crc, numberField, parseColones, typedColones } from "#domain/Format"
import { type GroceryStore, linePreview, quantityUnits, type ShoppingListDetail, unitPriceOf, type UsualList } from "#domain/Groceries"
import { GetShoppingList, GetUsualList, ListGroceryStores } from "#queries/GroceryQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, SelectField, TextField, TextLink } from "#components/Ui"
import { Leave } from "../../pwa/back.ts"
import { AppRoute } from "../../routes.ts"
import { listHref } from "./pieces.ts"

const Place = Schema.Literals(["line", "usual-new", "usual-edit"])
type Place = typeof Place.Type

/** `store` is the supermarket's id, "" for none. */
const Form = Schema.Struct({
  name: Schema.String,
  quantity: Schema.String,
  price: Schema.String,
  note: Schema.String,
  store: Schema.String
})
type Form = typeof Form.Type

export const ProductMessage = UiSchema.TaggedEnum({
  /** The products the form could be about (the list's lines, or the usual ones): the update picks its own. */
  LoadedProducts: { products: Schema.Array(Schema.Struct({ id: Schema.String, form: Form })) },
  UpdatedName: { value: Schema.String },
  UpdatedQuantity: { value: Schema.String },
  UpdatedPrice: { value: Schema.String },
  UpdatedNote: { value: Schema.String },
  ChoseStore: { value: Schema.String },
  SubmittedForm: {},
  SucceededSave: {},
  FailedSave: { error: BackendError },
  ClickedRemove: {},
  ClickedCancelRemove: {},
  ClickedConfirmRemove: {},
  SucceededRemove: {},
  FailedRemove: { error: BackendError }
})

export class SaveProduct extends Command.Service<SaveProduct>()("groceries/SaveProduct", {
  args: {
    place: Place,
    id: Schema.NullOr(Schema.String),
    name: Schema.String,
    quantity: Schema.NullOr(Schema.String),
    unitPriceCrc: Schema.NullOr(Schema.Number),
    note: Schema.NullOr(Schema.String),
    storeId: Schema.NullOr(Schema.String)
  },
  success: ProductMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ id, place, ...input }) =>
      (place === "usual-new"
        ? Effect.asVoid(backend.addUsualProduct(input))
        : place === "line"
        ? backend.updateShoppingLine(id ?? "", input)
        : backend.updateUsualProduct(id ?? "", input)).pipe(
          Effect.match({
            onSuccess: () => ProductMessage.SucceededSave(),
            onFailure: (error) => ProductMessage.FailedSave({ error })
          })
        )
    )
  )
}

export class RemoveProduct extends Command.Service<RemoveProduct>()("groceries/RemoveProduct", {
  args: { place: Place, id: Schema.String },
  success: ProductMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ id, place }) =>
      (place === "line" ? backend.removeShoppingLine(id) : backend.setUsualProductActive(id, false)).pipe(
        Effect.match({
          onSuccess: () => ProductMessage.SucceededRemove(),
          onFailure: (error) => ProductMessage.FailedRemove({ error })
        })
      )
    )
  )
}

const formOf = (
  p: {
    readonly name: string
    readonly quantity: string | null
    readonly unitPriceCrc: number | null
    readonly priceCrc: number | null
    readonly note: string | null
    readonly storeId: string | null
  }
): Form => {
  const unit = unitPriceOf(p)
  return {
    name: p.name,
    quantity: p.quantity ?? "",
    price: unit === null ? "" : colonesField(unit),
    note: p.note ?? "",
    store: p.storeId ?? ""
  }
}

/** The drop-down's choices: none first, then the supermarkets. */
const storeOptions = (stores: ReadonlyArray<GroceryStore>, current: string) => [
  { value: "", label: "Sin supermercado" },
  // A hidden supermarket is offered only on the product that already has it.
  ...stores.filter((s) => s.active || s.id === current).map((s) => ({ value: s.id, label: s.active ? s.name : `${s.name} (oculto)` }))
]

const storeHint = (place: Place): string =>
  place === "line"
    ? "Dónde se compra en esta lista."
    : place === "usual-edit"
    ? "Queda así en cada lista nueva hasta que lo cambie. Las listas abiertas también lo toman."
    : "Dónde se compra siempre. Cada lista nueva lo trae así, con su color."

/** "₡4.000 (4 × ₡1.000)" for the price typed so far, or null while there is none. */
const totalText = (form: Form): string | null => {
  const unit = parseColones(form.price)
  if (unit === undefined) return null
  const units = quantityUnits(form.quantity)
  const total = crc(linePreview(form.quantity, unit))
  return units === 1 ? total : `${total} (${numberField(units)} × ${crc(unit)})`
}

const ProductDef = Html.component({
  name: "ProductPage",
  props: Schema.Struct({
    place: Place,
    /** The line or the usual product; null for a new one. */
    id: Schema.NullOr(Schema.String),
    /** The list a line belongs to. */
    listId: Schema.NullOr(Schema.String)
  }),
  model: Schema.Struct({
    /** null while an edit form waits for its product. */
    form: Schema.NullOr(Form),
    touched: Schema.Boolean,
    missing: Schema.Boolean,
    submitted: Schema.Boolean,
    busy: Schema.Boolean,
    confirmingRemove: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: ProductMessage,
  queries: {
    stores: { query: ListGroceryStores, args: () => ({}) },
    list: {
      query: GetShoppingList,
      args: ({ props }) => (props.place === "line" && props.listId !== null ? { listId: props.listId } : undefined),
      onChange: (result: AsyncResult.AsyncResult<ShoppingListDetail, BackendError>) =>
        AsyncResult.isSuccess(result)
          ? ProductMessage.LoadedProducts({
            products: result.value.list.state === "open" ? result.value.items.map((i) => ({ id: i.id, form: formOf(i) })) : []
          })
          : undefined
    },
    usual: {
      query: GetUsualList,
      args: ({ props }) => (props.place === "usual-edit" ? {} : undefined),
      onChange: (result: AsyncResult.AsyncResult<UsualList, BackendError>) =>
        AsyncResult.isSuccess(result)
          ? ProductMessage.LoadedProducts({ products: result.value.items.map((i) => ({ id: i.id, form: formOf(i) })) })
          : undefined
    }
  }
})

type Model = typeof ProductDef.model.Type

const isNew = (place: Place) => place === "usual-new"
const backHref = (props: { readonly place: Place; readonly listId: string | null }) =>
  props.place === "line" && props.listId !== null ? listHref(props.listId) : AppRoute.UsualList.href()
const title = (place: Place) => (isNew(place) ? "Agregar producto" : "Producto")

const FormView = ProductDef.fragment((h, model: Model, form: Form) => {
  const place = h.props.place
  const nameError = model.submitted && form.name.trim() === "" && "Escriba el producto."
  const total = totalText(form)
  return h.form.class("stack").attr("aria-label", title(place)).attr("novalidate", "")
    .on("submit", ProductMessage.SubmittedForm()).children(
      TextField(h, {
        id: "producto",
        label: "Producto",
        value: form.name,
        placeholder: "Ej. Aguacates",
        error: nameError,
        disabled: model.busy,
        onInput: (value) => ProductMessage.UpdatedName({ value })
      }),
      h.div.class("field-pair").children(
        TextField(h, {
          id: "cantidad",
          label: "Cantidad (opcional)",
          value: form.quantity,
          placeholder: "Ej. 4",
          disabled: model.busy,
          onInput: (value) => ProductMessage.UpdatedQuantity({ value })
        }),
        TextField(h, {
          id: "precio",
          label: "Precio por unidad (₡)",
          value: form.price,
          placeholder: "0",
          inputMode: "numeric",
          disabled: model.busy,
          onInput: (value) => ProductMessage.UpdatedPrice({ value: typedColones(value) })
        })
      ),
      total !== null && h.p.class("line-total").attr("data-testid", "product-total").attr("aria-live", "polite").children(
        h.span.class("small muted").children("Total estimado"),
        h.strong.children(total)
      ),
      h.p.class("small muted").children(
        "Escriba cuántos y lo que cuesta uno: el total se calcula solo. Si la cantidad no es solo un número (\"2 kg\", \"3 l\"), el precio es por todo eso."
      ),
      SelectField(h, {
        id: "supermercado",
        label: "Supermercado",
        value: form.store,
        options: storeOptions(AsyncResult.isSuccess(h.queries.stores) ? h.queries.stores.value : [], form.store),
        hint: storeHint(place),
        disabled: model.busy || !AsyncResult.isSuccess(h.queries.stores),
        onChange: (value) => ProductMessage.ChoseStore({ value })
      }),
      TextField(h, {
        id: "nota",
        label: "Nota (opcional)",
        value: form.note,
        placeholder: "Ej. La de tapa azul",
        disabled: model.busy,
        hint: "Se ve debajo del producto en la lista.",
        onInput: (value) => ProductMessage.UpdatedNote({ value })
      }),
      place === "line" && h.p.class("small muted").children("Lo que cambie aquí vale solo para esta lista."),
      model.error !== null && Alert(h, errorText(model.error)),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
        .children(model.busy ? "Guardando…" : isNew(place) ? "Agregar" : "Guardar cambios"),
      !isNew(place) && (model.confirmingRemove
        ? h.div.class("confirm").attr("role", "group").attr("aria-label", "Quitar producto").attr("data-testid", "product-remove-confirm")
          .children(
            h.span.class("card__title").children(
              place === "line" ? `¿Quitar "${form.name}" de esta lista?` : `¿Quitar "${form.name}" de la lista de siempre?`
            ),
            h.span.class("small muted").children(
              place === "line"
                ? "La lista de siempre no cambia."
                : "Las listas que ya hizo no cambian."
            ),
            h.div.class("confirm__buttons").children(
              h.button.class("btn btn--outline").attr("type", "button").disabled(model.busy)
                .on("click", ProductMessage.ClickedCancelRemove()).children("No, volver"),
              h.button.class("btn btn--danger").attr("type", "button").disabled(model.busy)
                .on("click", ProductMessage.ClickedConfirmRemove()).children("Sí, quitar")
            )
          )
        : h.button.class("btn btn--danger-text btn--block").attr("type", "button").disabled(model.busy)
          .on("click", ProductMessage.ClickedRemove())
          .children(place === "line" ? "Quitar de esta lista" : "Quitar de la lista de siempre"))
    )
})

export const ProductPageNoDeps = ProductDef.make({
  init: ($) => ({
    form: isNew($.props.place) ? { name: "", quantity: "", price: "", note: "", store: "" } : null,
    touched: false,
    missing: false,
    submitted: false,
    busy: false,
    confirmingRemove: false,
    error: null
  }),
  update: {
    // Fill the form from the product until the person touches a field.
    LoadedProducts: ($, { products }) => {
      if ($.model.touched || $.model.busy) return $.model
      const mine = products.find((p) => p.id === $.props.id)
      return mine === undefined ? $.evolve({ missing: true }) : $.evolve({ missing: false, form: mine.form })
    },
    UpdatedName: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, name: value }) }),
    UpdatedQuantity: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, quantity: value }) }),
    UpdatedPrice: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, price: value }) }),
    UpdatedNote: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, note: value }) }),
    ChoseStore: ($, { value }) => $.evolve({ touched: true, form: (f) => (f === null ? f : { ...f, store: value }) }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.busy) return $.model
      if (form.name.trim() === "") return $.evolve({ submitted: true })
      const quantity = form.quantity.trim()
      const note = form.note.trim()
      return $.evolve({ submitted: true, busy: true, error: null }).run(
        SaveProduct.make({
          place: $.props.place,
          id: $.props.id,
          name: form.name.trim(),
          quantity: quantity === "" ? null : quantity,
          unitPriceCrc: parseColones(form.price) ?? null,
          note: note === "" ? null : note,
          storeId: form.store === "" ? null : form.store
        })
      )
    },
    SucceededSave: ($) => $.evolve({ busy: false }).run(Leave.make({ to: backHref($.props) }).pipe(Command.asNoop)),
    FailedSave: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedRemove: ($) => $.evolve({ confirmingRemove: true, error: null }),
    ClickedCancelRemove: ($) => $.evolve({ confirmingRemove: false }),
    ClickedConfirmRemove: ($) =>
      $.model.busy || $.props.id === null
        ? $.model
        : $.evolve({ busy: true, error: null }).run(RemoveProduct.make({ place: $.props.place, id: $.props.id })),
    SucceededRemove: ($) => $.evolve({ busy: false }).run(Leave.make({ to: backHref($.props) }).pipe(Command.asNoop)),
    FailedRemove: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: ({ props }) => [Head.title(title(props.place))],
  view: (h, model) =>
    Page(h, title(h.props.place)).children(
      PageHeader(h, { title: title(h.props.place), eyebrow: h.props.place !== "line" ? "La lista de siempre" : AsyncResult.isSuccess(h.queries.list) ? h.queries.list.value.list.name : "Súper" }).children(
        TextLink(h, backHref(h.props)).children("Cancelar")
      ),
      model.missing
        ? h.section.class("card").attr("data-testid", "product-missing").children(
          h.span.class("card__title").children("Este producto ya no está aquí."),
          h.span.class("small muted").children("Puede que alguien lo haya quitado, o que la lista ya se haya terminado."),
          h.a.class("btn btn--outline").attr("href", backHref(h.props)).children("Volver")
        )
        : AsyncResult.isFailure(h.queries.list) || AsyncResult.isFailure(h.queries.usual)
        ? Alert(h, "No se pudo cargar el producto.")
        : model.form === null
        ? Loading(h)
        : FormView(h, model, model.form)
    )
})

export const ProductPage = ProductPageNoDeps.pipe(
  Component.provide([GetShoppingList.layer, GetUsualList.layer, ListGroceryStores.layer, SaveProduct.layer, RemoveProduct.layer, Leave.layer])
)
