// "Nuevo mes" (#/nuevo-mes): salary in USD, the BAC rate, a colones preview computed by
// the database rule (salary_crc), base expenses pre-checked (uncheck to exclude), the two
// pay dates, and "Crear mes" -> create_month_from_base. On success it opens the new month.
import { Backend } from "#backend/Backend"
import { BackendError, type BaseExpense, type MonthListItem } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { costaRicaDate, crc, dayMonth, monthLabel, parseAmount } from "#domain/Format"
import { ListBaseExpenses, ListMonths, PreviewMonthComparison, PreviewSalary } from "#queries/BudgetQueries"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ComparisonGroups, comparisonSummary } from "#components/Comparison"
import { Alert, Loading, Page, PageHeader, TextLink } from "#components/Ui"
import { AppRoute } from "../../routes.ts"

// ---- pure helpers ----

const pad = (n: number) => String(n).padStart(2, "0")

/** "2026-12" -> the month after it. */
const nextMonth = (yearMonth: string): string => {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number]
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`
}

/** Default pay dates for a budget month: the 30th split is paid at the end of the previous month. */
export const defaultPayDates = (yearMonth: string): { readonly payDate30: string; readonly payDate15: string } => {
  const [y, m] = yearMonth.split("-").map(Number) as [number, number]
  const prevY = m === 1 ? y - 1 : y
  const prevM = m === 1 ? 12 : m - 1
  const daysInPrev = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate()
  return {
    payDate30: `${prevY}-${pad(prevM)}-${pad(Math.min(30, daysInPrev))}`,
    payDate15: `${y}-${pad(m)}-15`
  }
}

/** The month to suggest: after the latest existing one, else the next calendar month in Costa Rica. */
const suggestedMonth = (latest: string | null, today: string): string =>
  latest !== null ? nextMonth(latest.slice(0, 7)) : nextMonth(today.slice(0, 7))

// ---- component ----

export const NewMonthMessage = UiSchema.TaggedEnum({
  LoadedMonths: { latest: Schema.NullOr(Schema.String) },
  ChangedMonth: { value: Schema.String },
  ChangedSalary: { value: Schema.String },
  ChangedRate: { value: Schema.String },
  ChangedPayDate30: { value: Schema.String },
  ChangedPayDate15: { value: Schema.String },
  ToggledBaseExpense: { id: Schema.String, checked: Schema.Boolean },
  SubmittedForm: {},
  SucceededCreateMonth: { monthId: Schema.String },
  FailedCreateMonth: { error: BackendError }
})

export class CreateMonth extends Command.Service<CreateMonth>()("budget/CreateMonth", {
  args: {
    label: Schema.String,
    periodStart: Schema.String,
    salaryUsd: Schema.Number,
    exchangeRate: Schema.Number,
    rateDate: Schema.NullOr(Schema.String),
    payDate30: Schema.String,
    payDate15: Schema.String,
    excludeBaseIds: Schema.Array(Schema.String)
  },
  success: NewMonthMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => (input) =>
      backend.createMonthFromBase(input).pipe(
        Effect.match({
          onSuccess: (monthId) => NewMonthMessage.SucceededCreateMonth({ monthId }),
          onFailure: (error) => NewMonthMessage.FailedCreateMonth({ error })
        })
      )
    )
  )
}

const NewMonthModel = Schema.Struct({
  month: Schema.String, // "YYYY-MM"
  monthTouched: Schema.Boolean,
  salary: Schema.String,
  rate: Schema.String,
  payDate30: Schema.String,
  payDate15: Schema.String,
  datesTouched: Schema.Boolean,
  excluded: Schema.Array(Schema.String),
  submitted: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.NullOr(BackendError)
})
type NewMonthModel = typeof NewMonthModel.Type

const AppNavigation = Router.navigable(AppRoute)

interface Parsed {
  readonly salaryUsd: number | undefined
  readonly exchangeRate: number | undefined
  readonly monthOk: boolean
  readonly datesOk: boolean
}

const parse = (model: NewMonthModel): Parsed => {
  const salary = parseAmount(model.salary)
  const rate = parseAmount(model.rate)
  return {
    salaryUsd: salary !== undefined && salary > 0 ? salary : undefined,
    exchangeRate: rate !== undefined && rate > 0 ? rate : undefined,
    monthOk: /^\d{4}-\d{2}$/.test(model.month),
    datesOk: /^\d{4}-\d{2}-\d{2}$/.test(model.payDate30) && /^\d{4}-\d{2}-\d{2}$/.test(model.payDate15)
  }
}

const withMonth = (model: NewMonthModel, month: string, touched: boolean): NewMonthModel => ({
  ...model,
  month,
  monthTouched: touched,
  ...(model.datesTouched || !/^\d{4}-\d{2}$/.test(month) ? {} : defaultPayDates(month))
})

const NewMonthDef = Html.component({
  name: "NewMonthPage",
  model: NewMonthModel,
  message: NewMonthMessage,
  queries: {
    base: { query: ListBaseExpenses, args: () => ({}) },
    months: {
      query: ListMonths,
      args: () => ({}),
      onChange: (result: AsyncResult.AsyncResult<ReadonlyArray<MonthListItem>, BackendError>) =>
        AsyncResult.isSuccess(result)
          ? NewMonthMessage.LoadedMonths({ latest: result.value[0]?.periodStart ?? null })
          : undefined
    },
    comparison: {
      query: PreviewMonthComparison,
      debounce: "150 millis",
      args: ({ model }) =>
        /^\d{4}-\d{2}$/.test(model.month) ? { periodStart: `${model.month}-01`, excludeBaseIds: model.excluded } : undefined
    },
    preview: {
      query: PreviewSalary,
      debounce: "150 millis",
      args: ({ model }) => {
        const p = parse(model)
        return p.salaryUsd !== undefined && p.exchangeRate !== undefined
          ? { salaryUsd: p.salaryUsd, exchangeRate: p.exchangeRate }
          : undefined
      }
    }
  }
})

const FieldError = <M>(h: Html.H<M>, id: string, text: string | false) =>
  text !== false && h.span.class("field__error").attr("id", id).children(text)

const BaseChecklist = NewMonthDef.fragment((h, base: ReadonlyArray<BaseExpense>, excluded: ReadonlyArray<string>) =>
  h.div.class("checklist").attr("data-testid", "base-checklist").children(
    ...base.map((b) =>
      h.label.key(b.id).class("check").children(
        h.input.attr("type", "checkbox").attr("name", "base").attr("value", b.id)
          .checked(!excluded.includes(b.id))
          .on("change", ({ checked }) => NewMonthMessage.ToggledBaseExpense({ id: b.id, checked })),
        h.span.class("check__text").children(
          h.span.children(b.name),
          h.span.class("check__sub").children(`Pago ${b.periodSlot} · ${crc(b.defaultAmountCrc)}`)
        )
      )
    )
  ))

/**
 * Short "Contra el mes anterior": the chosen base expenses against the month before the chosen
 * one (month_comparison_preview), so the person sees what will differ before creating it.
 */
const ComparePreview = NewMonthDef.fragment((h, model: NewMonthModel) => {
  const months = h.queries.months
  const comparison = h.queries.comparison
  const periodStart = `${model.month}-01`
  const previous = AsyncResult.isSuccess(months) ? months.value.find((m) => m.periodStart < periodStart) : undefined
  return h.section.class("card").attr("aria-labelledby", "compare-title").attr("data-testid", "new-month-compare").children(
    h.h2.class("card__title").attr("id", "compare-title").children("Contra el mes anterior"),
    !AsyncResult.isSuccess(months) || !AsyncResult.isSuccess(comparison)
      ? h.span.class("small muted").children(
        AsyncResult.isFailure(comparison) ? "No se pudo comparar con el mes anterior." : "Comparando…"
      )
      : previous === undefined
      ? h.span.class("small muted").attr("data-testid", "new-month-compare-summary").children(
        "Es el primer mes: no hay mes anterior para comparar."
      )
      : h.div.class("stack stack--tight").children(
        h.span.class("small muted").attr("data-testid", "new-month-compare-summary").children(
          `Con los gastos base marcados, contra ${previous.label}: ${comparisonSummary(comparison.value)}.`
        ),
        comparison.value.length > 0 && ComparisonGroups(h, comparison.value, 4),
        h.span.class("small muted").children("Después de crearlo, cada cambio se ve en \"Contra el mes anterior\" del mes.")
      )
  )
})

export const NewMonthPageNoDeps = NewMonthDef.make({
  init: () => {
    const today = costaRicaDate(new Date())
    const month = suggestedMonth(null, today)
    return {
      month,
      monthTouched: false,
      salary: "",
      rate: "",
      ...defaultPayDates(month),
      datesTouched: false,
      excluded: [],
      submitted: false,
      submitting: false,
      error: null
    }
  },
  update: {
    LoadedMonths: ($, { latest }) =>
      $.model.monthTouched ? $.model : withMonth($.model, suggestedMonth(latest, costaRicaDate(new Date())), false),
    ChangedMonth: ($, { value }) => withMonth($.model, value, true),
    ChangedSalary: ($, { value }) => $.evolve({ salary: value }),
    ChangedRate: ($, { value }) => $.evolve({ rate: value }),
    ChangedPayDate30: ($, { value }) => $.evolve({ payDate30: value, datesTouched: true }),
    ChangedPayDate15: ($, { value }) => $.evolve({ payDate15: value, datesTouched: true }),
    ToggledBaseExpense: ($, { id, checked }) =>
      $.evolve({ excluded: (ids) => (checked ? ids.filter((x) => x !== id) : ids.includes(id) ? ids : [...ids, id]) }),
    SubmittedForm: ($) => {
      if ($.model.submitting) return $.model
      const p = parse($.model)
      if (p.salaryUsd === undefined || p.exchangeRate === undefined || !p.monthOk || !p.datesOk) {
        return $.evolve({ submitted: true })
      }
      const periodStart = `${$.model.month}-01`
      return $.evolve({ submitted: true, submitting: true, error: null }).run(
        CreateMonth.make({
          label: monthLabel(periodStart),
          periodStart,
          salaryUsd: p.salaryUsd,
          exchangeRate: p.exchangeRate,
          rateDate: costaRicaDate(new Date()),
          payDate30: $.model.payDate30,
          payDate15: $.model.payDate15,
          excludeBaseIds: $.model.excluded
        })
      )
    },
    SucceededCreateMonth: ($, { monthId }) =>
      $.evolve({ submitting: false }).run(AppNavigation.Month.replace({ params: { monthId } }).pipe(Command.asNoop)),
    FailedCreateMonth: ($, { error }) => $.evolve({ submitting: false, error })
  },
  head: () => [Head.title("Nuevo mes")],
  view: (h, model) => {
    const p = parse(model)
    const show = model.submitted
    const salaryError = show && p.salaryUsd === undefined && "Escriba el salario en dólares."
    const rateError = show && p.exchangeRate === undefined && "Escriba el tipo de cambio de compra del BAC."
    const monthError = show && !p.monthOk && "Elija el mes."
    const datesError = show && !p.datesOk && "Elija las dos fechas de pago."
    const label = p.monthOk ? monthLabel(`${model.month}-01`) : "Nuevo mes"
    const preview = h.queries.preview
    return Page(h, "Nuevo mes").children(
      PageHeader(h, { title: "Nuevo mes", eyebrow: label }).children(
        TextLink(h, AppRoute.Home.href()).children("Cancelar")
      ),
      h.form.attr("aria-label", "Nuevo mes").attr("novalidate", "").class("stack").on("submit", NewMonthMessage.SubmittedForm()).children(
          h.div.class("field").children(
            h.label.class("field__label").attr("for", "mes").children("Mes"),
            h.input.class("input").id("mes").attr("type", "month").attr("name", "mes").value(model.month)
              .attr("aria-invalid", monthError !== false ? "true" : undefined)
              .on("input", ({ value }) => NewMonthMessage.ChangedMonth({ value })),
            FieldError(h, "mes-error", monthError)
          ),
          h.div.class("grid-2").children(
            h.div.class("field").children(
              h.label.class("field__label").attr("for", "salario").children("Salario (USD)"),
              h.input.class("input").id("salario").attr("type", "text").attr("inputmode", "decimal")
                .attr("autocomplete", "off").attr("placeholder", "3975").value(model.salary)
                .attr("aria-invalid", salaryError !== false ? "true" : undefined)
                .attr("aria-describedby", salaryError !== false ? "salario-error" : undefined)
                .on("input", ({ value }) => NewMonthMessage.ChangedSalary({ value })),
              FieldError(h, "salario-error", salaryError)
            ),
            h.div.class("field").children(
              h.label.class("field__label").attr("for", "tc").children("Tipo de cambio BAC"),
              h.input.class("input").id("tc").attr("type", "text").attr("inputmode", "decimal")
                .attr("autocomplete", "off").attr("placeholder", "436").value(model.rate)
                .attr("aria-invalid", rateError !== false ? "true" : undefined)
                .attr("aria-describedby", rateError !== false ? "tc-error" : undefined)
                .on("input", ({ value }) => NewMonthMessage.ChangedRate({ value })),
              FieldError(h, "tc-error", rateError)
            )
          ),
          h.div.class("preview").attr("aria-live", "polite").children(
            h.span.class("preview__label").children("Salario en colones"),
            h.span.class("preview__value").attr("data-testid", "salary-preview").children(
              AsyncResult.isSuccess(preview) && !AsyncResult.isWaiting(preview) && p.salaryUsd !== undefined &&
                  p.exchangeRate !== undefined
                ? crc(preview.value)
                : AsyncResult.isWaiting(preview)
                ? "…"
                : "—"
            )
          ),
          h.div.class("grid-2").children(
            h.div.class("field").children(
              h.label.class("field__label").attr("for", "pago30").children("Pago del 30"),
              h.input.class("input").id("pago30").attr("type", "date").value(model.payDate30)
                .on("input", ({ value }) => NewMonthMessage.ChangedPayDate30({ value }))
            ),
            h.div.class("field").children(
              h.label.class("field__label").attr("for", "pago15").children("Pago del 15"),
              h.input.class("input").id("pago15").attr("type", "date").value(model.payDate15)
                .on("input", ({ value }) => NewMonthMessage.ChangedPayDate15({ value }))
            )
          ),
          FieldError(h, "fechas-error", datesError),
          h.section.class("split").attr("aria-labelledby", "base-title").children(
            h.div.class("card__grow").children(
              h.h2.class("section-title").attr("id", "base-title").children("Gastos base"),
              h.span.class("small muted").children("Quite los que no aplican este mes. Después puede agregar más."),
              h.a.class("text-link small-link").attr("href", AppRoute.BaseExpenses.href({ search: { mes: "nuevo" } }))
                .attr("data-testid", "base-link").children("Cambiar los gastos base")
            ),
            AsyncResult.match(h.queries.base, {
              onInitial: () => Loading(h),
              onFailure: () => Alert(h, "No se pudieron cargar los gastos base."),
              onSuccess: ({ value }) =>
                value.length === 0
                  ? h.p.class("muted").children("No hay gastos base todavía.")
                  : BaseChecklist(h, value, model.excluded)
            })
          ),
          ComparePreview(h, model),
          model.error !== null && Alert(h, errorText(model.error)),
          (salaryError !== false || rateError !== false || monthError !== false || datesError !== false) &&
            Alert(h, "Revise los campos marcados arriba."),
          p.monthOk && p.datesOk &&
            h.p.class("small muted center").children(
              `${label}: pagos el ${dayMonth(model.payDate30)} y el ${dayMonth(model.payDate15)}.`
            ),
          h.button.class("btn btn--primary btn--block").attr("type", "submit").disabled(model.submitting)
            .children(model.submitting ? "Creando…" : "Crear mes")
        )
    )
  }
})

export const NewMonthPage = NewMonthPageNoDeps.pipe(
  Component.provide([ListBaseExpenses.layer, ListMonths.layer, PreviewSalary.layer, PreviewMonthComparison.layer, CreateMonth.layer])
)
