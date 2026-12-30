// One shopping list (#/super/:listId), whatever its state.
//
//   open      the bar with the total stays in view while scrolling (total, in the cart, still to
//             buy, how many products have no price); a line to write products in, with
//             suggestions; the products: touching one puts it in the cart (it moves below, dimmed,
//             with who took it), the pencil changes it, a swipe to the left takes it off (with
//             "Deshacer"); "Terminar compra"; the list's notes.
//   finished  read only: what was bought, what was not, what was paid and where it was noted;
//             "Copiar en una lista nueva".
//   deleted   read only, with "Restaurar lista".
//
// The figures are the database's (grocery_lists). Ticks also work without signal: they are kept
// on the phone and sent later (see SupabaseBackend); everything else waits for the connection.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, parseColones, typedColones, whenShort } from "#domain/Format"
import {
  listPayLabel,
  payLabel,
  ProductInput,
  type ProductSuggestion,
  quantityText,
  type ShoppingLine,
  type ShoppingList,
  type ShoppingListDetail,
  unpricedText
} from "#domain/Groceries"
import { tripScope } from "#domain/Notes"
import { GetShoppingList, ListGroceryStores, SuggestProducts } from "#queries/GroceryQueries"
import { Command, Component, Head, Router, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { SymbolIcon } from "#components/Icon"
import { NotesBoard } from "#components/NotesBoard"
import { Alert, CheckIcon, Loading, Page, PageHeader, PlusIcon, SelectField, TextField, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { storeOptions, storeRowClass, StoreTag, StoreTotals } from "#components/GroceryStores"
import { Removed, SwipeRow, UndoTime, UndoToast } from "#components/SwipeRow"
import { failureOf, Progress, StaticLine } from "./pieces.ts"

export const ShoppingListMessage = UiSchema.TaggedEnum({
  ClickedToggle: { lineId: Schema.String, checked: Schema.Boolean },
  SucceededToggle: {},
  FailedToggle: { error: BackendError },
  UpdatedName: { value: Schema.String },
  UpdatedQuantity: { value: Schema.String },
  UpdatedPrice: { value: Schema.String },
  /** The supermarket's id, "" for none. */
  ChoseStore: { value: Schema.String },
  ToggledAlways: {},
  SubmittedProduct: {},
  ClickedSuggestion: { product: ProductInput },
  SucceededAdd: {},
  FailedAdd: { input: ProductInput, always: Schema.Boolean, error: BackendError },
  ClickedRemove: { id: Schema.String, name: Schema.String },
  ClickedUndo: {},
  SucceededRemoval: {},
  FailedRemoval: { lineId: Schema.String, removed: Schema.Boolean, error: BackendError },
  UndoTimeEnded: { id: Schema.String },
  ClickedCopy: {},
  SucceededCopy: { listId: Schema.String },
  ClickedRestore: {},
  SucceededRestore: {},
  FailedAction: { error: BackendError },
  ChangedConnection: { online: Schema.Boolean }
})

/** Ticks one line. Queued per line so quick double taps apply in order. */
export class ToggleLine extends Command.Service<ToggleLine>()("groceries/ToggleLine", {
  args: { lineId: Schema.String, checked: Schema.Boolean },
  success: ShoppingListMessage,
  mode: "queue",
  group: ["lineId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ checked, lineId }) =>
      backend.setLineChecked(lineId, checked).pipe(
        Effect.match({
          onSuccess: () => ShoppingListMessage.SucceededToggle(),
          onFailure: (error) => ShoppingListMessage.FailedToggle({ error })
        })
      )
    )
  )
}

/** Adds a product. Queued: several can be written one after another without waiting. */
export class AddProduct extends Command.Service<AddProduct>()("groceries/AddProduct", {
  args: { listId: Schema.String, input: ProductInput, always: Schema.Boolean },
  success: ShoppingListMessage,
  mode: "queue"
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ always, input, listId }) =>
      backend.addToShoppingList(listId, input, always).pipe(
        Effect.match({
          onSuccess: () => ShoppingListMessage.SucceededAdd(),
          onFailure: (error) => ShoppingListMessage.FailedAdd({ input, always, error })
        })
      )
    )
  )
}

