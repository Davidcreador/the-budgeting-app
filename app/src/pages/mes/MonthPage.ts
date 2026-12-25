import { Bird, expenseIcon, SymbolIcon, type SymbolName } from "#components/Icon"
// "Mes": one month's budget (route #/mes/:monthId, and #/ for the latest month).
// Everything shown comes from queries over the database views; nothing is summed here.
//
// Interactive here: the paid checkbox of each row (a toggle button, separate from the row's
// link to "Editar gasto"), the month's notes board (components/NotesBoard: paper notes, each
// opens in the note editor), and links to Agregar gasto / Agregar extra / each extra entry /
// Tipo de cambio real / Editar mes.
// On a closed month all of them are disabled or hidden, with a short notice.
// The close/reopen action and the Historial screen are separate screens (other routes).
import { Backend } from "#backend/Backend"
import { BackendError, type Expense, type ExtraIncome, type MonthSummary, type MonthView, type PayPeriod } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, dayMonth, rate, usd, whenShort } from "#domain/Format"
import type { ShoppingList } from "#domain/Groceries"
import { ListMonthShoppingLists } from "#queries/GroceryQueries"
import { GetMonthComparison, GetMonthView, ListExtraIncome, ListMonths } from "#queries/BudgetQueries"
import { Command, Component, Head, Mount, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { AnimateHero, HeroStatus, moodArgs, PlayCloseEffect } from "#components/HeroShader"
import { heroMood } from "#components/heroMood"
import { AsyncResult } from "effect/reactivity"
import { comparisonSummary } from "#components/Comparison"
import { InstallCard } from "#components/InstallCard"
import { closedLine, MonthNav, neighbours } from "#components/MonthNav"
import {
  Alert,
  Card,
  CheckIcon,
  ChevronIcon,
  ClosedNotice,
  HistoryIcon,
  Loading,
  NoteIcon,
  Page,
  PillLink,
  PlusIcon
} from "#components/Ui"
import { NotesBoard } from "#components/NotesBoard"
import { monthScope } from "#domain/Notes"
import { ListRow } from "../super/pieces.ts"
import { AppRoute } from "../../routes.ts"

const monthParams = (monthId: string) => ({ params: { monthId } })

// ---- messages and commands ----

export const MonthPageMessage = UiSchema.TaggedEnum({
  ToggledPeriod: { id: Schema.String, open: Schema.Boolean },
  ClickedTogglePaid: { expenseId: Schema.String, paid: Schema.Boolean },
  SucceededTogglePaid: { expenseId: Schema.String },
  FailedTogglePaid: { expenseId: Schema.String, error: BackendError },
  ChangedHeroShader: { status: HeroStatus },
  CompletedCloseEffect: {},
  ChangedConnection: { online: Schema.Boolean }
})

/** Marks / unmarks one expense paid. Queued per expense so quick double taps apply in order. */
export class TogglePaid extends Command.Service<TogglePaid>()("budget/TogglePaid", {
  args: { expenseId: Schema.String, paid: Schema.Boolean },
  success: MonthPageMessage,
  mode: "queue",
  group: ["expenseId"]
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ expenseId, paid }) =>
      backend.setExpensePaid(expenseId, paid).pipe(
        Effect.match({
          onSuccess: () => MonthPageMessage.SucceededTogglePaid({ expenseId }),
          onFailure: (error) => MonthPageMessage.FailedTogglePaid({ expenseId, error })
        })
      )
    )
  )
}

const MonthPageModel = Schema.Struct({
  visibility: Schema.Record(Schema.String, Schema.Boolean),
  /** The last refused paid toggle, shown next to its split. */
  rowError: Schema.NullOr(Schema.Struct({ expenseId: Schema.String, error: BackendError })),
  /** The card's shader: "unavailable" drops the canvas (the landscape stays). */
  heroShader: HeroStatus,
  /** The one-shot closing effect has played (or had nothing to play). */
  closeEffectDone: Schema.Boolean,
  /** Supabase mode without network: read-only (the App shows the "Sin conexión" banner). */
  offline: Schema.Boolean
})
type MonthPageModel = typeof MonthPageModel.Type

