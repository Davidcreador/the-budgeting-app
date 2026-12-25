// Domain types shared by both backends and the UI. camelCase versions of the database rows;
// the row -> domain mapping lives in src/backend/rows.ts. Totals are never computed here:
// every number below that is a total comes from a database view or function.
import { Query } from "@effect/ui"
import { Schema } from "effect"

/** ISO date "YYYY-MM-DD". */
export const IsoDate = Schema.String
/** ISO timestamp. */
export const Timestamp = Schema.String

export const Slot = Schema.Literals([30, 15])
export type Slot = typeof Slot.Type

export const FundedBy = Schema.Literals(["salary", "extra"])
export type FundedBy = typeof FundedBy.Type

export const User = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.NullOr(Schema.String)
})
export type User = typeof User.Type

export const MonthListItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  periodStart: IsoDate,
  closedAt: Schema.NullOr(Timestamp),
  /** "Quedarían" of that month (month_summary.remaining). */
  remaining: Schema.Number
})
export type MonthListItem = typeof MonthListItem.Type

/** month_summary + the month's own columns the screen shows. */
export const MonthSummary = Schema.Struct({
  monthId: Schema.String,
  label: Schema.String,
  periodStart: IsoDate,
  salaryUsd: Schema.Number,
  exchangeRate: Schema.Number,
  rateDate: Schema.NullOr(IsoDate),
  actualRate: Schema.NullOr(Schema.Number),
  actualRateDate: Schema.NullOr(IsoDate),
  subsUsd: Schema.NullOr(Schema.Number),
  closedAt: Schema.NullOr(Timestamp),
  closedByName: Schema.NullOr(Schema.String),
  salaryCrcPlanned: Schema.Number,
  salaryCrcActual: Schema.NullOr(Schema.Number),
  /** Salary in colones that `remaining` used (real rate once set). */
  salaryCrc: Schema.Number,
  totalExpensesSalary: Schema.Number,
  /** "Quedarían". */
  remaining: Schema.Number,
  remainingRateSource: Schema.Literals(["planned", "actual"]),
  remainingRate: Schema.Number
})
export type MonthSummary = typeof MonthSummary.Type

/** pay_period_summary. */
export const PayPeriod = Schema.Struct({
  id: Schema.String,
  monthId: Schema.String,
  slot: Slot,
  payDate: IsoDate,
  sortOrder: Schema.Number,
  totalPlanned: Schema.Number,
  totalPlannedSalary: Schema.Number,
  totalPaid: Schema.Number,
  leftToPay: Schema.Number,
  expenseCount: Schema.Number,
  paidCount: Schema.Number
})
export type PayPeriod = typeof PayPeriod.Type

/** month_expenses. */
export const Expense = Schema.Struct({
  id: Schema.String,
  monthId: Schema.String,
  payPeriodId: Schema.String,
  slot: Slot,
  payDate: IsoDate,
  name: Schema.String,
  amountCrc: Schema.Number,
  actualAmountCrc: Schema.NullOr(Schema.Number),
  paidAt: Schema.NullOr(Timestamp),
  fundedBy: FundedBy,
  baseExpenseId: Schema.NullOr(Schema.String),
  baseSynced: Schema.Boolean,
  note: Schema.NullOr(Schema.String),
  sortOrder: Schema.Number,
  deletedAt: Schema.NullOr(Timestamp),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** Planned amount before the latest amount change (shown crossed out). */
  previousAmountCrc: Schema.NullOr(Schema.Number)
})
export type Expense = typeof Expense.Type

/** extra_balance. */
export const ExtraBalance = Schema.Struct({
  monthId: Schema.String,
  carriedIn: Schema.Number,
  received: Schema.Number,
  used: Schema.Number,
  available: Schema.Number
})
export type ExtraBalance = typeof ExtraBalance.Type

export const ExtraIncome = Schema.Struct({
  id: Schema.String,
  monthId: Schema.String,
  name: Schema.String,
  amountCrc: Schema.Number,
  receivedOn: Schema.NullOr(IsoDate),
  note: Schema.NullOr(Schema.String),
  deletedAt: Schema.NullOr(Timestamp),
  createdAt: Timestamp
})
export type ExtraIncome = typeof ExtraIncome.Type

export const BaseExpense = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  defaultAmountCrc: Schema.Number,
  periodSlot: Slot,
  active: Schema.Boolean,
  sortOrder: Schema.Number,
  note: Schema.NullOr(Schema.String)
})
export type BaseExpense = typeof BaseExpense.Type

export const ChangeAction = Schema.Literals(["created", "updated", "deleted", "restored"])
export type ChangeAction = typeof ChangeAction.Type