/** Takes a line off the list, or puts it back. Queued per line: "Deshacer" waits for the removal. */
export class SetLineRemoved extends Command.Service<SetLineRemoved>()("groceries/SetLineRemoved", {
  args: { lineId: Schema.String, removed: Schema.Boolean },
  success: ShoppingListMessage,
  mode: "queue",
  group: ["lineId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ lineId, removed }) =>
      (removed ? backend.removeShoppingLine(lineId) : backend.restoreShoppingLine(lineId)).pipe(
        Effect.match({
          onSuccess: () => ShoppingListMessage.SucceededRemoval(),
          onFailure: (error) => ShoppingListMessage.FailedRemoval({ lineId, removed, error })
        })
      )
    )
  )
}

export class CopyShoppingList extends Command.Service<CopyShoppingList>()("groceries/CopyShoppingList", {
  args: { listId: Schema.String },
  success: ShoppingListMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ listId }) =>
      backend.createShoppingList({ name: null, payPeriodId: null, from: "copy", copyOf: listId }).pipe(
        Effect.match({
          onSuccess: (id) => ShoppingListMessage.SucceededCopy({ listId: id }),
          onFailure: (error) => ShoppingListMessage.FailedAction({ error })
        })
      )
    )
  )
}

export class RestoreShoppingList extends Command.Service<RestoreShoppingList>()("groceries/RestoreShoppingList", {
  args: { listId: Schema.String },
  success: ShoppingListMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ listId }) =>
      backend.restoreShoppingList(listId).pipe(
        Effect.match({
          onSuccess: () => ShoppingListMessage.SucceededRestore(),
          onFailure: (error) => ShoppingListMessage.FailedAction({ error })
        })
      )
    )
  )
}

const AppNavigation = Router.navigable(AppRoute)
const ProductField = Html.ref("ProductField", "input")
const focusProduct = HtmlCommand.focus(ProductField, () => Component.noop, { preventScroll: true })

const ListDef = Html.component({
  name: "ShoppingListPage",
  props: Schema.Struct({ listId: Schema.String }),
  model: Schema.Struct({
    name: Schema.String,
    quantity: Schema.String,
    price: Schema.String,
    /** The supermarket chosen: its id, "" for none; null = not chosen, the one the product is known by. */
    store: Schema.NullOr(Schema.String),
    always: Schema.Boolean,
    addError: Schema.NullOr(Schema.String),
    /** Lines taken off here: not shown from the first moment, without waiting for the list to be read again. */
    hidden: Schema.Array(Schema.String),
    undo: Schema.NullOr(Removed),
    error: Schema.NullOr(BackendError),
    busy: Schema.Boolean,
    offline: Schema.Boolean
  }),
  message: ShoppingListMessage,
  queries: {
    detail: { query: GetShoppingList, args: ({ props }) => ({ listId: props.listId }) },
    stores: { query: ListGroceryStores, args: () => ({}) },
    // While something is being written, and on a list that is still empty.
    suggestions: {
      query: SuggestProducts,
      args: ({ model, props, queries }) => {
        const detail = queries.detail
        if (model.offline || !AsyncResult.isSuccess(detail) || detail.value.list.state !== "open") return undefined
        const query = model.name.trim()
        return query === "" && detail.value.items.length > 0 ? undefined : { listId: props.listId, query }
      },
      debounce: "150 millis"
    }
  }
})
type Model = typeof ListDef.model.Type

// ---- the bar that stays in view ----