const AppNavigation = Router.navigable(AppRoute)

const MonthDef = Html.component({
  name: "MonthPage",
  props: Schema.Struct({
    monthId: Schema.String,
    /** Just closed ("Sí, cerrar mes"): play the closing effect once. */
    closingEffect: Schema.optional(Schema.Boolean)
  }),
  model: MonthPageModel,
  message: MonthPageMessage,
  queries: {
    view: { query: GetMonthView, args: ({ props }) => ({ monthId: props.monthId }) },
    extras: { query: ListExtraIncome, args: ({ props }) => ({ monthId: props.monthId }) },
    months: { query: ListMonths, args: () => ({}) },
    comparison: { query: GetMonthComparison, args: ({ props }) => ({ monthId: props.monthId }) },
    lists: { query: ListMonthShoppingLists, args: ({ props }) => ({ monthId: props.monthId }) }
  }
})

// ---- sections ----

const RateLine = MonthDef.fragment((h, s: MonthSummary) => {
  const subs = s.subsUsd !== null ? ` · subs ${usd(s.subsUsd)}` : ""
  if (s.actualRate === null || s.salaryCrcActual === null) {
    return h.div.class("hero__rate").attr("data-testid", "rate-line").children(
      h.span.children(`${usd(s.salaryUsd)} × ₡${rate(s.exchangeRate)} (BAC, plan)${subs}`),
      h.span.children(
        s.closedAt !== null ? "Tipo de cambio real: no se anotó" : "Tipo de cambio real: pendiente hasta el día de pago"
      )
    )
  }
  const usingActual = s.remainingRateSource === "actual"
  return h.div.class("hero__rate").attr("data-testid", "rate-line").children(
    h.div.class("hero__rates").children(
      h.span.class(!usingActual && "is-used").attr("data-testid", "rate-planned").children(
        `Plan · ₡${rate(s.exchangeRate)}`,
        h.strong.children(crc(s.salaryCrcPlanned))
      ),
      h.span.class(usingActual && "is-used").attr("data-testid", "rate-actual").children(
        `Tipo de cambio real: ₡${rate(s.actualRate)}${s.actualRateDate !== null ? ` (${dayMonth(s.actualRateDate)})` : ""}`,
        h.strong.children(crc(s.salaryCrcActual))
      )
    ),
    h.span.children(`${usd(s.salaryUsd)} de salario${subs}. "Quedarían" usa el tipo de cambio real.`)
  )
})

/** The subtle WebGPU tint over the landscape. */
const HeroBackdrop = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary) =>
  model.heroShader === "unavailable"
    ? h.span.attr("hidden", "")
    : h.div.class("hero__backdrop").attr("aria-hidden", "true").children(
      h.canvas.class("hero__canvas").attr("data-testid", "hero-canvas").style({ width: "100%", height: "100%" }).onMount(
        AnimateHero(moodArgs(heroMood(s.remaining, s.salaryCrc))).pipe(
          Mount.map((status) => MonthPageMessage.ChangedHeroShader({ status }))
        )
      ),
      h.div.class("hero__scrim")
    ))

/** One-shot overlay after closing the month (1.5 s; nothing without WebGPU / with reduced motion). */
const CloseEffect = MonthDef.fragment((h, model: MonthPageModel) =>
  h.props.closingEffect === true && !model.closeEffectDone
    ? h.canvas.class("hero__effect").attr("aria-hidden", "true").attr("data-testid", "close-effect")
      .style({ width: "100%", height: "100%" }).onMount(
      PlayCloseEffect().pipe(Mount.map(() => MonthPageMessage.CompletedCloseEffect()))
    )
    : h.span.attr("hidden", ""))

