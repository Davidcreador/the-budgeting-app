// "La lista de siempre" (#/super/lista): what is bought almost every time, the template a new list
// can start from. Changing it does not touch the lists already made. The count and the total
// come from grocery_lists_summary.
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { quantityText, unpricedText, type UsualProduct } from "#domain/Groceries"
import { GetUsualList } from "#queries/GroceryQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChevronIcon, Loading, Page, PageHeader, PlusIcon, TextLink } from "#components/Ui"
import { storeRowClass, StoreTag, StoreTotals } from "#components/GroceryStores"
import { Removed, SwipeRow, UndoTime, UndoToast } from "#components/SwipeRow"
import { AppRoute } from "../../routes.ts"

export const UsualListMessage = UiSchema.TaggedEnum({
  ClickedRemove: { id: Schema.String, name: Schema.String },
  ClickedUndo: {},
  SucceededRemoval: {},
  FailedRemoval: { itemId: Schema.String, removed: Schema.Boolean, error: BackendError },
  UndoTimeEnded: { id: Schema.String }
})

/** Takes a product off the usual list, or puts it back. Queued per product: "Deshacer" waits for the removal. */
export class SetUsualRemoved extends Command.Service<SetUsualRemoved>()("groceries/SetUsualRemoved", {
  args: { itemId: Schema.String, removed: Schema.Boolean },
  success: UsualListMessage,
  mode: "queue",
  group: ["itemId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ itemId, removed }) =>
      backend.setUsualProductActive(itemId, !removed).pipe(
        Effect.match({
          onSuccess: () => UsualListMessage.SucceededRemoval(),
          onFailure: (error) => UsualListMessage.FailedRemoval({ itemId, removed, error })
        })
      )
    )
  )
}

const UsualDef = Html.component({
  name: "UsualListPage",
  model: Schema.Struct({
    /** Products taken off here: not shown from the first moment, without waiting for the list to be read again. */
    hidden: Schema.Array(Schema.String),
    undo: Schema.NullOr(Removed),
    error: Schema.NullOr(BackendError)
  }),
  message: UsualListMessage,
  queries: { list: { query: GetUsualList, args: () => ({}) } }
})

const Product = UsualDef.fragment((h, item: UsualProduct) =>
  SwipeRow(h, { key: item.id, name: item.name, onRemove: UsualListMessage.ClickedRemove({ id: item.id, name: item.name }) },
    h.a.class("row row__link", storeRowClass(item)).attr("data-testid", "usual-product")
      .attr("href", AppRoute.UsualProduct.href({ params: { itemId: item.id } }))
      .children(
        h.span.class("grocery-name").children(
          h.span.class("row__name").children(item.name, h.span.class("row__tags").children(StoreTag(h, item))),
          item.quantity !== null && h.span.class("small muted").attr("data-testid", "line-detail").children(quantityText(item)),
          item.note !== null && h.span.class("grocery-note").attr("data-testid", "line-note").children(item.note)
        ),
        item.priceCrc !== null
          ? h.span.class("row__amount").children(crc(item.priceCrc))
          : h.span.class("small muted").children("sin precio"),
        h.span.class("visually-hidden").children(". Editar"),
        ChevronIcon(h)
      )))

export const UsualListPageNoDeps = UsualDef.make({
  init: () => ({ hidden: [], undo: null, error: null }),
  update: {
    ClickedRemove: ($, { id, name }) =>
      $.evolve({ hidden: [...$.model.hidden, id], undo: { id, name }, error: null }).run(
        SetUsualRemoved.make({ itemId: id, removed: true }),
        UndoTime.make({ id }).pipe(Command.map((ended) => UsualListMessage.UndoTimeEnded({ id: ended })))
      ),
    ClickedUndo: ($) => {
      const undo = $.model.undo
      if (undo === null) return $.model
      return $.evolve({ hidden: $.model.hidden.filter((id) => id !== undo.id), undo: null, error: null })
        .run(SetUsualRemoved.make({ itemId: undo.id, removed: false }))
    },
    SucceededRemoval: ($) => $.model,
    // Not taken off: it shows again, with the reason.
    FailedRemoval: ($, { error, itemId, removed }) =>
      $.evolve({
        error,
        ...(removed ? { hidden: $.model.hidden.filter((id) => id !== itemId), undo: $.model.undo?.id === itemId ? null : $.model.undo } : {})
      }),
    UndoTimeEnded: ($, { id }) => ($.model.undo?.id === id ? $.evolve({ undo: null }) : $.model)
  },
  head: () => [Head.title("La lista de siempre")],
  view: (h, model) =>
    Page(h, "La lista de siempre").children(
      PageHeader(h, { title: "La lista de siempre", eyebrow: "Súper" }).children(
        TextLink(h, AppRoute.Groceries.href()).children("Listas")
      ),
      h.p.class("muted").children(
        "Lo que compran casi siempre. Al crear una lista puede empezar con todo esto. Cambiarla no toca las listas que ya hizo."
      ),
      AsyncResult.match(h.queries.list, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la lista.")
        },
        onSuccess: ({ value }) =>
          h.div.class("stack").children(
            h.section.class("card").attr("data-testid", "usual-summary").children(
              h.span.class("small muted").attr("data-testid", "usual-count").children(
                `${value.itemCount} ${value.itemCount === 1 ? "producto" : "productos"} · estimado`
              ),
              h.span.class("big-number").attr("data-testid", "usual-total").children(crc(value.totalEstimated)),
              value.unpricedCount > 0 &&
                h.span.class("small muted").attr("data-testid", "usual-unpriced").children(`+ ${unpricedText(value.unpricedCount)}`)
            ),
            model.error !== null && Alert(h, errorText(model.error)),
            StoreTotals(h, "list", value.stores),
            h.div.class("rows").attr("data-testid", "usual-list").children(
              value.items.length === 0 &&
                h.p.class("muted small row").attr("data-testid", "usual-empty").children("Todavía no hay productos en la lista."),
              ...value.items.filter((item) => !model.hidden.includes(item.id)).map((item) => Product(h, item)),
              h.a.class("add-link").attr("href", AppRoute.NewUsualProduct.href()).children(PlusIcon(h), "Agregar producto")
            ),
            h.a.class("btn btn--outline btn--block").attr("href", AppRoute.GroceryStores.href()).attr("data-testid", "manage-stores")
              .children("Supermercados"),
            h.span.class("small muted center").children(
              "Toque un producto para cambiarlo. Deslícelo a la izquierda para quitarlo."
            ),
            UndoToast(h, model.undo, UsualListMessage.ClickedUndo())
          )
      })
    )
})

export const UsualListPage = UsualListPageNoDeps.pipe(Component.provide([GetUsualList.layer, SetUsualRemoved.layer]))
