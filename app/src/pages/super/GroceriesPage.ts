// "Súper" (#/super): the shopping lists. Which ones are open, how far each is, what it costs and
// which part of the month covers it; "Nueva lista"; and, out of the way, the usual list, the
// last finished one and the rest. Opening this screen creates nothing.
import { Backend } from "#backend/Backend"
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { type ShoppingOverview, unpricedText } from "#domain/Groceries"
import { GetShoppingOverview } from "#queries/GroceryQueries"
import { Component, Head, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { SymbolIcon, type SymbolName } from "#components/Icon"
import { Alert, ChevronIcon, Loading, Page, PageHeader } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { failureOf, finishedDetail, ListRow, OpenListCard } from "./pieces.ts"

export const GroceriesMessage = UiSchema.TaggedEnum({ ChangedConnection: { online: Schema.Boolean } })

const GroceriesDef = Html.component({
  name: "GroceriesPage",
  model: Schema.Struct({ offline: Schema.Boolean }),
  message: GroceriesMessage,
  queries: { overview: { query: GetShoppingOverview, args: () => ({}) } }
})

const Place = GroceriesDef.fragment((h, options: {
  readonly href: string
  readonly title: string
  readonly detail: string
  readonly icon: SymbolName
  readonly testId: string
}) =>
  h.a.key(options.testId).class("more-list__item").attr("href", options.href).attr("data-testid", options.testId).children(
    SymbolIcon(h, options.icon),
    h.span.class("card__grow").children(
      h.span.class("card__title").children(options.title),
      h.span.class("small muted").children(options.detail)
    ),
    ChevronIcon(h)
  ))

const usualDetail = (o: ShoppingOverview): string =>
  o.usualCount === 0
    ? "Anote lo que compran casi siempre, para empezar una lista de un toque."
    : [
      `${o.usualCount} ${o.usualCount === 1 ? "producto" : "productos"}`,
      crc(o.usualTotal),
      unpricedText(o.usualUnpricedCount)
    ].filter((x) => x !== null).join(" · ")

const Content = GroceriesDef.fragment((h, model: { readonly offline: boolean }, o: ShoppingOverview) => {
  const newList = AppRoute.NewShoppingList.href()
  return h.div.class("stack").children(
    o.open.length === 0
      ? h.section.class("card empty").attr("data-testid", "lists-empty").children(
        h.h2.class("section-title").children(o.finishedCount === 0 ? "Haga su primera lista" : "No hay listas abiertas"),
        h.p.class("muted").children("Una lista para cada compra: la de la quincena, la de un cumpleaños, las que necesite."),
        !model.offline && h.a.class("btn btn--primary").attr("href", newList).attr("data-testid", "new-list").children("Nueva lista")
      )
      : h.section.class("open-lists").attr("aria-labelledby", "open-title").attr("data-testid", "open-lists").children(
        h.h2.class("section-title").attr("id", "open-title").children(o.open.length === 1 ? "Lista abierta" : `Listas abiertas (${o.open.length})`),
        ...o.open.map((list) => OpenListCard(h, list))
      ),
    o.lastFinished !== null &&
      h.section.class("split").attr("aria-labelledby", "last-title").children(
        h.h2.class("section-title").attr("id", "last-title").children("Última compra"),
        h.div.class("rows").children(ListRow(h, o.lastFinished, { testId: "last-finished", detail: finishedDetail(o.lastFinished) }))
      ),
    h.nav.class("more-list").attr("aria-label", "Más de Súper").children(
      Place(h, {
        href: AppRoute.UsualList.href(), title: "La lista de siempre", detail: usualDetail(o), icon: "receipt", testId: "usual-link"
      }),
      o.finishedCount > 0 && Place(h, {
        href: AppRoute.FinishedLists.href(),
        title: `Terminadas (${o.finishedCount})`,
        detail: "Lo que llevaron y lo que pagaron. Se pueden copiar.",
        icon: "history", testId: "finished-link"
      }),
      o.deletedCount > 0 && Place(h, {
        href: AppRoute.DeletedLists.href(),
        title: `Eliminadas (${o.deletedCount})`,
        detail: "Se pueden restaurar.",
        icon: "trash", testId: "deleted-lists-link"
      })
    ),
    o.open.length > 0 && !model.offline &&
      h.div.class("expense-dock").children(
        h.a.class("btn btn--primary btn--block").attr("href", newList).attr("data-testid", "new-list")
          .children(SymbolIcon(h, "plus"), "Nueva lista")
      )
  )
})

export const GroceriesPageNoDeps = GroceriesDef.make({
  init: () => ({ offline: false }),
  update: { ChangedConnection: ($, { online }) => $.evolve({ offline: !online }) },
  subscriptions: () => [
    Subscription.make(
      "connection",
      Stream.unwrap(Backend.useSync((backend) => backend.connection)).pipe(
        Stream.map((c) => GroceriesMessage.ChangedConnection({ online: c.online }))
      )
    )
  ],
  head: () => [Head.title("Súper")],
  view: (h, model) =>
    Page(h, "Súper").attr("aria-busy", AsyncResult.isWaiting(h.queries.overview) ? "true" : undefined).children(
      PageHeader(h, { title: "Súper" }),
      AsyncResult.match(h.queries.overview, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar las listas.")
        },
        onSuccess: ({ value }) => Content(h, model, value)
      })
    )
})

export const GroceriesPage = GroceriesPageNoDeps.pipe(Component.provide([GetShoppingOverview.layer]))