const Hero = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary) => {
  const mood = heroMood(s.remaining, s.salaryCrc)
  return h.section.class("hero").attr("aria-label", "Quedarían").attr("data-testid", "hero")
    .attr("data-tone", mood.tone).attr("data-shader", model.heroShader).children(
      HeroBackdrop(h, model, s),
      CloseEffect(h, model),
      h.div.class("panorama").children(
        h.h1.class("month-title").attr("id", "month-title").children(
          h.a.attr("href", AppRoute.Months.href()).children(Bird(h), s.label, SymbolIcon(h, "down"))
        ),
        h.span.class("hero__label").children(s.remainingRateSource === "actual" ? "Quedarían" : "Quedarían (aprox.)"),
        h.span.class("hero__amount").attr("data-testid", "remaining").children(crc(s.remaining))
      ),
      h.div.class("hero__tiles").children(
        h.div.class("hero__tile").children(
          h.span.class("hero__tile-label").children("Salario"),
          h.span.class("hero__tile-value").attr("data-testid", "salary").children(crc(s.salaryCrc))
        ),
        h.div.class("hero__tile").children(
          h.span.class("hero__tile-label").children("Pagos"),
          h.span.class("hero__tile-value").attr("data-testid", "total-expenses").children(crc(s.totalExpensesSalary))
        )
      )
    )
})

const Exchange = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary) =>
  Card(h).class("exchange").children(
    h.h2.class("section-title").children("Salario y tipo de cambio"),
    RateLine(h, s),
    s.closedAt === null && !model.offline && h.div.class("hero__actions").children(
      h.a.class("hero__action").attr("href", AppRoute.RealRate.href(monthParams(s.monthId))).attr("data-testid", "real-rate-action")
        .children(s.actualRate === null ? "Anotar tipo de cambio real" : "Cambiar tipo de cambio real"),
      h.a.class("hero__action").attr("href", AppRoute.EditMonth.href(monthParams(s.monthId))).children("Editar mes")
    )
  ))

const HistoryCard = MonthDef.fragment((h, view: MonthView) => {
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
})

/** One row of the "Más de este mes" list: title, a short detail, chevron. */
const MoreLink = MonthDef.fragment((h, options: {
  readonly href: string
  readonly title: string
  readonly detail: string
  readonly icon: SymbolName
  readonly testId: string
  readonly detailTestId?: string | undefined
}) =>
  h.a.key(options.testId).class("more-list__item").attr("href", options.href).attr("data-testid", options.testId).children(
    SymbolIcon(h, options.icon),
    h.span.class("card__grow").children(
      h.span.class("card__title").children(options.title),
      h.span.class("small muted").attr("data-testid", options.detailTestId).children(options.detail)
    ),
    ChevronIcon(h)
  ))

/**
 * "Más de este mes": the secondary links in one tidy list, always in the same order:
 * Contra el mes anterior, Eliminados (only when something is deleted), Gastos base,
 * Todos los meses. (Previous / next month follow this group.)
 */