const Bar = ListDef.fragment((h, detail: ShoppingListDetail) => {
  const list = detail.list
  const figure = (label: string, testId: string, amount: number, main = false) =>
    h.div.class("list-bar__figure", main && "is-main").children(
      h.dt.children(label),
      h.dd.attr("data-testid", testId).children(crc(amount))
    )
  return h.section.class("list-bar").attr("aria-label", "Total de la lista").attr("data-testid", "list-bar").children(
    h.div.class("list-bar__card").children(
      h.dl.class("list-bar__figures").children(
        figure("Total", "list-total", list.totalEstimated, true),
        figure("En el carrito", "list-in-cart", list.inCart),
        figure("Falta", "list-left", list.leftToBuy)
      ),
      Progress(h, list),
      h.p.class("list-bar__foot").children(
        h.span.attr("data-testid", "list-progress").children(`${list.checkedCount} de ${list.itemCount} en el carrito`),
        list.unpricedCount > 0 &&
          h.span.class("list-bar__unpriced").attr("data-testid", "list-unpriced").children(`+ ${unpricedText(list.unpricedCount)}`)
      )
    )
  )
})

// ---- writing products ----

/** Without a supermarket: the database gives it the one it is known by. */
const suggestionInput = (s: ProductSuggestion): ProductInput => ({
  name: s.name, quantity: s.quantity, unitPriceCrc: s.unitPriceCrc, note: s.note
})

const AddForm = ListDef.fragment((h, model: Model, empty: boolean) => {
  const writing = model.name.trim() !== ""
  const suggestions = AsyncResult.isSuccess(h.queries.suggestions) && (writing || empty) ? h.queries.suggestions.value : []
  const stores = h.queries.stores
  // Shown before it is added: the supermarket a known product already has, until another is chosen.
  const known = suggestions.find((s) => s.isExact)?.storeId ?? ""
  const store = model.store ?? known
  return h.form.class("add-product").attr("aria-label", "Agregar producto").attr("novalidate", "").attr("data-testid", "add-product")
    .on("submit", ShoppingListMessage.SubmittedProduct()).children(
      h.div.class("add-product__line").children(
        h.label.class("visually-hidden").attr("for", "producto").children("Producto"),
        h.input.ref(ProductField).class("input").id("producto").attr("name", "producto").attr("type", "text").attr("autocomplete", "off")
          .attr("enterkeyhint", "done").attr("placeholder", "Agregar producto…")
          .attr("aria-invalid", model.addError !== null ? "true" : undefined)
          .attr("aria-describedby", model.addError !== null ? "producto-error" : undefined)
          .value(model.name).on("input", ({ value }) => ShoppingListMessage.UpdatedName({ value })),
        h.button.class("add-product__button").attr("type", "submit").attr("aria-label", "Agregar").children(PlusIcon(h))
      ),
      model.addError !== null && h.p.class("field__error").id("producto-error").attr("role", "alert").children(model.addError),
      suggestions.length > 0 &&
        h.div.class("chips").attr("role", "group").attr("aria-label", "Productos conocidos").attr("data-testid", "suggestions").children(
          ...suggestions.map((s) =>
            h.button.key(s.name).class("btn btn--chip").attr("type", "button").attr("data-testid", "suggestion")
              .on("click", ShoppingListMessage.ClickedSuggestion({ product: suggestionInput(s) }))
              .children(PlusIcon(h), s.quantity !== null ? `${s.name} · ${s.quantity}` : s.name)
          )
        ),
      writing && h.div.class("field-pair").children(
        TextField(h, {
          id: "cantidad", label: "Cantidad (opcional)", value: model.quantity, placeholder: "Ej. 4",
          onInput: (value) => ShoppingListMessage.UpdatedQuantity({ value })
        }),
        TextField(h, {
          id: "precio", label: "Precio por unidad (₡)", value: model.price, placeholder: "0", inputMode: "numeric",
          onInput: (value) => ShoppingListMessage.UpdatedPrice({ value: typedColones(value) })
        })
      ),
      writing && AsyncResult.isSuccess(stores) && SelectField(h, {
        id: "supermercado",
        label: "Supermercado",
        value: store,
        options: storeOptions(stores.value, store),
        hint: model.store === null && known !== "" ? "El que ya tiene este producto." : undefined,
        onChange: (value) => ShoppingListMessage.ChoseStore({ value })
      }),
      writing && h.label.class("check").children(
        h.input.attr("type", "checkbox").attr("name", "siempre").checked(model.always).on("change", ShoppingListMessage.ToggledAlways()),
        h.span.class("check__text").children("Guardar también en la lista de siempre")
      )
    )
})

