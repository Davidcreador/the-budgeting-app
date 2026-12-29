// Read queries for "Súper". They refresh on the same Reactivity keys as the budget: both
// backends invalidate them after every write and when the other phone changes something.
import { Backend } from "#backend/Backend"
import { BackendError, BudgetKeys } from "#domain/Budget"
import {
  ExpenseLists,
  FinishTarget,
  GroceryStore,
  ListState,
  PayPeriodChoice,
  ProductSuggestion,
  ShoppingList,
  ShoppingListDetail,
  ShoppingOverview,
  UsualList
} from "#domain/Groceries"
import { Query } from "@effect/ui"
import { Schema } from "effect"

const STALE_TIME = "30 seconds"

/** The open lists, and the finished / deleted / usual ones at a glance. */
export class GetShoppingOverview extends Query.Service<GetShoppingOverview>()("groceries/GetShoppingOverview", {
  success: ShoppingOverview,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.getShoppingOverview))
}

/** The lists of one state, the latest first. */
export class ListShoppingLists extends Query.Service<ListShoppingLists>()("groceries/ListShoppingLists", {
  args: { state: ListState },
  success: Schema.Array(ShoppingList),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ state }) => backend.listShoppingLists(state)))
}

/** The lists attached to a month's pay splits (Mes screen). */
export class ListMonthShoppingLists extends Query.Service<ListMonthShoppingLists>()("groceries/ListMonthShoppingLists", {
  args: { monthId: Schema.String },
  success: Schema.Array(ShoppingList),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ monthId }) => backend.listMonthShoppingLists(monthId)))
}

/** One list with its lines. */
export class GetShoppingList extends Query.Service<GetShoppingList>()("groceries/GetShoppingList", {
  args: { listId: Schema.String },
  success: ShoppingListDetail,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ listId }) => backend.getShoppingList(listId)))
}

/** The pay splits a list can be attached to. */
export class ListPayPeriodChoices extends Query.Service<ListPayPeriodChoices>()("groceries/ListPayPeriodChoices", {
  success: Schema.Array(PayPeriodChoice),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listPayPeriodChoices))
}

/** Known products that match what is being typed and are not on the list yet. */
export class SuggestProducts extends Query.Service<SuggestProducts>()("groceries/SuggestProducts", {
  args: { listId: Schema.String, query: Schema.String },
  success: Schema.Array(ProductSuggestion),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ listId, query }) => backend.suggestProducts(listId, query)))
}

/** The expenses a list can be noted on when it finishes, and what each would carry with `paidCrc`. */
export class ListFinishTargets extends Query.Service<ListFinishTargets>()("groceries/ListFinishTargets", {
  args: { listId: Schema.String, paidCrc: Schema.NullOr(Schema.Number) },
  success: Schema.Array(FinishTarget),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ listId, paidCrc }) => backend.listFinishTargets(listId, paidCrc)))
}

/** The lists noted on an expense, and the part of its real amount put by hand. */
export class GetExpenseLists extends Query.Service<GetExpenseLists>()("groceries/GetExpenseLists", {
  args: { expenseId: Schema.String },
  success: ExpenseLists,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ expenseId }) => backend.getExpenseLists(expenseId)))
}

/** The usual list ("la lista de siempre") with its totals. */
export class GetUsualList extends Query.Service<GetUsualList>()("groceries/GetUsualList", {
  success: UsualList,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.getUsualList))
}

/** The supermarkets a product can be bought at. */
export class ListGroceryStores extends Query.Service<ListGroceryStores>()("groceries/ListGroceryStores", {
  success: Schema.Array(GroceryStore),
  error: BackendError,
  staleTime: "5 minutes",
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listGroceryStores))
}