const MoreSection = MonthDef.fragment((h, view: MonthView) => {
  const monthId = view.summary.monthId
  const months = h.queries.months
  const comparison = h.queries.comparison
  const previous = AsyncResult.isSuccess(months) ? neighbours(months.value, monthId).previous : undefined
  const compareDetail = !AsyncResult.isSuccess(months) || !AsyncResult.isSuccess(comparison)
    ? "Cargando…"
    : previous === undefined
    ? "Es el primer mes: no hay mes anterior."
    : `Contra ${previous.label}: ${comparisonSummary(comparison.value)}`
  const deleted = view.history.deletedCount
  return h.section.class("split").attr("aria-labelledby", "more-title").attr("data-testid", "more-section").children(
    h.h2.class("section-title").attr("id", "more-title").children("Más de este mes"),
    h.nav.class("more-list").attr("aria-labelledby", "more-title").children(
      MoreLink(h, {
        href: AppRoute.Compare.href(monthParams(monthId)),
        title: "Contra el mes anterior",
        detail: compareDetail,
        icon: "compare", testId: "compare-card",
        detailTestId: "compare-card-detail"
      }),
      deleted > 0 &&
        MoreLink(h, {
          href: AppRoute.MonthHistory.href({ params: { monthId }, search: { filtro: "eliminados" } }),
          title: `Eliminados (${deleted})`,
          // Expenses, extra income and notes (HistorySummary.deletedCount).
          detail: deleted === 1
            ? "Un gasto, extra o nota que se puede restaurar."
            : `${deleted} gastos, extras o notas que se pueden restaurar.`,
          icon: "trash", testId: "deleted-link"
        }),
      MoreLink(h, {
        href: AppRoute.BaseExpenses.href({ search: { mes: monthId } }),
        title: "Gastos base",
        detail: "Lo que se copia en cada mes nuevo.",
        icon: "receipt", testId: "base-link"
      }),
      MoreLink(h, {
        href: AppRoute.Months.href(),
        title: "Todos los meses",
        detail: "Abiertos y cerrados, con lo que quedaría en cada uno.",
        icon: "calendar", testId: "months-link"
      })
    )
  )
})

const RowAmounts = MonthDef.fragment((h, e: Expense) => {
  const paid = e.paidAt !== null
  const realDiffers = paid && e.actualAmountCrc !== null && e.actualAmountCrc !== e.amountCrc
  const planChanged = e.previousAmountCrc !== null && e.previousAmountCrc !== e.amountCrc
  return h.span.class("row__amounts").children(
    planChanged && !realDiffers &&
      h.span.class("row__old").attr("data-testid", "row-previous").children(crc(e.previousAmountCrc ?? 0)),
    realDiffers &&
      h.span.class("row__plan").attr("data-testid", "row-plan").children(`plan ${crc(e.amountCrc)}`),
    // The link's aria-label says which is which (ExpenseRow).
    h.span.class("row__amount").attr("data-testid", "row-amount").children(crc(realDiffers ? e.actualAmountCrc ?? 0 : e.amountCrc))
  )
})

const ExpenseRow = MonthDef.fragment((h, monthId: string, e: Expense, closed: boolean) => {
  const paid = e.paidAt !== null
  const busy = h.isRunning(TogglePaid, { expenseId: e.id })
  const hasNote = e.note !== null && e.note.trim() !== ""
  // The link's name repeats what it shows, in the same order (WCAG 2.5.3: the visible text is
  // part of the name), then explains it: "Agua, ₡48.800 ₡50.000 (antes ₡48.800), pagado. Editar".
  const realDiffers = paid && e.actualAmountCrc !== null && e.actualAmountCrc !== e.amountCrc
  const planChanged = !realDiffers && e.previousAmountCrc !== null && e.previousAmountCrc !== e.amountCrc
  const visible = realDiffers
    ? `plan ${crc(e.amountCrc)} ${crc(e.actualAmountCrc ?? 0)} (real)`
    : planChanged
    ? `${crc(e.previousAmountCrc ?? 0)} ${crc(e.amountCrc)} (antes ${crc(e.previousAmountCrc ?? 0)})`
    : crc(e.amountCrc)
  const label = [
    `${e.name}, ${e.fundedBy === "extra" ? "Extra " : ""}${visible}`,
    paid ? "pagado" : undefined,
    e.fundedBy === "extra" ? "con Extra" : undefined,
    hasNote ? "con nota" : undefined
  ].filter((x) => x !== undefined).join(", ")
  return h.div.key(e.id).class("row", paid && "row--paid").attr("data-testid", "expense-row").attr("data-expense-id", e.id)
    .children(
      h.button.class("row__check").attr("type", "button")
        .attr("aria-pressed", paid ? "true" : "false")
        .attr("aria-label", `Pagado: ${e.name}`)
        .attr("aria-busy", busy ? "true" : undefined)
        .attr("data-testid", "toggle-paid")
        .disabled(closed || busy)
        .on("click", MonthPageMessage.ClickedTogglePaid({ expenseId: e.id, paid: !paid }))
        .children(h.span.class("row__circle").children(paid && CheckIcon(h))),
      h.a.class("row__link")
        .attr("href", AppRoute.EditExpense.href({ params: { monthId, expenseId: e.id } }))
        .attr("aria-label", `${label}. Editar`).children(
          SymbolIcon(h, expenseIcon(e.name)),
          h.span.class("row__name").children(
            // The space keeps the name apart from "plan ₡…" when the row is read as text.
            `${e.name} `,
            hasNote && h.span.class("row__note").attr("title", e.note ?? "").attr("data-testid", "row-note").children(NoteIcon(h)),
            e.fundedBy === "extra" &&
              h.span.class("row__tags").children(h.span.class("badge badge--blue").attr("data-testid", "row-extra").children("Extra"))
          ),
          RowAmounts(h, e)
        )
    )
})