// ---- the products ----

const Line = ListDef.fragment((h, item: ShoppingLine, offline: boolean) => {
  const inCart = item.checkedAt !== null
  const detail = [quantityText(item), inCart ? item.checkedByName : null].filter((x) => x !== null).join(" · ")
  return h.div.class("shop-line", inCart && "row--paid", storeRowClass(item)).attr("data-testid", "shop-line").attr("data-line-id", item.id).children(
    // The whole line ticks: in the store the name is the easy thing to touch.
    h.button.class("shop-line__tick").attr("type", "button").attr("aria-pressed", inCart ? "true" : "false")
      .attr("data-testid", "line-toggle").disabled(h.isRunning(ToggleLine, { lineId: item.id }))
      .on("click", ShoppingListMessage.ClickedToggle({ lineId: item.id, checked: !inCart })).children(
        h.span.class("row__circle").children(inCart && CheckIcon(h)),
        h.span.class("grocery-name").children(
          h.span.class("row__name").children(
            h.span.class("visually-hidden").children("En el carrito: "),
            item.name,
            h.span.class("row__tags").children(StoreTag(h, item))
          ),
          item.note !== null && h.span.class("grocery-note").attr("data-testid", "line-note").children(item.note),
          detail !== "" && h.span.class("small muted").attr("data-testid", "line-detail").children(detail)
        ),
        item.priceCrc !== null
          ? h.span.class("row__amount").attr("data-testid", "line-price").children(crc(item.priceCrc))
          : h.span.class("small muted shop-line__unpriced").attr("data-testid", "line-price").children("sin precio")
      ),
    offline
      ? h.span.attr("hidden", "")
      : h.a.class("shop-line__edit").attr("href", AppRoute.ShoppingLine.href({ params: { listId: item.listId, lineId: item.id } }))
        .attr("aria-label", `Cambiar ${item.name}`).attr("data-testid", "line-edit").children(SymbolIcon(h, "edit"))
  )
})

const Open = ListDef.fragment((h, model: Model, detail: ShoppingListDetail) => {
  const list = detail.list
  const items = detail.items.filter((i) => !model.hidden.includes(i.id))
  const pending = items.filter((i) => i.checkedAt === null)
  const inCart = items.filter((i) => i.checkedAt !== null)
  const empty = items.length === 0
  const line = (item: ShoppingLine) =>
    SwipeRow(h, {
      key: item.id,
      name: item.name,
      onRemove: model.offline ? null : ShoppingListMessage.ClickedRemove({ id: item.id, name: item.name })
    }, Line(h, item, model.offline))
  return h.div.class("stack").children(
    Bar(h, detail),
    detail.pendingSync > 0 &&
      h.p.class("notice").attr("role", "status").attr("data-testid", "list-pending").children(
        detail.pendingSync === 1
          ? "1 marca guardada en este teléfono. Se envía sola cuando vuelva la conexión."
          : `${detail.pendingSync} marcas guardadas en este teléfono. Se envían solas cuando vuelva la conexión.`
      ),
    model.error !== null && Alert(h, errorText(model.error)),
    !model.offline && AddForm(h, model, empty),
    StoreTotals(h, "trip", detail.stores),
    h.section.class("split").attr("aria-labelledby", "to-buy-title").attr("data-testid", "to-buy").children(
      h.h2.class("section-title").attr("id", "to-buy-title").children("Por comprar"),
      h.div.class("rows").children(
        pending.length === 0 &&
          h.p.class("muted small row").attr("data-testid", empty ? "list-empty" : "all-in-cart")
            .children(empty ? "Todavía no hay productos. Escriba el primero arriba." : "Todo está en el carrito."),
        ...pending.map(line)
      )
    ),
    inCart.length > 0 &&
      h.section.class("split").attr("aria-labelledby", "cart-title").attr("data-testid", "in-cart").children(
        h.h2.class("section-title").attr("id", "cart-title").children("En el carrito"),
        h.div.class("rows").children(...inCart.map(line))
      ),
    !empty && !model.offline && h.p.class("small muted center touch-hint").children("Deslice un producto a la izquierda para quitarlo."),
    model.offline
      ? h.p.class("small muted center").children("Sin conexión: puede marcar productos. Para agregar, cambiar o terminar hace falta conexión.")
      : !empty && h.a.class("btn btn--primary btn--block").attr("href", AppRoute.FinishList.href({ params: { listId: list.id } }))
        .attr("data-testid", "finish-list").children("Terminar compra"),
    NotesBoard(h, { key: `notes-${list.id}`, props: { scope: tripScope(list.id), title: "Notas de esta lista" } }),
    UndoToast(h, model.undo, ShoppingListMessage.ClickedUndo())
  )
})

