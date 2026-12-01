// "Mes": one month's budget (route #/mes/:monthId, and #/ for the latest month).
// Everything shown comes from the GetMonthView query (database views); nothing is summed here.
//
// Interactive parts that belong to later screens (paid toggle, notes editing, close month)
// are links to their routes, which show a placeholder until those screens are built.
import type { Expense, MonthSummary, MonthView, PayPeriod } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, dayMonth, rate, usd, whenShort } from "#domain/Format"
import { GetMonthView } from "#queries/BudgetQueries"
import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { InstallCard } from "#components/InstallCard"
import {
  Alert,
  Card,
  CheckIcon,
  ChevronIcon,
  HistoryIcon,
  Loading,
  Page,
  PageHeader,
  PillLink,
  PlusIcon
} from "#components/Ui"
import { AppRoute } from "../../routes.ts"

const monthParams = (monthId: string) => ({ params: { monthId } })

// ---- sections (view functions; `h` is the page's) ----

const RateLine = <M>(h: Html.H<M>, s: MonthSummary) => {
  const plan = `${usd(s.salaryUsd)} × ₡${rate(s.exchangeRate)} (BAC, plan)`
  const subs = s.subsUsd !== null ? ` · subs ${usd(s.subsUsd)}` : ""
  return h.p.class("hero__rate").attr("data-testid", "rate-line").children(
    s.actualRate === null
      ? h.span.children(`${plan}${subs}`)
      : h.span.children(h.s.children(plan), subs),
    h.br,
    s.actualRate === null || s.salaryCrcActual === null
      ? "Tipo de cambio real: pendiente hasta el día de pago"
      : `Tipo de cambio real: ₡${rate(s.actualRate)} → salario ${crc(s.salaryCrcActual)}`
  )
}

const Hero = <M>(h: Html.H<M>, s: MonthSummary) =>
  h.section.class("hero").attr("aria-label", "Quedarían").attr("data-testid", "hero").children(
    h.div.class("card__grow").children(
      h.span.class("hero__label").children(s.remainingRateSource === "actual" ? "Quedarían" : "Quedarían (aprox.)"),
      h.span.class("hero__amount").attr("data-testid", "remaining").children(crc(s.remaining))
    ),
    h.div.class("hero__tiles").children(
      h.div.class("hero__tile").children(
        h.span.class("hero__tile-label").children("Salario"),
        h.span.class("hero__tile-value").attr("data-testid", "salary").children(crc(s.salaryCrc))
      ),
      h.div.class("hero__tile").children(
        h.span.class("hero__tile-label").children("Total pagos"),
        h.span.class("hero__tile-value").attr("data-testid", "total-expenses").children(crc(s.totalExpensesSalary))
      )
    ),
    RateLine(h, s)
  )

const HistoryCard = <M>(h: Html.H<M>, view: MonthView) => {
  const { count, lastChangedAt, lastChangedByName } = view.history
  const detail = count === 0
    ? "Sin cambios todavía"
    : `${count} ${count === 1 ? "cambio" : "cambios"}` +
      (lastChangedAt !== null ? ` · último ${whenShort(lastChangedAt)}` : "") +
      (lastChangedByName !== null ? ` por ${lastChangedByName}` : "")
  return h.a.class("link-card").attr("href", AppRoute.MonthHistory.href(monthParams(view.summary.monthId)))
    .attr("data-testid", "history-card").children(
      HistoryIcon(h),
      h.span.class("card__grow").children(
        h.span.class("card__title").children("Historial del mes"),
        h.span.class("small muted").children(detail)
      ),
      ChevronIcon(h)
    )
}

const ExpenseRow = <M>(h: Html.H<M>, monthId: string, e: Expense) => {
  const paid = e.paidAt !== null
  const shown = e.actualAmountCrc ?? e.amountCrc
  return h.div.key(e.id).class("row", paid && "row--paid").attr("data-testid", "expense-row").children(
    // Paid indicator. The toggle (a real <button>) comes with the "marcar pagado" feature.
    h.span.class("row__check").attr("role", "img").attr("aria-label", paid ? "Pagado" : "Pendiente").children(
      h.span.class("row__circle").children(paid && CheckIcon(h))
    ),
    h.a.class("row__link")
      .attr("href", AppRoute.EditExpense.href({ params: { monthId, expenseId: e.id } }))
      .attr("aria-label", `${e.name}, ${crc(shown)}${paid ? ", pagado" : ""}. Editar`).children(
        h.span.class("row__name").children(
          e.name,
          e.fundedBy === "extra" && h.span.class("row__tags").children(h.span.class("badge badge--blue").children("Extra"))
        ),
        h.span.class("row__amounts").children(
          e.previousAmountCrc !== null && e.previousAmountCrc !== e.amountCrc &&
            h.span.class("row__old").children(crc(e.previousAmountCrc)),
          h.span.class("row__amount").children(crc(shown))
        )
      )
  )
}