export const ChangedField = Schema.Struct({
  field: Schema.String,
  before: Schema.Unknown,
  after: Schema.Unknown
})
export type ChangedField = typeof ChangedField.Type

/** change_history / month_history. */
export const HistoryEntry = Schema.Struct({
  id: Schema.Number,
  monthId: Schema.NullOr(Schema.String),
  tableName: Schema.String,
  action: ChangeAction,
  rowId: Schema.String,
  rowName: Schema.NullOr(Schema.String),
  fields: Schema.Array(ChangedField),
  changedBy: Schema.NullOr(Schema.String),
  changedByName: Schema.NullOr(Schema.String),
  changedAt: Timestamp,
  undoOf: Schema.NullOr(Schema.Number),
  undoneBy: Schema.NullOr(Schema.Number),
  /** The transaction that wrote it: one operation (e.g. "Mes creado") = one txId. Null for old rows. */
  txId: Schema.NullOr(Schema.Number),
  /** For an expense update made by editing a base expense: that base_expenses change. */
  baseChangeId: Schema.NullOr(Schema.Number),
  /** The row's planned amount and split as recorded by this change (after, or before for a delete). */
  rowAmountCrc: Schema.NullOr(Schema.Number),
  rowPayPeriodId: Schema.NullOr(Schema.String),
  /**
   * Shown in the Historial's default "Todo" view. False only for a note change that touched its
   * colour and nothing else (still under "Notas" and in the note's own history).
   */
  inOverview: Schema.Boolean
})
export type HistoryEntry = typeof HistoryEntry.Type

/** For the "Historial del mes" link card. Count and last change: what the default "Todo" view lists (in_overview). */
export const HistorySummary = Schema.Struct({
  count: Schema.Number,
  lastChangedAt: Schema.NullOr(Timestamp),
  lastChangedByName: Schema.NullOr(Schema.String),
  /** Deleted expenses + deleted extra income + deleted notes of the month (the "Eliminados (n)" link). */
  deletedCount: Schema.Number
})
export type HistorySummary = typeof HistorySummary.Type

/** month_comparison. */
export const ComparisonRow = Schema.Struct({
  change: Schema.Literals(["added", "removed", "changed"]),
  baseExpenseId: Schema.NullOr(Schema.String),
  name: Schema.String,
  slot: Slot,
  previousAmountCrc: Schema.NullOr(Schema.Number),
  currentAmountCrc: Schema.NullOr(Schema.Number),
  differenceCrc: Schema.Number
})
export type ComparisonRow = typeof ComparisonRow.Type

/** Everything the "Mes" screen shows, read in one go. */
export const MonthView = Schema.Struct({
  summary: MonthSummary,
  payPeriods: Schema.Array(PayPeriod),
  expenses: Schema.Array(Expense),
  extra: ExtraBalance,
  history: HistorySummary
})
export type MonthView = typeof MonthView.Type

// ---- write inputs ----

export const NewMonthInput = Schema.Struct({
  label: Schema.String,
  periodStart: IsoDate,
  salaryUsd: Schema.Number,
  exchangeRate: Schema.Number,
  rateDate: Schema.NullOr(IsoDate),
  payDate30: IsoDate,
  payDate15: IsoDate,
  excludeBaseIds: Schema.Array(Schema.String)
})
export type NewMonthInput = typeof NewMonthInput.Type

export const MonthPatch = Schema.Struct({
  label: Schema.optionalKey(Schema.String),
  salaryUsd: Schema.optionalKey(Schema.Number),
  exchangeRate: Schema.optionalKey(Schema.Number),
  rateDate: Schema.optionalKey(Schema.NullOr(IsoDate)),
  actualRate: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  actualRateDate: Schema.optionalKey(Schema.NullOr(IsoDate)),
  subsUsd: Schema.optionalKey(Schema.NullOr(Schema.Number))
})
export type MonthPatch = typeof MonthPatch.Type

export const NewExpenseInput = Schema.Struct({
  payPeriodId: Schema.String,
  name: Schema.String,
  amountCrc: Schema.Number,
  fundedBy: FundedBy,
  note: Schema.NullOr(Schema.String),
  /** "Repetir cada mes": also creates a base expense. */
  repeatMonthly: Schema.Boolean
})
export type NewExpenseInput = typeof NewExpenseInput.Type

export const ExpensePatch = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  amountCrc: Schema.optionalKey(Schema.Number),
  fundedBy: Schema.optionalKey(FundedBy),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  payPeriodId: Schema.optionalKey(Schema.String),
  sortOrder: Schema.optionalKey(Schema.Number)
})
export type ExpensePatch = typeof ExpensePatch.Type

/**
 * "Editar gasto" saves everything in ONE update: the fields of ExpensePatch plus the paid
 * state and the real amount. `paid: false` clears the real amount (database rule).
 */