// ---- finished and deleted ----

const notedText = (list: ShoppingList): string =>
  list.noteUndone
    ? "su anotación en el presupuesto se deshizo"
    : list.expenseName === null
    ? "no se anotó en el presupuesto"
    : `anotada en ${list.expenseName}${list.expenseMonthLabel !== null ? ` de ${list.expenseMonthLabel}` : ""}`

const Lines = ListDef.fragment((h, title: string, testId: string, items: ReadonlyArray<ShoppingLine>) =>
  items.length === 0
    ? h.span.attr("hidden", "")
    : h.section.class("split").attr("data-testid", testId).children(
      h.h2.class("section-title").children(`${title} (${items.length})`),
      h.div.class("rows").children(...items.map((i) => StaticLine(h, i)))
    ))

const Finished = ListDef.fragment((h, model: Model, detail: ShoppingListDetail) => {
  const list = detail.list
  const cell = (label: string, testId: string, text: string) =>
    h.div.class("split-totals__cell").children(h.dt.children(label), h.dd.attr("data-testid", testId).children(text))
  return h.div.class("stack").children(
    h.section.class("card past-trip-summary").attr("aria-label", "Resumen de la compra").attr("data-testid", "finished-summary").children(
      h.div.class("split__head").children(
        h.span.class("big-number").attr("data-testid", "finished-count").children(`${list.checkedCount} de ${list.itemCount}`),
        h.span.class("small muted").children("comprados")
      ),
      h.dl.class("split-totals split-totals--plain").children(
        cell("Pagado", "finished-paid", list.paidCrc !== null ? crc(list.paidCrc) : "Sin anotar"),
        cell("Estimado", "finished-estimated", crc(list.inCart)),
        cell("Quedó", "finished-left", crc(list.leftToBuy))
      ),
      h.p.class("small muted").attr("data-testid", "finished-meta").children(
        `Terminada ${whenShort(list.finishedAt ?? "")}${list.finishedByName !== null ? ` por ${list.finishedByName}` : ""} · `,
        list.expenseId !== null && list.expenseMonthId !== null
          ? h.a.class("finished-expense").attr("href", AppRoute.EditExpense.href({ params: { monthId: list.expenseMonthId, expenseId: list.expenseId } }))
            .attr("data-testid", "finished-expense").children(notedText(list))
          : notedText(list)
      )
    ),
    model.error !== null && Alert(h, errorText(model.error)),
    h.button.class("btn btn--outline btn--block").attr("type", "button").attr("data-testid", "copy-list").disabled(model.busy || model.offline)
      .on("click", ShoppingListMessage.ClickedCopy()).children(SymbolIcon(h, "copy"), model.busy ? "Copiando…" : "Copiar en una lista nueva"),
    StoreTotals(h, "past", detail.stores),
    Lines(h, "Se compró", "bought", detail.items.filter((i) => i.checkedAt !== null)),
    Lines(h, "No se compró", "not-bought", detail.items.filter((i) => i.checkedAt === null)),
    NotesBoard(h, { key: `notes-${list.id}`, props: { scope: tripScope(list.id), title: "Notas de esta lista" } })
  )
})

