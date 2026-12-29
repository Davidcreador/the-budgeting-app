// "Súper" (#/super): the shopping trip in progress, as a checklist for the store. It starts
// from the usual list; tapping a circle puts the product in the cart (and shows who did it on
// both phones). The three figures come from grocery_trip_summary. Ticks also work without
// signal: they are kept on the phone and sent later (see SupabaseBackend).
import { Backend } from "#backend/Backend"
import { BackendError } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, whenShort } from "#domain/Format"
import { type GroceryTrip, type GroceryTripItem, quantityText } from "#domain/Groceries"
import { GetGroceryTrip } from "#queries/GroceryQueries"
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, CheckIcon, ChevronIcon, Loading, Page, PageHeader, PillLink, PlusIcon } from "#components/Ui"
import { NotesBoard } from "#components/NotesBoard"
import { storeRowClass, StoreTag, StoreTotals } from "#components/GroceryStores"
import { tripScope } from "#domain/Notes"
import { AppRoute } from "../../routes.ts"

export const GroceriesMessage = UiSchema.TaggedEnum({
  ClickedToggle: { lineId: Schema.String, checked: Schema.Boolean },
  SucceededToggle: {},
  FailedToggle: { error: BackendError }
})

/** Ticks one line. Queued per line so quick double taps apply in order. */
export class ToggleGrocery extends Command.Service<ToggleGrocery>()("groceries/ToggleGrocery", {
  args: { lineId: Schema.String, checked: Schema.Boolean },
  success: GroceriesMessage,
  mode: "queue",
  group: ["lineId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ checked, lineId }) =>
      backend.setGroceryChecked(lineId, checked).pipe(
        Effect.match({
          onSuccess: () => GroceriesMessage.SucceededToggle(),
          onFailure: (error) => GroceriesMessage.FailedToggle({ error })
        })
      )
    )
  )
}

const GroceriesModel = Schema.Struct({
  error: Schema.NullOr(BackendError)
})
type GroceriesModel = typeof GroceriesModel.Type

const GroceriesDef = Html.component({
  name: "GroceriesPage",
  model: GroceriesModel,
  message: GroceriesMessage,
  queries: { trip: { query: GetGroceryTrip, args: () => ({}) } }
})

const Line = GroceriesDef.fragment((h, item: GroceryTripItem) => {
  const inCart = item.checkedAt !== null
  const busy = h.isRunning(ToggleGrocery, { lineId: item.id })
  return h.div.key(item.id).class("row grocery-line", inCart && "row--paid", storeRowClass(item)).attr("data-testid", "grocery-line").attr("data-line-id", item.id)
    .children(
      h.button.class("row__check").attr("type", "button")
        .attr("aria-pressed", inCart ? "true" : "false")
        .attr("aria-label", `En el carrito: ${item.name}`)
        .attr("data-testid", "grocery-toggle")
        .disabled(busy)
        .on("click", GroceriesMessage.ClickedToggle({ lineId: item.id, checked: !inCart }))
        .children(h.span.class("row__circle").children(inCart && CheckIcon(h))),
      h.a.class("row__link").attr("href", AppRoute.GroceryTripItem.href({ params: { lineId: item.id } }))
        .children(
          h.span.class("grocery-name").children(
            h.span.class("row__name").children(
              item.name,
              (item.storeId !== null || item.itemId === null) &&
                h.span.class("row__tags").children(
                  StoreTag(h, item),
                  item.itemId === null && h.span.class("badge badge--blue").attr("data-testid", "grocery-once").children("Solo esta vez")
                )
            ),
            item.note !== null && h.span.class("grocery-note").attr("data-testid", "grocery-note").children(item.note),
            (item.quantity !== null || (inCart && item.checkedByName !== null)) &&
              h.span.class("small muted").attr("data-testid", "grocery-detail").children(
                [quantityText(item) ?? undefined, inCart && item.checkedByName !== null ? item.checkedByName : undefined]
                  .filter((x) => x !== undefined).join(" · ")
              )
          ),
          item.priceCrc !== null && h.span.class("row__amount").attr("data-testid", "grocery-price").children(crc(item.priceCrc)),
          // The link's name is what it shows (product, note, quantity, price), then what it does.
          h.span.class("visually-hidden").children(". Editar")
        )
    )
})

const Summary = GroceriesDef.fragment((h, trip: GroceryTrip) =>
  h.section.class("card grocery-summary").attr("aria-label", "Avance de la compra").attr("data-testid", "grocery-summary").children(
    h.div.class("split__head").children(
      h.span.class("big-number").attr("data-testid", "grocery-progress").children(`${trip.checkedCount} de ${trip.itemCount}`),
      h.span.class("small muted").children("en el carrito")
    ),
    h.div.class("progress").attr("role", "progressbar").attr("aria-label", "Productos en el carrito")
      .attr("aria-valuemin", "0").attr("aria-valuemax", String(trip.itemCount)).attr("aria-valuenow", String(trip.checkedCount))
      .children(h.div.class("progress__bar").style({ width: `${trip.itemCount === 0 ? 0 : Math.round((trip.checkedCount / trip.itemCount) * 100)}%` })),
    h.dl.class("split-totals split-totals--plain").attr("aria-label", "Estimado de la compra").children(
      h.div.class("split-totals__cell").children(
        h.dt.children("Estimado"),
        h.dd.attr("data-testid", "grocery-total").children(crc(trip.totalEstimated))
      ),
      h.div.class("split-totals__cell").children(
        h.dt.children("En carrito"),
        h.dd.attr("data-testid", "grocery-in-cart").children(crc(trip.inCart))
      ),
      h.div.class("split-totals__cell").children(
        h.dt.children("Falta"),
        h.dd.attr("data-testid", "grocery-left").children(crc(trip.leftToBuy))
      )
    ),
    trip.pendingSync > 0 &&
      h.p.class("notice").attr("role", "status").attr("data-testid", "grocery-pending").children(
        trip.pendingSync === 1
          ? "Sin señal: 1 marca guardada en este teléfono. Se envía sola cuando vuelva la conexión."
          : `Sin señal: ${trip.pendingSync} marcas guardadas en este teléfono. Se envían solas cuando vuelva la conexión.`
      )
  ))

