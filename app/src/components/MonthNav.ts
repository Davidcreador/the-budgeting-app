// Month navigation ("‹ Noviembre 2026 · Todos los meses · Enero 2027 ›") and the
// "Mes cerrado por David · 30 de noviembre de 2026" line. Plain view functions.
import type { MonthListItem, MonthSummary } from "#domain/Budget"
import { costaRicaDate, MONTH_NAMES } from "#domain/Format"
import type { Html } from "@effect/ui/html"
import { AppRoute } from "../routes.ts"

/** "30 de noviembre de 2026" in Costa Rica time. */
export const longDate = (iso: string): string => {
  const [y, m, d] = costaRicaDate(new Date(iso)).split("-").map(Number) as [number, number, number]
  return `${d} de ${MONTH_NAMES[m - 1] ?? ""} de ${y}`
}

/** "Mes cerrado por David · 30 de noviembre de 2026". */
export const closedLine = (s: MonthSummary): string =>
  s.closedAt === null
    ? ""
    : `Mes cerrado${s.closedByName !== null ? ` por ${s.closedByName}` : ""} · ${longDate(s.closedAt)}`

/** The months just before and after `monthId` (by period start), from a newest-first list. */
export const neighbours = (months: ReadonlyArray<MonthListItem>, monthId: string) => {
  const current = months.find((m) => m.id === monthId)
  if (current === undefined) return { previous: undefined, next: undefined }
  const previous = months.find((m) => m.periodStart < current.periodStart)
  const next = [...months].reverse().find((m) => m.periodStart > current.periodStart)
  return { previous, next }
}

export const MonthNav = <M>(h: Html.H<M>, months: ReadonlyArray<MonthListItem>, monthId: string) => {
  const { previous, next } = neighbours(months, monthId)
  const href = (id: string) => AppRoute.Month.href({ params: { monthId: id } })
  return h.nav.class("month-nav").attr("aria-label", "Meses").attr("data-testid", "month-nav").children(
    previous !== undefined
      ? h.a.class("month-nav__link").attr("href", href(previous.id)).attr("rel", "prev")
        .attr("data-testid", "month-prev").children(`‹ ${previous.label}`)
      : h.span.class("month-nav__link is-empty").attr("aria-hidden", "true"),
    h.a.class("month-nav__link month-nav__all").attr("href", AppRoute.Months.href()).attr("data-testid", "month-all")
      .children("Todos los meses"),
    next !== undefined
      ? h.a.class("month-nav__link month-nav__next").attr("href", href(next.id)).attr("rel", "next")
        .attr("data-testid", "month-next").children(`${next.label} ›`)
      : h.span.class("month-nav__link is-empty").attr("aria-hidden", "true")
  )
}