/**
 * The block's totals, all three from pay_period_summary: what the block adds up to (planned),
 * what is already paid (the real amount where one was noted) and what is still to pay.
 */
const SplitTotals = MonthDef.fragment((h, period: PayPeriod) =>
  h.dl.class("split-totals").attr("aria-label", `Totales del ${dayMonth(period.payDate)}`)
    .attr("data-testid", "split-totals").children(
      h.div.class("split-totals__cell").children(
        h.dt.children("Total"),
        h.dd.attr("data-testid", "split-totals-total").children(crc(period.totalPlanned))
      ),
      h.div.class("split-totals__cell").children(
        h.dt.children("Pagado"),
        h.dd.attr("data-testid", "split-totals-paid").children(crc(period.totalPaid))
      ),
      h.div.class("split-totals__cell", period.leftToPay > 0 && "is-pending").children(
        h.dt.children("Falta"),
        h.dd.attr("data-testid", "split-totals-left").children(crc(period.leftToPay))
      )
    ))

/**
 * The shopping lists attached to this split (Súper), apart from its totals: their money is in the
 * budget only once a list is noted on an expense, which is then a row above like any other.
 */
const SplitLists = MonthDef.fragment((h, period: PayPeriod) => {
  const lists = AsyncResult.isSuccess(h.queries.lists) ? h.queries.lists.value.filter((l) => l.payPeriodId === period.id) : []
  const detail = (l: ShoppingList) =>
    l.state === "open"
      ? `Abierta · ${l.checkedCount} de ${l.itemCount} en el carrito`
      : l.expenseName !== null
      ? `Terminada · anotada en ${l.expenseName}`
      : "Terminada · sin anotar"
  return lists.length === 0
    ? h.span.attr("hidden", "")
    : h.section.class("split-lists").attr("aria-label", `Listas del súper del ${dayMonth(period.payDate)}`).attr("data-testid", "split-lists").children(
      h.p.class("split-lists__title").children(
        lists.length === 1 ? "Lista del súper" : "Listas del súper",
        // Once noted on an expense, that expense is in the totals like any other.
        lists.some((l) => l.expenseId === null) && h.span.class("small muted").children(" · aparte de los totales")
      ),
      ...lists.map((l) => ListRow(h, l, { testId: "split-list", detail: detail(l) }))
    )
})

// Start with unfinished dates open. An explicit choice survives data refreshes.
const isOpen = (model: MonthPageModel, p: PayPeriod) =>
  model.visibility[p.id] ?? (p.expenseCount === 0 || p.paidCount < p.expenseCount)

