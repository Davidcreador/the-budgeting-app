// "#/": the latest open month (by period_start; the latest month if all are closed), or the
// empty state that leads to "Nuevo mes".
import { errorText } from "#domain/Errors"
import { ListMonths } from "#queries/BudgetQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { InstallCard } from "#components/InstallCard"
import { Alert, Loading, Page, PageHeader } from "#components/Ui"
import { AppRoute } from "../routes.ts"
import { MonthPage } from "./mes/MonthPage.ts"

export const HomePageNoDeps = Html.component({
  name: "HomePage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { months: { query: ListMonths, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Presupuesto")],
  view: (h) =>
    AsyncResult.match(h.queries.months, {
      onInitial: () => Page(h, "Presupuesto").children(Loading(h)),
      onFailure: ({ cause }) => {
        const error = cause.reasons.find((r) => r._tag === "Fail")?.error
        return Page(h, "Presupuesto").children(Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar."))
      },
      onSuccess: ({ value: months }) => {
        // The latest open month; if every month is closed, the latest one.
        const latest = months.find((m) => m.closedAt === null) ?? months[0]
        return latest === undefined
          ? Page(h, "Presupuesto").children(
            PageHeader(h, { title: "Presupuesto" }),
            h.section.class("card empty first-month").attr("data-testid", "empty-state").children(
              h.h2.class("section-title").children("Todavía no hay ningún mes"),
              h.p.class("muted").children(
                "Cree el primer mes con el salario y el tipo de cambio. Los gastos base se copian solos."
              ),
              h.a.class("btn btn--primary").attr("href", AppRoute.NewMonth.href()).children("Nuevo mes")
            ),
            InstallCard(h, {})
          )
          : MonthPage(h, { key: latest.id, props: { monthId: latest.id } })
      }
    })
})

export const HomePage = HomePageNoDeps.pipe(Component.provide([ListMonths.layer]))
