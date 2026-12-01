// "Mes": one month's budget (route #/mes/:monthId, and #/ for the latest month).
// Everything shown comes from queries over the database views; nothing is summed here.
//
// Interactive here: the paid circle of each row (a toggle button, separate from the row's
// link to "Editar gasto"), the month notes (explicit "Guardar nota"), and links to Agregar
// gasto / Agregar extra / each extra entry / Tipo de cambio real / Editar mes.
// On a closed month all of them are disabled or hidden, with a short notice.
// The close/reopen action and the Historial screen are separate screens (other routes).
import { Backend } from "#backend/Backend"
import { BackendError, type Expense, type ExtraIncome, type MonthSummary, type MonthView, type PayPeriod } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { crc, dayMonth, rate, usd, whenShort } from "#domain/Format"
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
  PageHeader,
  PillLink,
  PlusIcon,
  Saved
} from "#components/Ui"
import { AppRoute } from "../../routes.ts"

const monthParams = (monthId: string) => ({ params: { monthId } })

// ---- messages and commands ----

export const MonthPageMessage = UiSchema.TaggedEnum({
  ClickedTogglePaid: { expenseId: Schema.String, paid: Schema.Boolean },
  SucceededTogglePaid: { expenseId: Schema.String },
  FailedTogglePaid: { expenseId: Schema.String, error: BackendError },
  UpdatedNote: { value: Schema.String },
  ClickedSaveNote: {},
  SucceededSaveNote: {},
  FailedSaveNote: { error: BackendError },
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

export class SaveMonthNote extends Command.Service<SaveMonthNote>()("budget/SaveMonthNote", {
  args: { monthId: Schema.String, note: Schema.NullOr(Schema.String) },
  success: MonthPageMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId, note }) =>
      backend.updateMonth(monthId, { note }).pipe(
        Effect.match({
          onSuccess: () => MonthPageMessage.SucceededSaveNote(),
          onFailure: (error) => MonthPageMessage.FailedSaveNote({ error })
        })
      )
    )
  )
}

const MonthPageModel = Schema.Struct({
  /** The last refused paid toggle, shown next to its split. */
  rowError: Schema.NullOr(Schema.Struct({ expenseId: Schema.String, error: BackendError })),
  /** What the person typed in "Notas del mes"; null = untouched (shows the saved note). */
  noteDraft: Schema.NullOr(Schema.String),
  savingNote: Schema.Boolean,
  noteSaved: Schema.Boolean,
  noteError: Schema.NullOr(BackendError),
  /** The card's shader: "unavailable" drops the canvas (the plain green card stays). */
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
    comparison: { query: GetMonthComparison, args: ({ props }) => ({ monthId: props.monthId }) }
  }
})

const savedNote = (s: MonthSummary) => s.note ?? ""
const noteValue = (model: MonthPageModel, s: MonthSummary) => model.noteDraft ?? savedNote(s)
const noteDirty = (model: MonthPageModel, s: MonthSummary) =>
  model.noteDraft !== null && model.noteDraft.trim() !== savedNote(s).trim()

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

/** The card's living background (WebGPU) and the scrim that keeps the text at 4.5:1 over it. */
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
  const locked = s.closedAt !== null || model.offline
  const mood = heroMood(s.remaining, s.salaryCrc)
  const realHref = AppRoute.RealRate.href(monthParams(s.monthId))
  return h.section.class("hero").attr("aria-label", "Quedarían").attr("data-testid", "hero")
    .attr("data-tone", mood.tone).attr("data-shader", model.heroShader).children(
      HeroBackdrop(h, model, s),
      CloseEffect(h, model),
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
      RateLine(h, s),
      locked
        ? h.span.attr("hidden", "")
        : h.div.class("hero__actions").children(
          h.a.class("hero__action").attr("href", realHref).attr("data-testid", "real-rate-action").children(
            s.actualRate === null ? "Anotar tipo de cambio real" : "Cambiar tipo de cambio real"
          ),
          h.a.class("hero__action").attr("href", AppRoute.EditMonth.href(monthParams(s.monthId))).children("Editar mes")
        )
    )
})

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
  readonly testId: string
  readonly detailTestId?: string | undefined
}) =>
  h.a.key(options.testId).class("more-list__item").attr("href", options.href).attr("data-testid", options.testId).children(
    h.span.class("card__grow").children(
      h.span.class("card__title").children(options.title),
      h.span.class("small muted").attr("data-testid", options.detailTestId).children(options.detail)
    ),
    ChevronIcon(h)
  ))