const Deleted = ListDef.fragment((h, model: Model, detail: ShoppingListDetail) =>
  h.div.class("stack").children(
    h.section.class("card").attr("data-testid", "list-deleted").children(
      h.span.class("card__title").children("Esta lista está eliminada"),
      h.span.class("small muted").children(
        `${whenShort(detail.list.deletedAt ?? "")} · ${detail.list.deletedByName ?? "alguien"} la eliminó. Al restaurarla vuelve como estaba.`
      ),
      model.error !== null && Alert(h, errorText(model.error)),
      h.button.class("btn btn--primary").attr("type", "button").attr("data-testid", "restore-list").disabled(model.busy || model.offline)
        .on("click", ShoppingListMessage.ClickedRestore()).children(model.busy ? "Restaurando…" : "Restaurar lista")
    ),
    Lines(h, "Productos", "deleted-lines", detail.items)
  ))

const PayLine = ListDef.fragment((h, model: Model, list: ShoppingList) => {
  const pay = listPayLabel(list)
  return h.div.class("list-meta").children(
    h.span.class("list-meta__pay", pay !== null && "is-attached").attr("data-testid", "list-pay").children(
      SymbolIcon(h, "calendar"),
      list.slot !== null && list.payDate !== null ? `${payLabel(list.slot, list.payDate)}${list.monthClosed ? " · mes cerrado" : ""}` : "Sin asignar a un pago"
    ),
    list.state === "open" && !model.offline &&
      h.a.class("text-link").attr("href", AppRoute.EditList.href({ params: { listId: list.id } })).attr("data-testid", "edit-list")
        .children(pay === null ? "Asignar o editar" : "Editar lista")
  )
})

// `undo`: once a product is added, "Deshacer" could put the same one twice.
const clearForm = { name: "", quantity: "", price: "", store: null, always: false, addError: null, error: null, undo: null }