const Content = GroceriesDef.fragment((h, model: GroceriesModel, trip: GroceryTrip) => {
  const pending = trip.items.filter((i) => i.checkedAt === null)
  const inCart = trip.items.filter((i) => i.checkedAt !== null)
  const addHref = AppRoute.GroceryAdd.href()
  if (trip.items.length === 0) {
    return h.div.class("stack").children(
      h.section.class("card empty").attr("data-testid", "grocery-empty").children(
        h.h2.class("section-title").children("La lista está vacía"),
        h.p.class("muted").children(
          "Anote en la lista de siempre lo que compran casi todas las veces. Cada compra empieza con esa lista, y aquí se va marcando en el súper."
        ),
        h.a.class("btn btn--primary").attr("href", AppRoute.GroceryListNew.href()).children("Agregar a la lista de siempre"),
        h.a.class("text-link").attr("href", addHref).children("Agregar algo solo para esta compra")
      ),
      h.div.class("rows").children(
        h.a.class("row row__link row--last").attr("href", AppRoute.GroceryHistory.href()).attr("data-testid", "grocery-history-link")
          .children(h.span.class("row__name").children("Compras anteriores"), ChevronIcon(h))
      ),
      // The trip's notes, even before there is anything on the list.
      NotesBoard(h, { key: `notes-${trip.id}`, props: { scope: tripScope(trip.id), title: "Notas de esta compra" } })
    )
  }
  return h.div.class("stack").children(
    Summary(h, trip),
    StoreTotals(h, "trip", trip.stores),
    model.error !== null && Alert(h, errorText(model.error)),
    h.section.class("split").attr("aria-labelledby", "grocery-pending-title").attr("data-testid", "grocery-to-buy").children(
      h.div.class("split__head").children(
        h.h2.class("section-title").attr("id", "grocery-pending-title").children("Por comprar"),
        pending.length > 0 && inCart.length === 0 && h.span.class("small muted").children("Marque lo que va en el carrito")
      ),
      h.div.class("rows").children(
        pending.length === 0 && h.p.class("muted small row").attr("data-testid", "grocery-all-done").children("Todo está en el carrito."),
        ...pending.map((i) => Line(h, i)),
        h.a.class("add-link").attr("href", addHref).children(PlusIcon(h), "Agregar algo a esta compra")
      )
    ),
    inCart.length > 0 &&
      h.section.class("split").attr("aria-labelledby", "grocery-cart-title").attr("data-testid", "grocery-in-cart-list").children(
        h.h2.class("section-title").attr("id", "grocery-cart-title").children("En el carrito"),
        h.div.class("rows").children(...inCart.map((i) => Line(h, i)))
      ),
    h.section.class("split").children(
      h.a.class("btn btn--primary btn--block").attr("href", AppRoute.GroceryFinish.href()).attr("data-testid", "grocery-finish")
        .children("Terminar compra"),
      h.span.class("small muted center").children("La próxima compra empieza otra vez con la lista de siempre.")
    ),
    NotesBoard(h, { key: `notes-${trip.id}`, props: { scope: tripScope(trip.id), title: "Notas de esta compra" } }),
    h.div.class("rows").children(
        h.a.class("row row__link row--last").attr("href", AppRoute.GroceryHistory.href()).attr("data-testid", "grocery-history-link")
          .children(h.span.class("row__name").children("Compras anteriores"), ChevronIcon(h))
      )
  )
})

export const GroceriesPageNoDeps = GroceriesDef.make({
  init: () => ({ error: null }),
  update: {
    ClickedToggle: ($, { checked, lineId }) => $.evolve({ error: null }).run(ToggleGrocery.make({ lineId, checked })),
    SucceededToggle: ($) => $.model,
    FailedToggle: ($, { error }) => $.evolve({ error })
  },
  head: () => [Head.title("Súper")],
  view: (h, model) =>
    Page(h, "Súper").attr("aria-busy", AsyncResult.isWaiting(h.queries.trip) ? "true" : undefined).children(
      PageHeader(h, {
        title: "Súper",
        eyebrow: AsyncResult.isSuccess(h.queries.trip)
          ? `Compra en curso · empezó ${whenShort(h.queries.trip.value.startedAt)}`
          : "Compra en curso"
      }).children(PillLink(h, AppRoute.GroceryList.href()).children("Lista de siempre")),
      AsyncResult.match(h.queries.trip, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la lista.")
        },
        onSuccess: ({ value }) => Content(h, model, value)
      })
    )
})

export const GroceriesPage = GroceriesPageNoDeps.pipe(Component.provide([GetGroceryTrip.layer, ToggleGrocery.layer]))