export const ExpenseEdit = Schema.Struct({
  ...ExpensePatch.fields,
  paid: Schema.optionalKey(Schema.Boolean),
  /** Real amount (null = same as planned). Ignored when `paid` is false. */
  actualAmountCrc: Schema.optionalKey(Schema.NullOr(Schema.Number))
})
export type ExpenseEdit = typeof ExpenseEdit.Type

/** "Editar mes": the month header and both pay dates, saved together (update_month_details). */
export const MonthDetailsInput = Schema.Struct({
  label: Schema.String,
  /** First day of the budget month. Refused when another month already has it. */
  periodStart: IsoDate,
  salaryUsd: Schema.Number,
  exchangeRate: Schema.Number,
  rateDate: Schema.NullOr(IsoDate),
  /** Informational only, never in totals. */
  subsUsd: Schema.NullOr(Schema.Number),
  payDate30: IsoDate,
  payDate15: IsoDate
})
export type MonthDetailsInput = typeof MonthDetailsInput.Type

export const NewExtraIncomeInput = Schema.Struct({
  monthId: Schema.String,
  name: Schema.String,
  amountCrc: Schema.Number,
  receivedOn: Schema.NullOr(IsoDate),
  note: Schema.NullOr(Schema.String)
})
export type NewExtraIncomeInput = typeof NewExtraIncomeInput.Type

export const ExtraIncomePatch = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  amountCrc: Schema.optionalKey(Schema.Number),
  receivedOn: Schema.optionalKey(Schema.NullOr(IsoDate)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export type ExtraIncomePatch = typeof ExtraIncomePatch.Type

export const NewBaseExpenseInput = Schema.Struct({
  name: Schema.String,
  defaultAmountCrc: Schema.Number,
  periodSlot: Slot,
  note: Schema.NullOr(Schema.String)
})
export type NewBaseExpenseInput = typeof NewBaseExpenseInput.Type

/** "Gastos base" edit form: saved with update_base_expense (one write, propagation included). */
export const BaseExpenseInput = Schema.Struct({
  name: Schema.String,
  defaultAmountCrc: Schema.Number,
  periodSlot: Slot,
  note: Schema.NullOr(Schema.String)
})
export type BaseExpenseInput = typeof BaseExpenseInput.Type

/** update_base_expense: how many expenses one base expense edit updated in each month. */
export const BaseUpdateCount = Schema.Struct({
  monthId: Schema.String,
  label: Schema.String,
  periodStart: IsoDate,
  updatedCount: Schema.Number
})
export type BaseUpdateCount = typeof BaseUpdateCount.Type

/** base_expense_impact: a linked expense in the current/later months and what a base change does to it. */
export const BaseImpact = Schema.Struct({
  expenseId: Schema.String,
  monthId: Schema.String,
  label: Schema.String,
  periodStart: IsoDate,
  status: Schema.Literals(["follows", "paid", "hand_edited", "closed"])
})
export type BaseImpact = typeof BaseImpact.Type

export const BaseExpensePatch = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  defaultAmountCrc: Schema.optionalKey(Schema.Number),
  periodSlot: Schema.optionalKey(Slot),
  active: Schema.optionalKey(Schema.Boolean),
  sortOrder: Schema.optionalKey(Schema.Number),
  note: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export type BaseExpensePatch = typeof BaseExpensePatch.Type

// ---- errors ----

export const BackendErrorReason = Schema.Literals([
  "closed",        // the month is closed
  "conflict",      // undo would clobber a newer change / already in that state
  "not_found",
  "not_allowed",   // RLS / privileges / not a household member
  "invalid",       // a rule or constraint rejected the values
  "unsupported",   // not available in this backend / mode
  "auth",          // not signed in, bad code, ...
  "expired",       // sign-in code or link expired / already used
  "rate_limited",  // too many sign-in emails / attempts; try again later
  "offline",       // read-only: no connection, showing the last loaded data; nothing was written
  "network",
  "unavailable",   // the assistant is not set up here (no API key, demo mode)
  "limit",         // the assistant's monthly spending cap was reached
  "unknown"
])
export type BackendErrorReason = typeof BackendErrorReason.Type

export class BackendError extends Schema.TaggedError<BackendError>()("BackendError", {
  reason: BackendErrorReason,
  message: Schema.String
}) {}

// ---- query invalidation ----

/**
 * Every query of budget data declares `reactivityKeys: () => BudgetKeys`. Both backends
 * invalidate these keys after each write and when another device/tab changes data, so
 * screens refresh without any component asking.
 */
export const BudgetKeys = ["budget"] as const

/** Tag for Command `invalidates`, for queries that prefer tags. */
export const BudgetTag = Query.Tag("budget")
