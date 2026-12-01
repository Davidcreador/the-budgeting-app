// "Meses" (#/meses): every month, newest first, with its state (abierto / cerrado) and its
// "Quedarían" (month_summary.remaining). Tapping one opens it.
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { ListMonths } from "#queries/BudgetQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Alert, ChevronIcon, Loading, Page, PageHeader, PillLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

export const MonthsPageNoDeps = Html.component({
  name: "MonthsPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { months: { query: ListMonths, args: () => ({}) } }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Meses")],
  view: (h) =>
    Page(h, "Meses").children(
      PageHeader(h, { title: "Meses", eyebrow: "Presupuesto" }).children(
        PillLink(h, AppRoute.NewMonth.href()).children("Nuevo mes")
      ),
      AsyncResult.match(h.queries.months, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudieron cargar los meses.")
        },
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p.class("card muted").children("Todavía no hay ningún mes.")
            : h.ul.class("rows month-list").attr("role", "list").attr("data-testid", "month-list").children(
              ...value.map((m) =>
                h.li.key(m.id).class("row").children(
                  h.a.class("row__link").attr("href", AppRoute.Month.href({ params: { monthId: m.id } }))
                    .attr("data-testid", "month-item").attr("data-month-id", m.id).children(
                      h.span.class("card__grow").children(
                        h.span.class("row__name").children(m.label),
                        h.span.class(m.closedAt === null ? "badge badge--green badge--start" : "badge badge--ink badge--start")
                          .attr("data-testid", "month-state").children(m.closedAt === null ? "Abierto" : "Cerrado")
                      ),
                      h.span.class("month-list__remaining").children(
                        h.span.class("check__sub").children("Quedarían"),
                        h.span.class("row__amount").attr("data-testid", "month-remaining").children(crc(m.remaining))
                      ),
                      ChevronIcon(h)
                    )
                )
              )
            )
      }),
      h.p.class("small muted center").children(
        h.a.class("text-link").attr("href", AppRoute.BaseExpenses.href({ search: {} })).children("Gastos base")
      )
    )
})

export const MonthsPage = MonthsPageNoDeps.pipe(Component.provide([ListMonths.layer]))