const Progress = MonthDef.fragment((h, expenses: ReadonlyArray<Expense>) => {
  const count = expenses.length
  const paid = expenses.filter((e) => e.paidAt !== null).length
  return h.div.class("payment-progress").children(
    h.div.class("split__head").children(
      h.h2.class("section-title").children("Pagos del mes"),
      h.span.attr("aria-live", "polite").children(`${paid} de ${count} pagados`)
    ),
    count > 0 && h.div.class("segments", count > 30 && "segments--dense").attr("aria-hidden", "true").children(
      ...expenses.map((e, i) => h.span.key(e.id).class(i < paid && "is-paid"))
    )
  )
})

const Split = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary, period: PayPeriod, all: ReadonlyArray<Expense>) => {
  const titleId = `split-${period.slot}`
  const closed = s.closedAt !== null || model.offline
  const expenses = all.filter((e) => e.payPeriodId === period.id)
    .sort((a, b) => Number(a.paidAt !== null) - Number(b.paidAt !== null))
  const rowError = model.rowError !== null && expenses.some((e) => e.id === model.rowError?.expenseId)
    ? model.rowError.error
    : null
  const open = isOpen(model, period)
  const complete = period.paidCount === period.expenseCount && period.expenseCount > 0
  const date = dayMonth(period.payDate)
  const [day, month] = date.split(" ")
  return h.section.key(period.id).class("payment").attr("aria-labelledby", titleId)
    .attr("data-testid", titleId).children(
      h.h3.class("visually-hidden").attr("id", titleId).children(date),
      h.button.class("payment-toggle").attr("type", "button")
        .attr("aria-expanded", open ? "true" : "false").attr("aria-controls", titleId + "-body")
        .on("click", MonthPageMessage.ToggledPeriod({ id: period.id, open: !open })).children(
          h.span.class("visually-hidden").children(date),
          h.span.class("paid-mark").attr("aria-hidden", "true").children(complete && SymbolIcon(h, "check")),
          h.span.class("date-stamp").attr("aria-hidden", "true").children(
            h.strong.children(day), h.span.children(month?.slice(0, 3))
          ),
          h.span.class("period-status", complete && "is-complete").children(
            h.span.class(complete && "visually-hidden").children("Faltan ",
              h.span.attr("data-testid", "split-left").children(crc(period.leftToPay))),
            h.span.class(!complete && "visually-hidden").attr("data-testid", "split-paid-count")
              .children(`${period.paidCount} de ${period.expenseCount} pagados`)
          ),
          h.span.class("split__total", !complete && "visually-hidden").children(
            h.span.class("visually-hidden").children(complete ? "Pagado " : "Planificado "),
            h.span.attr("data-testid", "split-total").children(crc(complete ? period.totalPaid : period.totalPlanned))
          ),
          SymbolIcon(h, "down")
        ),
      h.div.attr("id", titleId + "-body").attr("hidden", open ? undefined : "").children(
        rowError !== null && Alert(h, errorText(rowError)).class("row-alert"),
        h.div.class("rows").children(
          expenses.length === 0 && h.p.class("muted small row").attr("data-testid", "split-empty").children("Sin gastos en este pago."),
          ...expenses.map((e) => ExpenseRow(h, s.monthId, e, closed))
        ),
        SplitTotals(h, period),
        SplitLists(h, period),
        !closed && h.a.class("add-link")
          .attr("href", AppRoute.AddExpense.href({ params: { monthId: s.monthId }, search: { slot: period.slot === 30 ? "30" : "15" } }))
          .children(PlusIcon(h), `Agregar gasto al pago del ${day}`)
      )
    )
})

