// "Compras anteriores": the finished shopping trips.
//   #/super/compras            the list, the latest first (grocery_trip_history)
//   #/super/compras/:tripId    one trip: what was bought, what stayed out, what was paid, its notes
// Read only: a finished trip is history. Counts and sums come from the database.
import { errorText } from "#domain/Errors"
import { crc, whenShort } from "#domain/Format"
import { type GroceryPastTrip, type GroceryTripItem, quantityText } from "#domain/Groceries"
import { tripScope } from "#domain/Notes"
import { GetGroceryPastTrip, ListGroceryHistory } from "#queries/GroceryQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { NotesBoard } from "#components/NotesBoard"
import { Alert, CheckIcon, ChevronIcon, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { storeRowClass, StoreTag, StoreTotals } from "#components/GroceryStores"
import { AppRoute } from "../../routes.ts"

/** "12 de 14 productos". */
const countText = (trip: GroceryPastTrip): string =>
  `${trip.checkedCount} de ${trip.itemCount} ${trip.itemCount === 1 ? "producto" : "productos"}`

/** What the trip cost: the amount paid when it was noted, else the estimate of what went in the cart. */
const amountText = (trip: GroceryPastTrip): string => crc(trip.paidCrc ?? trip.inCart)
const amountLabel = (trip: GroceryPastTrip): string => (trip.paidCrc !== null ? "pagado" : "estimado")

export const GroceryHistoryPageNoDeps = Html.component({
  name: "GroceryHistoryPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { trips: { query: ListGroceryHistory, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Compras anteriores")],
  view: (h) =>
    Page(h, "Compras anteriores").children(
      PageHeader(h, { title: "Compras anteriores", eyebrow: "Súper" }).children(
        TextLink(h, AppRoute.Groceries.href()).children("Volver")
      ),
      AsyncResult.match(h.queries.trips, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar las compras.")
        },
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.section.class("card empty").attr("data-testid", "grocery-history-empty").children(
              h.h2.class("section-title").children("Todavía no hay compras terminadas"),
              h.p.class("muted").children("Cuando terminen una compra, queda guardada aquí con lo que llevaron y lo que pagaron.")
            )
            : h.div.class("rows").attr("data-testid", "grocery-history").children(
              ...value.map((trip) =>
                h.a.key(trip.id).class("row row__link").attr("data-testid", "grocery-history-trip")
                  .attr("href", AppRoute.GroceryPastTrip.href({ params: { tripId: trip.id } }))
                  .children(
                    h.span.class("grocery-name").children(
                      h.span.class("row__name").children(whenShort(trip.finishedAt)),
                      h.span.class("small muted").children(
                        [countText(trip), trip.finishedByName ?? undefined].filter((x) => x !== undefined).join(" · ")
                      )
                    ),
                    h.span.class("row__amount past-amount").children(
                      amountText(trip),
                      h.span.class("small muted").children(amountLabel(trip))
                    ),
                    h.span.class("visually-hidden").children(". Ver compra"),
                    ChevronIcon(h)
                  )
              )
            )
      })
    )
})

export const GroceryHistoryPage = GroceryHistoryPageNoDeps.pipe(Component.provide([ListGroceryHistory.layer]))