/**
 * "Más de este mes": the secondary links in one tidy list, always in the same order:
 * Contra el mes anterior, Eliminados (only when something is deleted), Gastos base,
 * Todos los meses. (Previous / next month stay at the top, under the title.)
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
        testId: "compare-card",
        detailTestId: "compare-card-detail"
      }),
      deleted > 0 &&
        MoreLink(h, {
          href: AppRoute.MonthHistory.href({ params: { monthId }, search: { filtro: "eliminados" } }),
          title: `Eliminados (${deleted})`,
          detail: deleted === 1 ? "1 gasto o extra eliminado: se puede restaurar." : `${deleted} gastos o extras eliminados: se pueden restaurar.`,
          testId: "deleted-link"
        }),
      MoreLink(h, {
        href: AppRoute.BaseExpenses.href({ search: { mes: monthId } }),
        title: "Gastos base",
        detail: "Lo que se copia en cada mes nuevo.",
        testId: "base-link"
      }),
      MoreLink(h, {
        href: AppRoute.Months.href(),
        title: "Todos los meses",
        detail: "Abiertos y cerrados, con lo que quedaría en cada uno.",
        testId: "months-link"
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
          h.span.class("row__name").children(
            e.name,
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

const Split = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary, period: PayPeriod, all: ReadonlyArray<Expense>) => {
  const titleId = `split-${period.slot}`
  const closed = s.closedAt !== null || model.offline
  const expenses = all.filter((e) => e.payPeriodId === period.id)
  const rowError = model.rowError !== null && expenses.some((e) => e.id === model.rowError?.expenseId)
    ? model.rowError.error
    : null
  return h.section.key(period.id).class("split").attr("aria-labelledby", titleId)
    .attr("data-testid", `split-${period.slot}`).children(
      h.div.class("split__head").children(
        h.h2.class("section-title").attr("id", titleId).children(dayMonth(period.payDate)),
        h.span.class("split__total").attr("data-testid", "split-total").children(crc(period.totalPlanned))
      ),
      h.span.class("small muted").attr("aria-live", "polite").children(
        "Falta por pagar: ",
        h.span.attr("data-testid", "split-left").children(crc(period.leftToPay)),
        " · ",
        h.span.attr("data-testid", "split-paid-count").children(`${period.paidCount} de ${period.expenseCount} pagados`),
        !closed && period.paidCount === 0 && expenses.length > 0 ? " · toque el círculo al pagar" : ""
      ),
      rowError !== null && Alert(h, errorText(rowError)).class("row-alert"),
      h.div.class("rows").children(
        expenses.length === 0 && h.p.class("muted small row").attr("data-testid", "split-empty").children("Sin gastos en este pago."),
        ...expenses.map((e) => ExpenseRow(h, s.monthId, e, closed)),
        !closed && h.a.class("add-link")
          .attr("href", AppRoute.AddExpense.href({ params: { monthId: s.monthId }, search: { slot: period.slot === 30 ? "30" : "15" } }))
          .children(PlusIcon(h), "Agregar gasto")
      ),
      SplitTotals(h, period)
    )
})

const ExtraEntries = MonthDef.fragment((h, monthId: string) =>
  AsyncResult.match(h.queries.extras, {
    onInitial: () => Loading(h, "Cargando extras…"),
    onFailure: () => Alert(h, "No se pudieron cargar los extras."),
    onSuccess: ({ value }: { readonly value: ReadonlyArray<ExtraIncome> }) =>
      value.length === 0
        ? h.p.class("small muted").attr("data-testid", "extra-empty").children("Todavía no hay extras este mes.")
        : h.div.class("extra-list").attr("data-testid", "extra-list").children(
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

const ExtraCard = MonthDef.fragment((h, model: MonthPageModel, view: MonthView) => {
  const x = view.extra
  const closed = view.summary.closedAt !== null || model.offline
  return Card(h).attr("aria-labelledby", "extra-title").attr("data-testid", "extra-card").children(
    h.div.class("split__head").children(
      h.h2.class("section-title").attr("id", "extra-title").children("Extra del mes"),
      h.span.class("badge badge--blue").children("Aparte del salario")
    ),
    h.div.class("card__grow").children(
      h.span.class("small muted").children("Disponible"),
      h.span.class("big-number").attr("data-testid", "extra-available").children(crc(x.available)),
      h.span.class("small muted").children(
        "Del mes anterior ",
        h.span.attr("data-testid", "extra-carried").children(crc(x.carriedIn)),
        " · Recibido ",
        h.span.attr("data-testid", "extra-received").children(crc(x.received)),
        " · Usado ",
        h.span.attr("data-testid", "extra-used").children(crc(x.used))
      )
    ),
    ExtraEntries(h, view.summary.monthId),
    h.p.class("small muted").children(
      "No cuenta para \"Quedarían\". Lo que no use pasa al Extra del próximo mes. Para usarlo, marque un gasto como pagado con Extra."
    ),
    !closed &&
      h.a.class("btn btn--accent-outline").attr("href", AppRoute.AddExtra.href(monthParams(view.summary.monthId)))
        .children("Agregar extra")
  )
})

const NotesSection = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary) => {
  const closed = s.closedAt !== null || model.offline
  const dirty = noteDirty(model, s)
  return h.section.class("split").attr("data-testid", "notes").children(
    h.label.class("section-title").attr("for", "notames").children("Notas del mes"),
    h.textarea.class("textarea").id("notames").attr("rows", "3")
      .attr("placeholder", closed ? "Sin notas para este mes." : "Escriba una nota para este mes…")
      .attr("data-testid", "month-note")
      .disabled(closed || model.savingNote)
      .value(noteValue(model, s))
      .on("input", ({ value }) => MonthPageMessage.UpdatedNote({ value })),
    model.noteError !== null && Alert(h, errorText(model.noteError)),
    !closed &&
      h.div.class("inline-actions").children(
        h.button.class("btn btn--outline").attr("type", "button").disabled(!dirty || model.savingNote)
          .on("click", MonthPageMessage.ClickedSaveNote()).children(model.savingNote ? "Guardando…" : "Guardar nota"),
        model.noteSaved && !dirty && Saved(h, "Nota guardada"),
        dirty && !model.savingNote && h.span.class("small muted").children("Sin guardar")
      )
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
  return h.div.class("stack").children(
    PageHeader(h, { title: s.label, eyebrow: "Presupuesto", titleId: "month-title" }).children(
      PillLink(h, AppRoute.NewMonth.href()).children("Nuevo mes")
    ),
    AsyncResult.isSuccess(h.queries.months) ? MonthNav(h, h.queries.months.value, s.monthId) : h.span.attr("hidden", ""),
    s.closedAt !== null && ClosedNotice(h, "Mes cerrado: no se puede cambiar. Para hacer cambios, reábralo abajo."),
    Hero(h, model, s),
    HistoryCard(h, view),
    ...view.payPeriods.map((p) => Split(h, model, s, p, view.expenses)),
    ExtraCard(h, model, view),
    NotesSection(h, model, s),
    MoreSection(h, view),
    CloseSection(h, model, s)
  )
})

export const MonthPageNoDeps = MonthDef.make({
  init: () => ({
    rowError: null,
    noteDraft: null,
    savingNote: false,
    noteSaved: false,
    noteError: null,
    heroShader: "starting" as const,
    closeEffectDone: false,
    offline: false
  }),
  update: {
    ClickedTogglePaid: ($, { expenseId, paid }) =>
      $.evolve({ rowError: null }).run(TogglePaid.make({ expenseId, paid })),
    SucceededTogglePaid: ($) => $.model,
    FailedTogglePaid: ($, { expenseId, error }) => $.evolve({ rowError: { expenseId, error } }),
    UpdatedNote: ($, { value }) => $.evolve({ noteDraft: value, noteSaved: false, noteError: null }),
    ClickedSaveNote: ($) => {
      if ($.model.savingNote || $.model.noteDraft === null) return $.model
      const note = $.model.noteDraft.trim()
      return $.evolve({ savingNote: true, noteError: null }).run(
        SaveMonthNote.make({ monthId: $.props.monthId, note: note === "" ? null : note })
      )
    },
    SucceededSaveNote: ($) =>
      $.evolve({ savingNote: false, noteSaved: true, noteDraft: (d) => (d === null ? d : d.trim()) }),
    // The typed text stays in the box (not lost, not shown as saved) with the reason.
    FailedSaveNote: ($, { error }) => $.evolve({ savingNote: false, noteError: error }),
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
    TogglePaid.layer,
    SaveMonthNote.layer
  ])
)