const Split = <M>(h: Html.H<M>, monthId: string, period: PayPeriod, expenses: ReadonlyArray<Expense>) => {
  const titleId = `split-${period.slot}`
  return h.section.key(period.id).class("split").attr("aria-labelledby", titleId)
    .attr("data-testid", `split-${period.slot}`).children(
      h.div.class("split__head").children(
        h.h2.class("section-title").attr("id", titleId).children(dayMonth(period.payDate)),
        h.span.class("split__total").attr("data-testid", "split-total").children(crc(period.totalPlanned))
      ),
      h.span.class("small muted").children(
        "Falta por pagar: ",
        h.span.attr("data-testid", "split-left").children(crc(period.leftToPay)),
        ` · ${period.paidCount} de ${period.expenseCount} pagados`
      ),
      h.div.class("rows").children(
        ...expenses.filter((e) => e.payPeriodId === period.id).map((e) => ExpenseRow(h, monthId, e)),
        h.a.class("add-link")
          .attr("href", AppRoute.AddExpense.href({ params: { monthId }, search: { slot: period.slot === 30 ? "30" : "15" } }))
          .children(PlusIcon(h), "Agregar gasto")
      )
    )
}

const ExtraCard = <M>(h: Html.H<M>, view: MonthView) => {
  const x = view.extra
  return Card(h).attr("aria-labelledby", "extra-title").attr("data-testid", "extra-card").children(
    h.div.class("split__head").children(
      h.h2.class("section-title").attr("id", "extra-title").children("Extra del mes"),
      h.span.class("badge badge--blue").children("Aparte del salario")
    ),
    h.div.class("card__grow").children(
      h.span.class("small muted").children("Disponible"),
      h.span.class("big-number").attr("data-testid", "extra-available").children(crc(x.available)),
      h.span.class("small muted").children(
        `Del mes anterior ${crc(x.carriedIn)} · Recibido ${crc(x.received)} · Usado ${crc(x.used)}`
      )
    ),
    h.p.class("small muted").children(
      "No cuenta para \"Quedarían\". Lo que no use pasa al Extra del próximo mes. Para usarlo, marque un gasto como pagado con Extra."
    ),
    h.a.class("btn btn--accent-outline").attr("href", AppRoute.AddExtra.href(monthParams(view.summary.monthId)))
      .children("Agregar extra")
  )
}

const NotesSection = <M>(h: Html.H<M>, s: MonthSummary) =>
  h.section.class("split").attr("aria-labelledby", "notes-title").children(
    h.h2.class("section-title").attr("id", "notes-title").children("Notas del mes"),
    h.p.class("card").attr("data-testid", "month-note").children(
      s.note !== null && s.note.trim() !== "" ? s.note : h.span.class("muted").children("Sin notas para este mes.")
    )
  )

const CloseSection = <M>(h: Html.H<M>, s: MonthSummary) =>
  h.section.class("split").children(
    s.closedAt === null
      ? h.a.class("btn btn--outline btn--block").attr("href", AppRoute.CloseMonth.href(monthParams(s.monthId)))
        .children("Cerrar mes")
      : h.p.class("notice").attr("data-testid", "closed-notice").children(
        `Mes cerrado${s.closedByName !== null ? ` por ${s.closedByName}` : ""} ${whenShort(s.closedAt)}.`
      ),
    h.span.class("small muted center").children(
      s.closedAt === null
        ? "Al cerrarlo ya no se puede cambiar por error. Se puede reabrir, y queda en el historial."
        : h.a.attr("href", AppRoute.CloseMonth.href(monthParams(s.monthId))).children("Reabrir mes")
    )
  )

const MonthContent = <M>(h: Html.H<M>, view: MonthView) => {
  const s = view.summary
  return [
    PageHeader(h, { title: s.label, eyebrow: "Presupuesto", titleId: "month-title" }).children(
      PillLink(h, AppRoute.NewMonth.href()).children("Nuevo mes")
    ),
    Hero(h, s),
    HistoryCard(h, view),
    ...view.payPeriods.map((p) => Split(h, s.monthId, p, view.expenses)),
    ExtraCard(h, view),
    NotesSection(h, s),
    CloseSection(h, s)
  ]
}

export const MonthPageNoDeps = Html.component({
  name: "MonthPage",
  props: Schema.Struct({ monthId: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) }
  }
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ queries }) => [
    Head.title(AsyncResult.isSuccess(queries.view) ? queries.view.value.summary.label : "Mes")
  ],
  view: (h) =>
    Page(h, "Mes").attr("aria-busy", AsyncResult.isWaiting(h.queries.view) ? "true" : undefined).children(
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => MonthContent(h, value)
      }),
      InstallCard(h, {})
    )
})

export const MonthPage = MonthPageNoDeps.pipe(Component.provide([GetMonthView.layer]))