const PastTripDef = Html.component({
  name: "GroceryPastTripPage",
  props: Schema.Struct({ tripId: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { detail: { query: GetGroceryPastTrip, args: ({ props }) => ({ tripId: props.tripId }) } }
})

const PastLine = PastTripDef.fragment((h, item: GroceryTripItem) => {
  const bought = item.checkedAt !== null
  const detail = [quantityText(item) ?? undefined, bought && item.checkedByName !== null ? item.checkedByName : undefined]
    .filter((x) => x !== undefined).join(" · ")
  return h.div.key(item.id).class("row", bought && "row--paid", storeRowClass(item)).attr("data-testid", "past-line").children(
    bought && h.span.class("row__check row__check--static").attr("aria-hidden", "true").children(
      h.span.class("row__circle").children(CheckIcon(h))
    ),
    h.span.class("grocery-name").children(
      h.span.class("row__name").children(item.name, h.span.class("row__tags").children(StoreTag(h, item))),
      item.note !== null && h.span.class("grocery-note").children(item.note),
      detail !== "" && h.span.class("small muted").children(detail)
    ),
    item.priceCrc !== null && h.span.class("row__amount").children(crc(item.priceCrc))
  )
})

export const GroceryPastTripPageNoDeps = PastTripDef.make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Compra")],
  view: (h) =>
    Page(h, "Compra").children(
      PageHeader(h, {
        title: AsyncResult.isSuccess(h.queries.detail) ? `Compra · ${whenShort(h.queries.detail.value.trip.finishedAt)}` : "Compra",
        eyebrow: "Compras anteriores"
      }).children(TextLink(h, AppRoute.GroceryHistory.href()).children("Volver")),
      AsyncResult.match(h.queries.detail, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return error?.reason === "not_found"
            ? h.section.class("card").attr("data-testid", "past-trip-missing").children(
              h.span.class("card__title").children("Esta compra no está entre las terminadas."),
              h.a.class("btn btn--outline").attr("href", AppRoute.GroceryHistory.href()).children("Ver compras anteriores")
            )
            : Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la compra.")
        },
        onSuccess: ({ value: { items, stores, trip } }) => {
          const bought = items.filter((i) => i.checkedAt !== null)
          const missing = items.filter((i) => i.checkedAt === null)
          return h.div.class("stack").children(
            h.section.class("card past-trip-summary").attr("aria-label", "Resumen de la compra").attr("data-testid", "past-trip-summary").children(
              h.div.class("split__head").children(
                h.span.class("big-number").attr("data-testid", "past-trip-count").children(`${trip.checkedCount} de ${trip.itemCount}`),
                h.span.class("small muted").children("en el carrito")
              ),
              h.dl.class("split-totals split-totals--plain").children(
                h.div.class("split-totals__cell").children(
                  h.dt.children("Pagado"),
                  h.dd.attr("data-testid", "past-trip-paid").children(trip.paidCrc !== null ? crc(trip.paidCrc) : "Sin anotar")
                ),
                h.div.class("split-totals__cell").children(
                  h.dt.children("Estimado"),
                  h.dd.attr("data-testid", "past-trip-estimated").children(crc(trip.inCart))
                ),
                h.div.class("split-totals__cell").children(
                  h.dt.children("No se compró"),
                  h.dd.attr("data-testid", "past-trip-left").children(crc(trip.totalEstimated - trip.inCart))
                )
              ),
              h.p.class("small muted").attr("data-testid", "past-trip-meta").children(
                [
                  `Empezó ${whenShort(trip.startedAt)}`,
                  `terminó ${whenShort(trip.finishedAt)}${trip.finishedByName !== null ? ` (${trip.finishedByName})` : ""}`,
                  trip.expenseName !== null
                    ? `anotada en ${trip.expenseName}${trip.monthLabel !== null ? ` de ${trip.monthLabel}` : ""}`
                    : undefined
                ].filter((x) => x !== undefined).join(" · ")
              )
            ),
            StoreTotals(h, "past", stores),
            h.section.class("split").attr("data-testid", "past-trip-bought").children(
              h.h2.class("section-title").children(`Se compró (${bought.length})`),
              h.div.class("rows").children(
                bought.length === 0 && h.p.class("muted small row").children("No se marcó nada en esta compra."),
                ...bought.map((i) => PastLine(h, i))
              )
            ),
            missing.length > 0 &&
              h.section.class("split").attr("data-testid", "past-trip-missing-list").children(
                h.h2.class("section-title").children(`No se compró (${missing.length})`),
                h.div.class("rows").children(...missing.map((i) => PastLine(h, i)))
              ),
            NotesBoard(h, { key: `notes-${trip.id}`, props: { scope: tripScope(trip.id), title: "Notas de esta compra" } })
          )
        }
      })
    )
})

export const GroceryPastTripPage = GroceryPastTripPageNoDeps.pipe(Component.provide([GetGroceryPastTrip.layer]))
