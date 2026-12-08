// Row mapping shared by both backends. Both read rows as JSON in Postgres' own JSON
// encoding (PostgREST for Supabase, to_jsonb(...) for LocalBackend), so one mapper works
// for both: snake_case keys, numerics as JSON numbers, dates as "YYYY-MM-DD",
// timestamps as ISO strings.
import {
  BackendError,
  type BackendErrorReason,
  type BaseExpense,
  type BaseImpact,
  type BaseUpdateCount,
  type ComparisonRow,
  type Expense,
  type ExpenseEdit,
  type ExtraBalance,
  type ExtraIncome,
  type HistoryEntry,
  type MonthListItem,
  type MonthSummary,
  type PayPeriod,
  type Slot
} from "#domain/Budget"

export type Row = Readonly<Record<string, unknown>>

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v))
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const num = (v: unknown): number => Number(v ?? 0)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const slot = (v: unknown): Slot => (Number(v) === 15 ? 15 : 30)

export const toMonthListItem = (r: Row): MonthListItem => ({
  id: str(r.id),
  label: str(r.label),
  periodStart: str(r.period_start),
  closedAt: strOrNull(r.closed_at),
  remaining: num(r.remaining)
})

/** A month_summary row joined with months (rate_date, actual_rate_date) and the closer's name. (Its `note` column is
 * deprecated: month notes are rows of `notes`, see noteRows.ts.) */
export const toMonthSummary = (r: Row): MonthSummary => ({
  monthId: str(r.month_id),
  label: str(r.label),
  periodStart: str(r.period_start),
  salaryUsd: num(r.salary_usd),
  exchangeRate: num(r.exchange_rate),
  rateDate: strOrNull(r.rate_date),
  actualRate: numOrNull(r.actual_rate),
  actualRateDate: strOrNull(r.actual_rate_date),
  subsUsd: numOrNull(r.subs_usd),
  closedAt: strOrNull(r.closed_at),
  closedByName: strOrNull(r.closed_by_name),
  salaryCrcPlanned: num(r.salary_crc_planned),
  salaryCrcActual: numOrNull(r.salary_crc_actual),
  salaryCrc: num(r.salary_crc),
  totalExpensesSalary: num(r.total_expenses_salary),
  remaining: num(r.remaining),
  remainingRateSource: r.remaining_rate_source === "actual" ? "actual" : "planned",
  remainingRate: num(r.remaining_rate)
})

export const toPayPeriod = (r: Row): PayPeriod => ({
  id: str(r.pay_period_id),
  monthId: str(r.month_id),
  slot: slot(r.slot),
  payDate: str(r.pay_date),
  sortOrder: num(r.sort_order),
  totalPlanned: num(r.total_planned),
  totalPlannedSalary: num(r.total_planned_salary),
  totalPaid: num(r.total_paid),
  leftToPay: num(r.left_to_pay),
  expenseCount: num(r.expense_count),
  paidCount: num(r.paid_count)
})

export const toExpense = (r: Row): Expense => ({
  id: str(r.id),
  monthId: str(r.month_id),
  payPeriodId: str(r.pay_period_id),
  slot: slot(r.slot),
  payDate: str(r.pay_date),
  name: str(r.name),
  amountCrc: num(r.amount_crc),
  actualAmountCrc: numOrNull(r.actual_amount_crc),
  paidAt: strOrNull(r.paid_at),
  fundedBy: r.funded_by === "extra" ? "extra" : "salary",
  baseExpenseId: strOrNull(r.base_expense_id),
  baseSynced: r.base_synced === true,
  note: strOrNull(r.note),
  sortOrder: num(r.sort_order),
  deletedAt: strOrNull(r.deleted_at),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  previousAmountCrc: numOrNull(r.previous_amount_crc)
})

export const toExtraBalance = (r: Row): ExtraBalance => ({
  monthId: str(r.month_id),
  carriedIn: num(r.carried_in),
  received: num(r.received),
  used: num(r.used),
  available: num(r.available)
})

export const toExtraIncome = (r: Row): ExtraIncome => ({
  id: str(r.id),
  monthId: str(r.month_id),
  name: str(r.name),
  amountCrc: num(r.amount_crc),
  receivedOn: strOrNull(r.received_on),
  note: strOrNull(r.note),
  deletedAt: strOrNull(r.deleted_at),
  createdAt: str(r.created_at)
})

export const toBaseExpense = (r: Row): BaseExpense => ({
  id: str(r.id),
  name: str(r.name),
  defaultAmountCrc: num(r.default_amount_crc),
  periodSlot: slot(r.period_slot),
  active: r.active === true,
  sortOrder: num(r.sort_order),
  note: strOrNull(r.note)
})

