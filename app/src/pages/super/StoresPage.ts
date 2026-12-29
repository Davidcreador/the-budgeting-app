// "Supermercados" (#/super/supermercados): where products can be bought. Each one has a name and
// one of the app's colours; a supermarket is never deleted, only hidden (it is then not offered
// on a product, and the products and lists that have it keep it).
import { errorText } from "#domain/Errors"
import { storeColorLabel } from "#domain/Groceries"
import { ListGroceryStores } from "#queries/GroceryQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChevronIcon, Loading, Page, PageHeader, PlusIcon, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { failureOf } from "./pieces.ts"

export const StoresPageNoDeps = Html.component({
  name: "StoresPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { stores: { query: ListGroceryStores, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Supermercados")],
  view: (h) =>
    Page(h, "Supermercados").children(
      PageHeader(h, { title: "Supermercados", eyebrow: "Súper" }).children(
        TextLink(h, AppRoute.UsualList.href()).children("Lista de siempre")
      ),
      h.p.class("muted").children("Dónde compran. Cada producto se puede marcar con uno, y su línea toma ese color."),
      AsyncResult.match(h.queries.stores, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar los supermercados.")
        },
        onSuccess: ({ value }) => {
          const row = (store: (typeof value)[number]) =>
            h.a.key(store.id).class("row row__link store-totals__row", `store--${store.color}`).attr("data-testid", "store")
              .attr("href", AppRoute.GroceryStore.href({ params: { storeId: store.id } })).children(
                h.span.class("store-totals__swatch").attr("aria-hidden", "true"),
                h.span.class("grocery-name").children(
                  h.span.class("row__name").children(store.name),
                  h.span.class("small muted").children(store.active ? storeColorLabel(store.color) : `${storeColorLabel(store.color)} · oculto`)
                ),
                h.span.class("visually-hidden").children(". Editar"),
                ChevronIcon(h)
              )
          const hidden = value.filter((s) => !s.active)
          return h.div.class("stack").children(
            h.div.class("rows").attr("data-testid", "stores").children(
              ...value.filter((s) => s.active).map(row),
              h.a.class("add-link").attr("href", AppRoute.NewGroceryStore.href()).attr("data-testid", "new-store")
                .children(PlusIcon(h), "Agregar supermercado")
            ),
            hidden.length > 0 && h.section.class("split").attr("data-testid", "hidden-stores").children(
              h.h2.class("section-title").children("Ocultos"),
              h.div.class("rows").children(...hidden.map(row))
            )
          )
        }
      })
    )
})

export const StoresPage = StoresPageNoDeps.pipe(Component.provide([ListGroceryStores.layer]))
