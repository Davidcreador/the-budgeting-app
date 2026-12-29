// "Terminadas" (#/super/terminadas) and "Eliminadas" (#/super/eliminadas): the lists that are out
// of the way, the latest first. Each one opens read only; there a finished one can be copied and
// a deleted one restored.
import { errorText } from "#domain/Errors"
import { whenShort } from "#domain/Format"
import { ListShoppingLists } from "#queries/GroceryQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"
import { failureOf, finishedDetail, ListRow } from "./pieces.ts"

const title = (state: "finished" | "deleted") => (state === "finished" ? "Terminadas" : "Eliminadas")

export const ListsPageNoDeps = Html.component({
  name: "ListsPage",
  props: Schema.Struct({ state: Schema.Literals(["finished", "deleted"]) }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { lists: { query: ListShoppingLists, args: ({ props }) => ({ state: props.state }) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props }) => [Head.title(title(props.state))],
  view: (h) => {
    const finished = h.props.state === "finished"
    return Page(h, title(h.props.state)).children(
      PageHeader(h, { title: title(h.props.state), eyebrow: "Súper" }).children(TextLink(h, AppRoute.Groceries.href()).children("Listas")),
      AsyncResult.match(h.queries.lists, {
        onInitial: () => Loading(h),
        onFailure: (result) => {
          const error = failureOf(result)
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar las listas.")
        },
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.section.class("card").attr("data-testid", "lists-none").children(
              h.span.class("card__title").children(finished ? "Todavía no hay compras terminadas" : "No hay listas eliminadas"),
              h.span.class("small muted").children(
                finished ? "Al terminar una lista queda aquí, con lo que llevaron y lo que pagaron." : "Si elimina una lista, queda aquí y se puede restaurar."
              )
            )
            : h.div.class("rows").attr("data-testid", "lists").children(
              ...value.map((list) =>
                ListRow(h, list, {
                  testId: "list-row",
                  detail: finished ? finishedDetail(list) : `Eliminada ${whenShort(list.deletedAt ?? "")}${list.deletedByName !== null ? ` · ${list.deletedByName}` : ""}`
                })
              )
            )
      })
    )
  }
})

export const ListsPage = ListsPageNoDeps.pipe(Component.provide([ListShoppingLists.layer]))
