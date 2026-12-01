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
import { Command, Component, Head, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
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
  FailedSaveNote: { error: BackendError }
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
  noteError: Schema.NullOr(BackendError)
})
type MonthPageModel = typeof MonthPageModel.Type

const MonthDef = Html.component({
  name: "MonthPage",
  props: Schema.Struct({ monthId: Schema.String }),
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
  const closed = s.closedAt !== null
  const subs = s.subsUsd !== null ? ` · subs ${usd(s.subsUsd)}` : ""
  const realHref = AppRoute.RealRate.href(monthParams(s.monthId))
  if (s.actualRate === null || s.salaryCrcActual === null) {
    return h.div.class("hero__rate").attr("data-testid", "rate-line").children(
      h.span.children(`${usd(s.salaryUsd)} × ₡${rate(s.exchangeRate)} (BAC, plan)${subs}`),
      h.br,
      closed
        ? h.span.children("Tipo de cambio real: no se anotó")
        : h.a.class("hero__action").attr("href", realHref).attr("data-testid", "real-rate-action")
          .children("Tipo de cambio real: pendiente hasta el día de pago · Anotar")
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
    h.span.children(`${usd(s.salaryUsd)} de salario${subs}. "Quedarían" usa el tipo de cambio real.`),
    !closed && h.a.class("hero__action").attr("href", realHref).attr("data-testid", "real-rate-action")
      .children("Cambiar o quitar el tipo de cambio real")
  )
})

const Hero = MonthDef.fragment((h, s: MonthSummary) =>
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
    RateLine(h, s),
    s.closedAt === null &&
      h.div.class("hero__actions").children(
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

/** "Eliminados (n)": only when something of this month is deleted; opens Historial › Eliminados. */
const DeletedLink = MonthDef.fragment((h, view: MonthView) =>
  view.history.deletedCount > 0
    ? h.a.class("text-link small-link").attr("data-testid", "deleted-link")
      .attr("href", AppRoute.MonthHistory.href({ params: { monthId: view.summary.monthId }, search: { filtro: "eliminados" } }))
      .children(`Eliminados (${view.history.deletedCount})`)
    : h.span.attr("hidden", ""))

/** Compact "Contra el mes anterior": counts from month_comparison, link to the full screen. */
const CompareCard = MonthDef.fragment((h, monthId: string) => {
  const months = h.queries.months
  const comparison = h.queries.comparison
  const previous = AsyncResult.isSuccess(months) ? neighbours(months.value, monthId).previous : undefined
  const detail = !AsyncResult.isSuccess(months) || !AsyncResult.isSuccess(comparison)
    ? "Cargando…"
    : previous === undefined
    ? "Es el primer mes: no hay mes anterior."
    : `Contra ${previous.label}: ${comparisonSummary(comparison.value)}`
  return h.a.class("link-card").attr("href", AppRoute.Compare.href(monthParams(monthId))).attr("data-testid", "compare-card")
    .children(
      h.span.class("card__grow").children(
        h.span.class("card__title").children("Contra el mes anterior"),
        h.span.class("small muted").attr("data-testid", "compare-card-detail").children(detail)
      ),
      ChevronIcon(h)
    )
})

const RowAmounts = MonthDef.fragment((h, e: Expense) => {
  const paid = e.paidAt !== null
  const realDiffers = paid && e.actualAmountCrc !== null && e.actualAmountCrc !== e.amountCrc
  const planChanged = e.previousAmountCrc !== null && e.previousAmountCrc !== e.amountCrc
  return h.span.class("row__amounts").children(
    planChanged && !realDiffers &&
      h.span.class("row__old").attr("data-testid", "row-previous").children(
        h.span.class("visually-hidden").children("antes "),
        crc(e.previousAmountCrc ?? 0)
      ),
    realDiffers &&
      h.span.class("row__plan").attr("data-testid", "row-plan").children(`plan ${crc(e.amountCrc)}`),
    h.span.class("row__amount").attr("data-testid", "row-amount").children(
      realDiffers && h.span.class("visually-hidden").children("real "),
      crc(realDiffers ? e.actualAmountCrc ?? 0 : e.amountCrc)
    )
  )
})

const ExpenseRow = MonthDef.fragment((h, monthId: string, e: Expense, closed: boolean) => {
  const paid = e.paidAt !== null
  const shown = e.actualAmountCrc ?? e.amountCrc
  const busy = h.isRunning(TogglePaid, { expenseId: e.id })
  const hasNote = e.note !== null && e.note.trim() !== ""
  const label = [
    `${e.name}, ${crc(shown)}`,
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

const Split = MonthDef.fragment((h, model: MonthPageModel, s: MonthSummary, period: PayPeriod, all: ReadonlyArray<Expense>) => {
  const titleId = `split-${period.slot}`
  const closed = s.closedAt !== null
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
        expenses.length === 0 && h.p.class("muted small row").children("Sin gastos en este pago."),
        ...expenses.map((e) => ExpenseRow(h, s.monthId, e, closed)),
        !closed && h.a.class("add-link")
          .attr("href", AppRoute.AddExpense.href({ params: { monthId: s.monthId }, search: { slot: period.slot === 30 ? "30" : "15" } }))
          .children(PlusIcon(h), "Agregar gasto")
      )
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
              .attr("aria-label", `${x.name}, ${crc(x.amountCrc)}. Editar`).children(
                h.span.class("card__grow").children(
                  h.span.children(x.name),
                  h.span.class("extra-item__sub").children(
                    [x.receivedOn !== null ? `llegó el ${dayMonth(x.receivedOn)}` : undefined, x.note ?? undefined]
                      .filter((t) => t !== undefined && t !== "").join(" · ")
                  )
                ),
                h.span.class("row__amount").children(crc(x.amountCrc)),
                ChevronIcon(h)
              )
          )
        )
  }))

const ExtraCard = MonthDef.fragment((h, view: MonthView) => {
  const x = view.extra
  const closed = view.summary.closedAt !== null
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
  const closed = s.closedAt !== null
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

const CloseSection = MonthDef.fragment((h, s: MonthSummary) =>
  h.section.class("split").attr("data-testid", "close-section").children(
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
    Hero(h, s),
    HistoryCard(h, view),
    ...view.payPeriods.map((p) => Split(h, model, s, p, view.expenses)),
    h.div.class("month-links").children(
      DeletedLink(h, view),
      h.a.class("text-link small-link").attr("data-testid", "base-link")
        .attr("href", AppRoute.BaseExpenses.href({ search: { mes: s.monthId } })).children("Gastos base")
    ),
    CompareCard(h, s.monthId),
    ExtraCard(h, view),
    NotesSection(h, model, s),
    CloseSection(h, s)
  )
})

export const MonthPageNoDeps = MonthDef.make({
  init: () => ({ rowError: null, noteDraft: null, savingNote: false, noteSaved: false, noteError: null }),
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
    FailedSaveNote: ($, { error }) => $.evolve({ savingNote: false, noteError: error })
  },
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
