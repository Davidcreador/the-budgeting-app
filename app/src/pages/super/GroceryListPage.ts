// "Lista de siempre" (#/super/lista): what is bought almost every time. Every new trip starts
// with this list; changing it does not touch the trip in progress. The count and the
// estimated total come from grocery_list_summary.
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { quantityText } from "#domain/Groceries"
import { GetGroceryList } from "#queries/GroceryQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChevronIcon, Loading, Page, PageHeader, PlusIcon, TextLink } from "#components/Ui"
import { storeRowClass, StoreTag, StoreTotals } from "#components/GroceryStores"
import { AppRoute } from "../../routes.ts"

export const GroceryListPageNoDeps = Html.component({
  name: "GroceryListPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { list: { query: GetGroceryList, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Lista de siempre")],
  view: (h) =>
    Page(h, "Lista de siempre").children(
      PageHeader(h, { title: "Lista de siempre", eyebrow: "Súper" }).children(
        TextLink(h, AppRoute.Groceries.href()).children("Volver")
      ),
      h.p.class("muted").children(
        "Lo que compran casi siempre. Cada compra nueva empieza con esta lista. Cambiarla no toca la compra en curso."
      ),
      AsyncResult.match(h.queries.list, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar la lista.")
        },
        onSuccess: ({ value }) =>
          h.div.class("stack").children(
            h.section.class("card").attr("data-testid", "grocery-list-summary").children(
              h.span.class("small muted").attr("data-testid", "grocery-list-count").children(
                `${value.itemCount} ${value.itemCount === 1 ? "producto" : "productos"} · estimado`
              ),
              h.span.class("big-number").attr("data-testid", "grocery-list-total").children(crc(value.totalEstimated))
            ),
            StoreTotals(h, "list", value.stores),
            h.div.class("rows").attr("data-testid", "grocery-list").children(
              value.items.length === 0 &&
                h.p.class("muted small row").attr("data-testid", "grocery-list-empty").children("Todavía no hay productos en la lista."),
              ...value.items.map((item) =>
                h.a.key(item.id).class("row row__link", storeRowClass(item)).attr("data-testid", "grocery-list-item")
                  .attr("href", AppRoute.GroceryListItem.href({ params: { itemId: item.id } }))
                  .children(
                    h.span.class("grocery-name").children(
                      h.span.class("row__name").children(item.name, h.span.class("row__tags").children(StoreTag(h, item))),
                      item.quantity !== null && h.span.class("small muted").attr("data-testid", "grocery-detail").children(quantityText(item)),
                      item.note !== null && h.span.class("grocery-note").attr("data-testid", "grocery-note").children(item.note)
                    ),
                    item.priceCrc !== null && h.span.class("row__amount").children(crc(item.priceCrc)),
                    h.span.class("visually-hidden").children(". Editar"),
                    ChevronIcon(h)
                  )
              ),
              h.a.class("add-link").attr("href", AppRoute.GroceryListNew.href()).children(PlusIcon(h), "Agregar producto")
            ),
            h.span.class("small muted center").children(
              "Toque un producto para cambiar la cantidad, el precio o el supermercado, o para quitarlo de la lista."
            )
          )
      })
    )
})

export const GroceryListPage = GroceryListPageNoDeps.pipe(Component.provide([GetGroceryList.layer]))
