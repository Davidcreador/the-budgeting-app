// "Contra el mes anterior" (#/mes/:monthId/comparar): what was added, removed or changed in
// amount versus the previous month (month_comparison), with the old and new amounts and the
// difference per row, and both months' totals from month_summary. The first month says there
// is no previous month.
import type { BackendError, MonthListItem, MonthSummary } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc } from "#domain/Format"
import { GetMonthComparison, GetMonthView, ListMonths } from "#queries/BudgetQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ComparisonGroups, comparisonSummary } from "#components/Comparison"
import { neighbours } from "#components/MonthNav"
import { Alert, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { AppRoute } from "../../../routes.ts"

const previousOf = (months: AsyncResult.AsyncResult<ReadonlyArray<MonthListItem>, BackendError>, monthId: string) =>
  AsyncResult.isSuccess(months) ? neighbours(months.value, monthId).previous ?? null : undefined

const CompareDef = Html.component({
  name: "ComparePage",
  props: Schema.Struct({ monthId: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) },
    months: { query: ListMonths, args: () => ({}) },
    comparison: { query: GetMonthComparison, args: ({ props }) => ({ monthId: props.monthId }) },
    previous: {
      query: GetMonthView,
      args: ({ props, queries }) => {
        const prev = previousOf(queries.months, props.monthId)
        return prev === undefined || prev === null ? undefined : { monthId: prev.id }
      }
    }
  }
})

const failure = (result: AsyncResult.AsyncResult<unknown, BackendError>) =>
  AsyncResult.isFailure(result) ? result.cause.reasons.find((r) => r._tag === "Fail")?.error : undefined

const Totals = CompareDef.fragment((h, prev: MonthSummary, cur: MonthSummary) => {
  const line = (label: string, testId: string, a: number, b: number) =>
    h.div.class("totals__row").attr("data-testid", testId).children(
      h.span.class("totals__label").children(label),
      h.span.attr("data-testid", "total-previous").children(crc(a)),
      h.span.class("change__new").attr("data-testid", "total-current").children(crc(b))
    )
  return h.section.class("card").attr("aria-label", "Totales de los dos meses").attr("data-testid", "compare-totals").children(
    h.div.class("totals__row totals__head").children(
      h.span.children(""),
      h.span.children(prev.label),
      h.span.children(cur.label)
    ),
    line("Salario", "totals-salary", prev.salaryCrc, cur.salaryCrc),
    line("Total pagos", "totals-expenses", prev.totalExpensesSalary, cur.totalExpensesSalary),
    line("Quedarían", "totals-remaining", prev.remaining, cur.remaining)
  )
})

export const ComparePageNoDeps = CompareDef.make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Contra el mes anterior")],
  view: (h) => {
    const back = AppRoute.Month.href({ params: { monthId: h.props.monthId } })
    const error = failure(h.queries.view) ?? failure(h.queries.months) ?? failure(h.queries.comparison) ?? failure(h.queries.previous)
    const prev = previousOf(h.queries.months, h.props.monthId)
    const { view, comparison, previous } = h.queries
    return Page(h, "Contra el mes anterior").children(
      PageHeader(h, {
        title: "Contra el mes anterior",
        eyebrow: AsyncResult.isSuccess(view)
          ? prev !== undefined && prev !== null ? `${view.value.summary.label} vs ${prev.label}` : view.value.summary.label
          : undefined
      }).children(TextLink(h, back).children("Volver")),
      error !== undefined
        ? Alert(h, errorText(error))
        : prev === null
        ? h.p.class("card muted").attr("data-testid", "compare-first").children(
          "Es el primer mes: no hay un mes anterior para comparar."
        )
        : !AsyncResult.isSuccess(view) || !AsyncResult.isSuccess(comparison) || !AsyncResult.isSuccess(previous) || prev === undefined
        ? Loading(h, "Comparando…")
        : h.div.class("stack").children(
          h.p.class("muted").attr("data-testid", "compare-summary").children(
            comparison.value.length === 0
              ? `Sin diferencias con ${prev.label}: mismos gastos y montos.`
              : `${comparisonSummary(comparison.value)}.`
          ),
          ComparisonGroups(h, comparison.value),
          Totals(h, previous.value.summary, view.value.summary),
          h.p.class("small muted").children(
            "Se comparan los gastos por gasto base, o por nombre y pago si no tienen gasto base. Los gastos eliminados no cuentan."
          )
        )
    )
  }
})

export const ComparePage = ComparePageNoDeps.pipe(
  Component.provide([GetMonthView.layer, ListMonths.layer, GetMonthComparison.layer])
)
