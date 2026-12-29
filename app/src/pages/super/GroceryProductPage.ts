// One form for a grocery product, in four places:
//   trip-new   #/super/agregar            add to the trip in progress ("Solo esta vez" / "Siempre")
//   trip-edit  #/super/producto/:lineId   a line of the trip: change it, or take it off this trip
//   list-new   #/super/lista/nuevo        add to the usual list
//   list-edit  #/super/lista/:itemId      a product of the usual list: change it, or remove it
// The price is for one unit and optional; with a quantity that is a number ("4") the line is
// quantity x price, worked out by the database. The form shows that total as it is typed.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { colonesField, crc, numberField, parseColones, typedColones } from "#domain/Format"
import { type GroceryList, type GroceryStore, type GroceryTrip, linePreview, quantityUnits, unitPriceOf } from "#domain/Groceries"
import { GetGroceryList, GetGroceryTrip, ListGroceryStores } from "#queries/GroceryQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChoiceGroup, Loading, Page, PageHeader, SelectField, TextField, TextLink } from "#components/Ui"
import { Leave } from "../../pwa/back.ts"
import { AppRoute } from "../../routes.ts"

const Place = Schema.Literals(["trip-new", "trip-edit", "list-new", "list-edit"])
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

export const GroceryProductMessage = UiSchema.TaggedEnum({
  /** The products the form could be about (the trip's lines, or the usual list): the update picks its own. */
  LoadedProducts: { products: Schema.Array(Schema.Struct({ id: Schema.String, form: Form })) },
  UpdatedName: { value: Schema.String },
  UpdatedQuantity: { value: Schema.String },
  UpdatedPrice: { value: Schema.String },
  UpdatedNote: { value: Schema.String },
  ChoseStore: { value: Schema.String },
  ChoseAlways: { always: Schema.Boolean },
  SubmittedForm: {},
  SucceededSave: {},
  FailedSave: { error: BackendError },
  ClickedRemove: {},
  ClickedCancelRemove: {},
  ClickedConfirmRemove: {},
  SucceededRemove: {},
  FailedRemove: { error: BackendError }
})

export class SaveGroceryProduct extends Command.Service<SaveGroceryProduct>()("groceries/SaveGroceryProduct", {
  args: {
    place: Place,
    id: Schema.NullOr(Schema.String),
    name: Schema.String,
    quantity: Schema.NullOr(Schema.String),
    unitPriceCrc: Schema.NullOr(Schema.Number),
    note: Schema.NullOr(Schema.String),
    storeId: Schema.NullOr(Schema.String),
    always: Schema.Boolean
  },
  success: GroceryProductMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ always, id, place, ...input }) =>
      (place === "trip-new"
        ? Effect.asVoid(backend.addGroceryToTrip(input, always))
        : place === "list-new"
        ? Effect.asVoid(backend.addGroceryItem(input))
        : place === "trip-edit"
        ? backend.updateGroceryTripItem(id ?? "", input)
        : backend.updateGroceryItem(id ?? "", input)).pipe(
          Effect.match({
            onSuccess: () => GroceryProductMessage.SucceededSave(),
            onFailure: (error) => GroceryProductMessage.FailedSave({ error })
          })
        )
    )
  )
}