export const toHistoryEntry = (r: Row): HistoryEntry => ({
  id: num(r.id),
  monthId: strOrNull(r.month_id),
  tableName: str(r.table_name),
  action: (["created", "updated", "deleted", "restored"] as const).find((a) => a === r.action) ?? "updated",
  rowId: str(r.row_id),
  rowName: strOrNull(r.row_name),
  fields: Array.isArray(r.fields)
    ? (r.fields as ReadonlyArray<Row>).map((f) => ({ field: str(f.field), before: f.before ?? null, after: f.after ?? null }))
    : [],
  changedBy: strOrNull(r.changed_by),
  changedByName: strOrNull(r.changed_by_name),
  changedAt: str(r.changed_at),
  undoOf: numOrNull(r.undo_of),
  undoneBy: numOrNull(r.undone_by),
  txId: numOrNull(r.tx_id),
  baseChangeId: numOrNull(r.base_change_id),
  rowAmountCrc: numOrNull(r.row_amount_crc),
  rowPayPeriodId: strOrNull(r.row_pay_period_id),
  // Missing in a copy saved before the column existed (offline cache): shown, as before.
  inOverview: r.in_overview !== false
})

export const toBaseUpdateCount = (r: Row): BaseUpdateCount => ({
  monthId: str(r.month_id),
  label: str(r.label),
  periodStart: str(r.period_start),
  updatedCount: num(r.updated_count)
})

export const toBaseImpact = (r: Row): BaseImpact => ({
  expenseId: str(r.expense_id),
  monthId: str(r.month_id),
  label: str(r.label),
  periodStart: str(r.period_start),
  status: r.status === "paid" ? "paid" : r.status === "hand_edited" ? "hand_edited" : r.status === "closed" ? "closed" : "follows"
})

export const toComparisonRow = (r: Row): ComparisonRow => ({
  change: r.change === "removed" ? "removed" : r.change === "changed" ? "changed" : "added",
  baseExpenseId: strOrNull(r.base_expense_id),
  name: str(r.name),
  slot: slot(r.slot),
  previousAmountCrc: numOrNull(r.previous_amount_crc),
  currentAmountCrc: numOrNull(r.current_amount_crc),
  differenceCrc: num(r.difference_crc)
})

// ---- patches: domain camelCase -> column names ----

const COLUMNS: Readonly<Record<string, string>> = {
  label: "label",
  salaryUsd: "salary_usd",
  exchangeRate: "exchange_rate",
  rateDate: "rate_date",
  actualRate: "actual_rate",
  actualRateDate: "actual_rate_date",
  subsUsd: "subs_usd",
  note: "note",
  name: "name",
  amountCrc: "amount_crc",
  fundedBy: "funded_by",
  payPeriodId: "pay_period_id",
  sortOrder: "sort_order",
  receivedOn: "received_on",
  defaultAmountCrc: "default_amount_crc",
  periodSlot: "period_slot",
  active: "active"
}

/** { amountCrc: 5 } -> { amount_crc: 5 }. Unknown keys are rejected so a typo cannot write nothing silently. */
export const toColumns = (patch: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const column = COLUMNS[key]
    if (column === undefined) throw new Error(`unknown field ${key}`)
    out[column] = value
  }
  return out
}

/**
 * The columns of the single UPDATE behind Backend.saveExpense, given the current row.
 * Only fields that differ from the current row are written, so history shows real changes.
 *   - paid false -> true: paid_at = now (and the real amount, if any)
 *   - paid true -> false: paid_at = null; the database clears the real amount itself
 *   - still paid: only the real amount, if it changed
 */
export const expenseEditColumns = (current: Expense, edit: ExpenseEdit, nowIso: string): Record<string, unknown> => {
  const { paid, actualAmountCrc, ...patch } = edit
  const changed: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined && (current as unknown as Record<string, unknown>)[key] !== value) changed[key] = value
  }
  const columns = toColumns(changed)
  const wasPaid = current.paidAt !== null
  const willBePaid = paid ?? wasPaid
  if (willBePaid && !wasPaid) columns.paid_at = nowIso
  if (!willBePaid && wasPaid) columns.paid_at = null
  if (willBePaid && actualAmountCrc !== undefined && actualAmountCrc !== current.actualAmountCrc) {
    columns.actual_amount_crc = actualAmountCrc
  }
  return columns
}

// ---- errors ----

/** Maps a Postgres / PostgREST error (SQLSTATE code + message) to a BackendError. */
export const toBackendError = (cause: unknown): BackendError => {
  if (cause instanceof BackendError) return cause
  const e = (cause ?? {}) as { readonly code?: unknown; readonly message?: unknown }
  const code = typeof e.code === "string" ? e.code : ""
  const message = typeof e.message === "string" ? e.message : String(cause)
  const reason: BackendErrorReason =
    /is closed/.test(message) ? "closed"
    : code === "40001" ? "conflict"
    : code === "P0002" || code === "PGRST116" ? "not_found"
    : code === "42501" || /row-level security|permission denied/.test(message) ? "not_allowed"
    : code === "0A000" ? "unsupported"
    : code.startsWith("23") || code.startsWith("22") || code === "P0001" ? "invalid"
    : /fetch|network|Failed to fetch/i.test(message) ? "network"
    : "unknown"
  return new BackendError({ reason, message })
}