const ExtraEntries = MonthDef.fragment((h, monthId: string) =>
  AsyncResult.match(h.queries.extras, {
    onInitial: () => Loading(h, "Cargando extras…"),
    onFailure: () => Alert(h, "No se pudieron cargar los extras."),
    onSuccess: ({ value }: { readonly value: ReadonlyArray<ExtraIncome> }) =>
      h.div.class("extra-list").attr("data-testid", "extra-list").children(
        ...value.map((x) =>
          h.a.key(x.id).class("extra-item").attr("data-testid", "extra-item")
            .attr("href", AppRoute.EditExtra.href({ params: { monthId, extraId: x.id } }))
            .children(
              h.span.class("card__grow").children(
                h.span.children(x.name),
                h.span.class("extra-item__sub").children(
                  [x.receivedOn !== null ? `llegó el ${dayMonth(x.receivedOn)}` : undefined, x.note ?? undefined]
                    .filter((t) => t !== undefined && t !== "").join(" · ")
                )
              ),
              h.span.class("row__amount").children(crc(x.amountCrc)),
              h.span.class("visually-hidden").children("Editar"),
              ChevronIcon(h)
            )
        )
      )
  }))

/**
 * "Extra del mes", kept small: what is available, where it comes from in one line (only the parts
 * that are not zero; a single one needs no amount, it is the one above) and the month's entries,
 * if any. How it works is told where it is added (ExtraPage).
 */
const ExtraCard = MonthDef.fragment((h, model: MonthPageModel, view: MonthView) => {
  const x = view.extra
  const closed = view.summary.closedAt !== null || model.offline
  const parts = [
    { id: "extra-carried", label: "Del mes anterior", amount: x.carriedIn },
    { id: "extra-received", label: "Recibido", amount: x.received },
    { id: "extra-used", label: "Usado", amount: x.used }
  ].filter((p) => p.amount !== 0)
  const alone = parts.length === 1 && x.used === 0
  return Card(h).class("extra-card").attr("aria-labelledby", "extra-title").attr("data-testid", "extra-card").children(
    h.div.class("extra-card__head").children(
      h.div.class("card__grow").children(
        h.h2.class("card__title").attr("id", "extra-title").children("Extra del mes"),
        h.span.class("big-number").attr("data-testid", "extra-available").children(crc(x.available))
      ),
      !closed &&
        PillLink(h, AppRoute.AddExtra.href(monthParams(view.summary.monthId))).attr("aria-label", "Agregar extra")
          .children("Agregar")
    ),
    h.span.class("small muted").attr("data-testid", "extra-parts").children(
      parts.length === 0 ? "Aparte del salario" : false,
      ...parts.map((p, i) =>
        h.span.key(p.id).children(
          `${i > 0 ? " · " : ""}${p.label}${alone ? "" : " "}`,
          !alone && h.span.attr("data-testid", p.id).children(crc(p.amount))
        )
      )
    ),
    x.received !== 0 && ExtraEntries(h, view.summary.monthId)
  )
})

const CloseSection = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary) =>
  model.offline
    ? h.section.class("split").attr("data-testid", "close-section").children(
      h.p.class("small muted center").children("Sin conexión: el mes se puede cerrar o reabrir cuando vuelva la conexión.")
    )
    : h.section.class("split").attr("data-testid", "close-section").children(
    s.closedAt === null
      ? h.a.class("btn btn--outline btn--block").attr("href", AppRoute.CloseMonth.href(monthParams(s.monthId)))
        .attr("data-testid", "close-action").children("Cerrar mes")
      : h.p.class("notice").attr("data-testid", "closed-month").children(closedLine(s)),
    s.closedAt === null
      ? h.span.class("small muted center").children(
        "Al cerrarlo ya no se puede cambiar por error. Se puede reabrir, y queda en el historial."
      )
      : h.a.class("btn btn--outline btn--block").attr("href", AppRoute.CloseMonth.href(monthParams(s.monthId)))
        .attr("data-testid", "reopen-action").children("Reabrir mes")
  ))

