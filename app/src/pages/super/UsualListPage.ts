// "La lista de siempre" (#/super/lista): what is bought almost every time, the template a new list
// can start from. Changing it does not touch the lists already made. The count and the total
// come from grocery_lists_summary.
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { quantityText, unpricedText } from "#domain/Groceries"
import { GetUsualList } from "#queries/GroceryQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChevronIcon, Loading, Page, PageHeader, PlusIcon, TextLink } from "#components/Ui"
import { storeRowClass, StoreTag, StoreTotals } from "#components/GroceryStores"
import { AppRoute } from "../../routes.ts"

export const UsualListPageNoDeps = Html.component({
  name: "UsualListPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { list: { query: GetUsualList, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("La lista de siempre")],
  view: (h) =>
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
            StoreTotals(h, "list", value.stores),
            h.div.class("rows").attr("data-testid", "usual-list").children(
              value.items.length === 0 &&
                h.p.class("muted small row").attr("data-testid", "usual-empty").children("Todavía no hay productos en la lista."),
              ...value.items.map((item) =>
                h.a.key(item.id).class("row row__link", storeRowClass(item)).attr("data-testid", "usual-product")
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
                  )
              ),
              h.a.class("add-link").attr("href", AppRoute.NewUsualProduct.href()).children(PlusIcon(h), "Agregar producto")
            ),
            h.a.class("btn btn--outline btn--block").attr("href", AppRoute.GroceryStores.href()).attr("data-testid", "manage-stores")
              .children("Supermercados"),
            h.span.class("small muted center").children(
              "Toque un producto para cambiar la cantidad, el precio o el supermercado, o para quitarlo de la lista."
            )
          )
      })
    )
})

export const UsualListPage = UsualListPageNoDeps.pipe(Component.provide([GetUsualList.layer]))
