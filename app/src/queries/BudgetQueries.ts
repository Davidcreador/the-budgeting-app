// Read queries over the Backend. Each one refetches by itself when budget data changes
// (reactivityKeys = BudgetKeys; both backends invalidate them after every write and on
// remote changes). A page lists the ones it shows in `queries` and provides their layers
// with Component.provide([...]); the Backend itself is provided once, in main.ts.
import {
  BackendError,
  BaseExpense,
  BaseImpact,
  BudgetKeys,
  ComparisonRow,
  Expense,
  ExtraIncome,
  HistoryEntry,
  MonthListItem,
  MonthView,
  User
} from "#domain/Budget"
import { Backend } from "#backend/Backend"
import { Query } from "@effect/ui"
import { Schema } from "effect"

/** Budget reads refresh on Reactivity invalidation; the age limit only covers missed realtime events. */
const BUDGET_STALE_TIME = "30 seconds"

export class ListMonths extends Query.Service<ListMonths>()("budget/ListMonths", {
  success: Schema.Array(MonthListItem),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listMonths))
}

export class GetMonthView extends Query.Service<GetMonthView>()("budget/GetMonthView", {
  args: { monthId: Schema.String },
  success: MonthView,
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId }) => backend.getMonthView(monthId))
  )
}

/** One expense (month_expenses row), deleted ones included (the screen says so). */
export class GetExpense extends Query.Service<GetExpense>()("budget/GetExpense", {
  args: { expenseId: Schema.String },
  success: Expense,
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ expenseId }) => backend.getExpense(expenseId))
  )
}

/** The month's extra income entries (not deleted). */
export class ListExtraIncome extends Query.Service<ListExtraIncome>()("budget/ListExtraIncome", {
  args: { monthId: Schema.String },
  success: Schema.Array(ExtraIncome),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId }) => backend.listExtraIncome(monthId))
  )
}

export class ListBaseExpenses extends Query.Service<ListBaseExpenses>()("budget/ListBaseExpenses", {
  success: Schema.Array(BaseExpense),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listBaseExpenses()))
}

export class PreviewSalary extends Query.Service<PreviewSalary>()("budget/PreviewSalary", {
  args: { salaryUsd: Schema.Number, exchangeRate: Schema.Number },
  success: Schema.Number,
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ salaryUsd, exchangeRate }) =>
      backend.previewSalaryCrc(salaryUsd, exchangeRate))
  )
}

export class GetMonthHistory extends Query.Service<GetMonthHistory>()("budget/GetMonthHistory", {
  args: { monthId: Schema.String },
  success: Schema.Array(HistoryEntry),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId }) => backend.getMonthHistory(monthId))
  )
}

export class GetMonthComparison extends Query.Service<GetMonthComparison>()("budget/GetMonthComparison", {
  args: { monthId: Schema.String },
  success: Schema.Array(ComparisonRow),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ monthId }) => backend.getMonthComparison(monthId))
  )
}

export class ListLocalUsers extends Query.Service<ListLocalUsers>()("budget/ListLocalUsers", {
  success: Schema.Array(User),
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.localUsers))
}

/** All base expenses, inactive ones included ("Gastos base" screen). */
export class ListAllBaseExpenses extends Query.Service<ListAllBaseExpenses>()("budget/ListAllBaseExpenses", {
  success: Schema.Array(BaseExpense),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => () => backend.listBaseExpenses({ includeInactive: true }))
  )
}

/** base_expense_impact: which linked expenses a change of this base expense would update. */
export class GetBaseExpenseImpact extends Query.Service<GetBaseExpenseImpact>()("budget/GetBaseExpenseImpact", {
  args: { baseId: Schema.String },
  success: Schema.Array(BaseImpact),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ baseId }) => backend.getBaseExpenseImpact(baseId))
  )
}

/** month_comparison_preview for "Nuevo mes" (the month does not exist yet). */
export class PreviewMonthComparison extends Query.Service<PreviewMonthComparison>()("budget/PreviewMonthComparison", {
  args: { periodStart: Schema.String, excludeBaseIds: Schema.Array(Schema.String) },
  success: Schema.Array(ComparisonRow),
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ periodStart, excludeBaseIds }) =>
      backend.previewMonthComparison(periodStart, excludeBaseIds))
  )
}

/** Whether the signed-in account has chosen a password (Supabase mode): offers "Crear contraseña". */
export class HasPassword extends Query.Service<HasPassword>()("auth/HasPassword", {
  /** Only keys the answer by person: the Backend answers for whoever is signed in. */
  args: { userId: Schema.String },
  success: Schema.Boolean,
  error: BackendError,
  staleTime: BUDGET_STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.hasPassword))
}