const MonthContent = MonthDef.fragment((h, model: MonthPageModel, view: MonthView) => {
  const s = view.summary
  const active = view.payPeriods.find((p) => isOpen(model, p) && p.paidCount < p.expenseCount)
    ?? view.payPeriods.find((p) => isOpen(model, p)) ?? view.payPeriods.at(-1)
  return h.div.class("stack month-content").children(
    Hero(h, model, s),
    s.closedAt !== null && ClosedNotice(h, "Mes cerrado: no se puede cambiar. Para hacer cambios, reábralo abajo."),
    h.div.class("agenda").children(
      Progress(h, view.expenses),
      ...view.payPeriods.map((p) => Split(h, model, s, p, view.expenses))
    ),
    s.closedAt === null && !model.offline &&
      h.div.class("expense-dock").children(
        h.a.class("btn btn--primary btn--block").attr("data-testid", "add-expense")
          .attr("href", AppRoute.AddExpense.href({ params: { monthId: s.monthId }, search: { slot: active?.slot === 15 ? "15" : "30" } }))
          .children(SymbolIcon(h, "plus"), "Agregar gasto")
      ),
    HistoryCard(h, view),
    Exchange(h, model, s),
    ExtraCard(h, model, view),
    NotesBoard(h, { key: `notes-${s.monthId}`, props: { scope: monthScope(s.monthId), title: "Notas del mes" } }),
    MoreSection(h, view),
    h.div.class("stack period-links").children(
      AsyncResult.isSuccess(h.queries.months) ? MonthNav(h, h.queries.months.value, s.monthId) : h.span.attr("hidden", ""),
      PillLink(h, AppRoute.NewMonth.href()).children("Nuevo mes")
    ),
    CloseSection(h, model, s)
  )
})

export const MonthPageNoDeps = MonthDef.make({
  init: () => ({
    visibility: {},
    rowError: null,
    heroShader: "starting" as const,
    closeEffectDone: false,
    offline: false
  }),
  update: {
    ToggledPeriod: ($, { id, open }) => $.evolve({ visibility: { ...$.model.visibility, [id]: open } }),
    ClickedTogglePaid: ($, { expenseId, paid }) =>
      $.evolve({ rowError: null }).run(TogglePaid.make({ expenseId, paid })),
    SucceededTogglePaid: ($) => $.model,
    FailedTogglePaid: ($, { expenseId, error }) => $.evolve({ rowError: { expenseId, error } }),
    ChangedHeroShader: ($, { status }) => $.evolve({ heroShader: status }),
    // Done: drop ?efecto=cierre from the address, so a reload does not replay it.
    CompletedCloseEffect: ($) =>
      $.evolve({ closeEffectDone: true }).run(
        AppNavigation.Month.replace({ params: { monthId: $.props.monthId } }).pipe(Command.asNoop)
      ),
    ChangedConnection: ($, { online }) => $.evolve({ offline: !online })
  },
  subscriptions: () => [
    Subscription.make(
      "connection",
      Stream.unwrap(Backend.useSync((backend) => backend.connection)).pipe(
        Stream.map((c) => MonthPageMessage.ChangedConnection({ online: c.online }))
      )
    )
  ],
  head: ({ queries }) => [
    Head.title(AsyncResult.isSuccess(queries.view) ? queries.view.value.summary.label : "Mes")
  ],
  view: (h, model) =>
    Page(h, "Mes").attr("aria-busy", AsyncResult.isWaiting(h.queries.view) ? "true" : undefined).children(
      AsyncResult.match(h.queries.view, {
        onInitial: () => Loading(h),
        onFailure: ({ cause }) => {
          const error = cause.reasons.find((r) => r._tag === "Fail")?.error
          return Alert(h, error !== undefined ? errorText(error) : "No se pudo cargar el mes.")
        },
        onSuccess: ({ value }) => MonthContent(h, model, value)
      }),
      InstallCard(h, {})
    )
})

export const MonthPage = MonthPageNoDeps.pipe(
  Component.provide([
    GetMonthView.layer,
    ListExtraIncome.layer,
    ListMonths.layer,
    GetMonthComparison.layer,
    ListMonthShoppingLists.layer,
    TogglePaid.layer
  ])
)
