// Read queries for "Súper". They refresh on the same Reactivity keys as the budget: both
// backends invalidate them after every write and when the other phone changes something.
import { Backend } from "#backend/Backend"
import { BackendError, BudgetKeys } from "#domain/Budget"
import { GroceryList, GroceryPastTrip, GroceryStore, GroceryPastTripDetail, GroceryTarget, GroceryTrip } from "#domain/Groceries"
import { Query } from "@effect/ui"
import { Schema } from "effect"

const STALE_TIME = "30 seconds"

/** The open shopping trip (created from the usual list when there is none). */
export class GetGroceryTrip extends Query.Service<GetGroceryTrip>()("groceries/GetGroceryTrip", {
  success: GroceryTrip,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.getGroceryTrip))
}

/** The usual list with its totals. */
export class GetGroceryList extends Query.Service<GetGroceryList>()("groceries/GetGroceryList", {
  success: GroceryList,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.getGroceryList))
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

/** The finished trips, the latest first. */
export class ListGroceryHistory extends Query.Service<ListGroceryHistory>()("groceries/ListGroceryHistory", {
  success: Schema.Array(GroceryPastTrip),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listGroceryHistory))
}

/** One finished trip with its lines. */
export class GetGroceryPastTrip extends Query.Service<GetGroceryPastTrip>()("groceries/GetGroceryPastTrip", {
  args: { tripId: Schema.String },
  success: GroceryPastTripDetail,
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => ({ tripId }) => backend.getGroceryPastTrip(tripId)))
}

/** The unpaid expenses a finished trip can be noted on. */
export class ListGroceryTargets extends Query.Service<ListGroceryTargets>()("groceries/ListGroceryTargets", {
  success: Schema.Array(GroceryTarget),
  error: BackendError,
  staleTime: STALE_TIME,
  reactivityKeys: () => BudgetKeys
}) {
  static readonly layer = this.toLayer(Backend.useSync((backend) => () => backend.listGroceryTargets))
}