export const ShoppingListPageNoDeps = ListDef.make({
  init: () => ({ ...clearForm, hidden: [], busy: false, offline: false }),
  update: {
    ClickedToggle: ($, { checked, lineId }) => $.evolve({ error: null }).run(ToggleLine.make({ lineId, checked })),
    SucceededToggle: ($) => $.model,
    FailedToggle: ($, { error }) => $.evolve({ error }),
    UpdatedName: ($, { value }) => $.evolve({ name: value, addError: null }),
    UpdatedQuantity: ($, { value }) => $.evolve({ quantity: value }),
    UpdatedPrice: ($, { value }) => $.evolve({ price: value }),
    ChoseStore: ($, { value }) => $.evolve({ store: value }),
    ToggledAlways: ($) => $.evolve({ always: !$.model.always }),
    // The form empties at once and keeps the keyboard: the next product can be written already.
    SubmittedProduct: ($) => {
      const m = $.model
      if (m.name.trim() === "") return $.evolve({ addError: "Escriba el producto." }).run(focusProduct)
      const quantity = m.quantity.trim()
      return $.evolve(clearForm).run(
        AddProduct.make({
          listId: $.props.listId,
          input: {
            name: m.name.trim(),
            quantity: quantity === "" ? null : quantity,
            unitPriceCrc: parseColones(m.price) ?? null,
            note: null,
            ...(m.store === null ? {} : { storeId: m.store === "" ? null : m.store })
          },
          always: m.always
        }),
        focusProduct
      )
    },
    ClickedSuggestion: ($, { product }) =>
      $.evolve(clearForm).run(AddProduct.make({ listId: $.props.listId, input: product, always: false })),
    SucceededAdd: ($) => $.model,
    // Refused: say which one and why; what was typed comes back unless something else is being written.
    FailedAdd: ($, { always, error, input }) => {
      const addError = `«${input.name}»: ${errorText(error)}`
      return $.model.name.trim() !== ""
        ? $.evolve({ addError })
        : $.evolve({
          addError,
          name: input.name,
          quantity: input.quantity ?? "",
          price: input.unitPriceCrc === null ? "" : typedColones(String(input.unitPriceCrc)),
          store: input.storeId === undefined ? null : input.storeId ?? "",
          always
        })
    },
    ClickedRemove: ($, { id, name }) =>
      $.evolve({ hidden: [...$.model.hidden, id], undo: { id, name }, error: null }).run(
        SetLineRemoved.make({ lineId: id, removed: true }),
        UndoTime.make({ id }).pipe(Command.map((ended) => ShoppingListMessage.UndoTimeEnded({ id: ended })))
      ),
    ClickedUndo: ($) => {
      const undo = $.model.undo
      if (undo === null) return $.model
      return $.evolve({ hidden: $.model.hidden.filter((id) => id !== undo.id), undo: null, error: null })
        .run(SetLineRemoved.make({ lineId: undo.id, removed: false }))
    },
    SucceededRemoval: ($) => $.model,
    // Not taken off: it shows again, with the reason.
    FailedRemoval: ($, { error, lineId, removed }) =>
      $.evolve({
        error,
        ...(removed ? { hidden: $.model.hidden.filter((id) => id !== lineId), undo: $.model.undo?.id === lineId ? null : $.model.undo } : {})
      }),
    UndoTimeEnded: ($, { id }) => ($.model.undo?.id === id ? $.evolve({ undo: null }) : $.model),
    ClickedCopy: ($) => ($.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(CopyShoppingList.make({ listId: $.props.listId }))),
    SucceededCopy: ($, { listId }) =>
      $.evolve({ busy: false }).run(AppNavigation.ShoppingList.push({ params: { listId } }).pipe(Command.asNoop)),
    ClickedRestore: ($) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(RestoreShoppingList.make({ listId: $.props.listId })),
    SucceededRestore: ($) => $.evolve({ busy: false }),
    FailedAction: ($, { error }) => $.evolve({ busy: false, error }),
    ChangedConnection: ($, { online }) => $.evolve({ offline: !online })
  },
  subscriptions: () => [
    Subscription.make(
      "connection",
      Stream.unwrap(Backend.useSync((backend) => backend.connection)).pipe(
        Stream.map((c) => ShoppingListMessage.ChangedConnection({ online: c.online }))
      )
    )
  ],
  head: ({ queries }) => [Head.title(AsyncResult.isSuccess(queries.detail) ? queries.detail.value.list.name : "Lista")],
  view: (h, model) => {
    const detail = h.queries.detail
    const list = AsyncResult.isSuccess(detail) ? detail.value.list : undefined
    return Page(h, "Lista").attr("aria-busy", AsyncResult.isWaiting(detail) ? "true" : undefined).children(
      h.div.class("list-head").children(
        PageHeader(h, { title: list?.name ?? "Lista" }).children(
          TextLink(h, list?.state === "finished" ? AppRoute.FinishedLists.href() : AppRoute.Groceries.href())
            .children(list?.state === "finished" ? "Terminadas" : "Listas")
        ),
        list !== undefined && PayLine(h, model, list)
      ),
      AsyncResult.match(detail, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return error?.reason === "not_found" || error?.reason === "invalid"
            ? h.section.class("card").attr("data-testid", "list-missing").children(
              h.span.class("card__title").children("Esta lista no existe."),
              h.a.class("btn btn--outline").attr("href", AppRoute.Groceries.href()).children("Ver las listas")
            )
            : Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la lista.")
        },
        onSuccess: ({ value }) =>
          value.list.state === "open" ? Open(h, model, value) : value.list.state === "finished" ? Finished(h, model, value) : Deleted(h, model, value)
      })
    )
  }
})

export const ShoppingListPage = ShoppingListPageNoDeps.pipe(
  Component.provide([GetShoppingList.layer, ListGroceryStores.layer, SuggestProducts.layer, ToggleLine.layer, AddProduct.layer, SetLineRemoved.layer, CopyShoppingList.layer, RestoreShoppingList.layer])
)