export class RemoveGroceryProduct extends Command.Service<RemoveGroceryProduct>()("groceries/RemoveGroceryProduct", {
  args: { place: Place, id: Schema.String },
  success: GroceryProductMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ id, place }) =>
      (place === "trip-edit" ? backend.removeGroceryTripItem(id) : backend.setGroceryItemActive(id, false)).pipe(
        Effect.match({
          onSuccess: () => GroceryProductMessage.SucceededRemove(),
          onFailure: (error) => GroceryProductMessage.FailedRemove({ error })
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
const storeOptions = (stores: ReadonlyArray<GroceryStore>) => [
  { value: "", label: "Sin supermercado" },
  ...stores.map((s) => ({ value: s.id, label: s.name }))
]

const storeHint = (place: Place): string =>
  place === "trip-edit"
    ? "Cambiarlo aquí vale solo para esta compra."
    : place === "list-edit"
    ? "Queda así en cada compra nueva hasta que lo cambie. La compra en curso también lo toma."
    : place === "list-new"
    ? "Dónde se compra siempre. Cada compra nueva lo trae así, con su color."
    : "Dónde se compra. La línea toma el color de ese supermercado."

/** "₡4.000 (4 × ₡1.000)" for the price typed so far, or null while there is none. */
const totalText = (form: Form): string | null => {
  const unit = parseColones(form.price)
  if (unit === undefined) return null
  const units = quantityUnits(form.quantity)
  const total = crc(linePreview(form.quantity, unit))
  return units === 1 ? total : `${total} (${numberField(units)} × ${crc(unit)})`
}

const ProductDef = Html.component({
  name: "GroceryProductPage",
  props: Schema.Struct({ place: Place, id: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    /** null while an edit form waits for its product. */
    form: Schema.NullOr(Form),
    always: Schema.Boolean,
    touched: Schema.Boolean,
    missing: Schema.Boolean,
    submitted: Schema.Boolean,
    busy: Schema.Boolean,
    confirmingRemove: Schema.Boolean,
    error: Schema.NullOr(BackendError)
  }),
  message: GroceryProductMessage,
  queries: {
    stores: { query: ListGroceryStores, args: () => ({}) },
    trip: {
      query: GetGroceryTrip,
      args: ({ props }) => (props.place === "trip-edit" ? {} : undefined),
      onChange: (result: AsyncResult.AsyncResult<GroceryTrip, BackendError>) =>
        AsyncResult.isSuccess(result)
          ? GroceryProductMessage.LoadedProducts({ products: result.value.items.map((i) => ({ id: i.id, form: formOf(i) })) })
          : undefined
    },
    list: {
      query: GetGroceryList,
      args: ({ props }) => (props.place === "list-edit" ? {} : undefined),
      onChange: (result: AsyncResult.AsyncResult<GroceryList, BackendError>) =>
        AsyncResult.isSuccess(result)
          ? GroceryProductMessage.LoadedProducts({ products: result.value.items.map((i) => ({ id: i.id, form: formOf(i) })) })
          : undefined
    }
  }
})

type Model = typeof ProductDef.model.Type

const inTrip = (place: Place) => place === "trip-new" || place === "trip-edit"
const isNew = (place: Place) => place === "trip-new" || place === "list-new"
const backHref = (place: Place) => (inTrip(place) ? AppRoute.Groceries.href() : AppRoute.GroceryList.href())
const title = (place: Place) => (isNew(place) ? "Agregar producto" : "Producto")
const eyebrow = (place: Place) => (place === "trip-new" ? "Súper" : place === "trip-edit" ? "Esta compra" : "Lista de siempre")

const FormView = ProductDef.fragment((h, model: Model, form: Form) => {
  const place = h.props.place
  const nameError = model.submitted && form.name.trim() === "" && "Escriba el producto."
  const total = totalText(form)
  return h.form.class("stack").attr("aria-label", title(place)).attr("novalidate", "")
    .on("submit", GroceryProductMessage.SubmittedForm()).children(
      TextField(h, {
        id: "producto",
        label: "Producto",
        value: form.name,
        placeholder: "Ej. Aguacates",
        error: nameError,
        disabled: model.busy,
        onInput: (value) => GroceryProductMessage.UpdatedName({ value })
      }),
      h.div.class("field-pair").children(
        TextField(h, {
          id: "cantidad",
          label: "Cantidad (opcional)",
          value: form.quantity,
          placeholder: "Ej. 4",
          disabled: model.busy,
          onInput: (value) => GroceryProductMessage.UpdatedQuantity({ value })
        }),
        TextField(h, {
          id: "precio",
          label: "Precio por unidad (₡)",
          value: form.price,
          placeholder: "0",
          inputMode: "numeric",
          disabled: model.busy,
          onInput: (value) => GroceryProductMessage.UpdatedPrice({ value: typedColones(value) })
        })
      ),
      total !== null && h.p.class("line-total").attr("data-testid", "grocery-line-total").attr("aria-live", "polite").children(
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
        options: storeOptions(AsyncResult.isSuccess(h.queries.stores) ? h.queries.stores.value : []),
        hint: storeHint(place),
        disabled: model.busy || !AsyncResult.isSuccess(h.queries.stores),
        onChange: (value) => GroceryProductMessage.ChoseStore({ value })
      }),
      TextField(h, {
        id: "nota",
        label: "Nota (opcional)",
        value: form.note,
        placeholder: "Ej. La de tapa azul",
        disabled: model.busy,
        hint: place === "trip-edit"
          ? "Se ve debajo del producto en la lista. Cambiarla aquí vale solo para esta compra."
          : "Se ve debajo del producto en la lista.",
        onInput: (value) => GroceryProductMessage.UpdatedNote({ value })
      }),
      place === "trip-new" && ChoiceGroup(h, {
        label: "¿Para cuándo?",
        testId: "grocery-always",
        disabled: model.busy,
        choices: [
          { key: "once", label: "Solo esta vez", pressed: !model.always, onClick: GroceryProductMessage.ChoseAlways({ always: false }) },
          { key: "always", label: "Siempre", pressed: model.always, onClick: GroceryProductMessage.ChoseAlways({ always: true }) }
        ]
      }),
      place === "trip-new" && h.p.class("small muted").attr("data-testid", "grocery-always-hint").children(
        model.always
          ? "Entra en esta compra y queda en la lista de siempre para las próximas."
          : "Entra en esta compra y no vuelve a aparecer en la próxima."
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.busy)
        .children(model.busy ? "Guardando…" : isNew(place) ? "Agregar" : "Guardar cambios"),
      !isNew(place) && (model.confirmingRemove
        ? h.div.class("confirm").attr("role", "group").attr("aria-label", "Quitar producto").attr("data-testid", "grocery-remove-confirm")
          .children(
            h.span.class("card__title").children(
              place === "trip-edit" ? `¿Quitar "${form.name}" de esta compra?` : `¿Quitar "${form.name}" de la lista de siempre?`
            ),
            h.span.class("small muted").children(
              place === "trip-edit"
                ? "Solo se quita de esta compra. Si está en la lista de siempre, vuelve en la próxima."
                : "Ya no sale en las próximas compras. La compra en curso no cambia."
            ),
            h.div.class("confirm__buttons").children(
              h.button.class("btn btn--outline").attr("type", "button").disabled(model.busy)
                .on("click", GroceryProductMessage.ClickedCancelRemove()).children("No, volver"),
              h.button.class("btn btn--danger").attr("type", "button").disabled(model.busy)
                .on("click", GroceryProductMessage.ClickedConfirmRemove()).children("Sí, quitar")
            )
          )
        : h.button.class("btn btn--danger-text btn--block").attr("type", "button").disabled(model.busy)
          .on("click", GroceryProductMessage.ClickedRemove())
          .children(place === "trip-edit" ? "Quitar de esta compra" : "Quitar de la lista"))
    )
})

export const GroceryProductPageNoDeps = ProductDef.make({
  init: ($) => ({
    form: isNew($.props.place) ? { name: "", quantity: "", price: "", note: "", store: "" } : null,
    always: false,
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
    ChoseAlways: ($, { always }) => $.evolve({ always }),
    SubmittedForm: ($) => {
      const form = $.model.form
      if (form === null || $.model.busy) return $.model
      if (form.name.trim() === "") return $.evolve({ submitted: true })
      const quantity = form.quantity.trim()
      const note = form.note.trim()
      return $.evolve({ submitted: true, busy: true, error: null }).run(
        SaveGroceryProduct.make({
          place: $.props.place,
          id: $.props.id,
          name: form.name.trim(),
          quantity: quantity === "" ? null : quantity,
          unitPriceCrc: parseColones(form.price) ?? null,
          note: note === "" ? null : note,
          storeId: form.store === "" ? null : form.store,
          always: $.model.always
        })
      )
    },
    SucceededSave: ($) => $.evolve({ busy: false }).run(Leave.make({ to: backHref($.props.place) }).pipe(Command.asNoop)),
    FailedSave: ($, { error }) => $.evolve({ busy: false, error }),
    ClickedRemove: ($) => $.evolve({ confirmingRemove: true, error: null }),
    ClickedCancelRemove: ($) => $.evolve({ confirmingRemove: false }),
    ClickedConfirmRemove: ($) =>
      $.model.busy || $.props.id === null
        ? $.model
        : $.evolve({ busy: true, error: null }).run(RemoveGroceryProduct.make({ place: $.props.place, id: $.props.id })),
    SucceededRemove: ($) => $.evolve({ busy: false }).run(Leave.make({ to: backHref($.props.place) }).pipe(Command.asNoop)),
    FailedRemove: ($, { error }) => $.evolve({ busy: false, error })
  },
  head: ({ props }) => [Head.title(title(props.place))],
  view: (h, model) =>
    Page(h, title(h.props.place)).children(
      PageHeader(h, { title: title(h.props.place), eyebrow: eyebrow(h.props.place) }).children(
        TextLink(h, backHref(h.props.place)).children("Cancelar")
      ),
      model.missing
        ? h.section.class("card").attr("data-testid", "grocery-missing").children(
          h.span.class("card__title").children("Este producto ya no está aquí."),
          h.span.class("small muted").children("Puede que alguien lo haya quitado, o que la compra ya se haya terminado."),
          h.a.class("btn btn--outline").attr("href", backHref(h.props.place)).children("Volver")
        )
        : AsyncResult.isFailure(h.queries.trip) || AsyncResult.isFailure(h.queries.list)
        ? Alert(h, "No se pudo cargar el producto.")
        : model.form === null
        ? Loading(h)
        : FormView(h, model, model.form)
    )
})

export const GroceryProductPage = GroceryProductPageNoDeps.pipe(
  Component.provide([GetGroceryTrip.layer, GetGroceryList.layer, ListGroceryStores.layer, SaveGroceryProduct.layer, RemoveGroceryProduct.layer, Leave.layer])
)
