// "Súper": the supermarket list. Domain types shared by both backends and the UI.
// Totals (itemCount, totalEstimated, inCart, leftToBuy) come from the database views; the one
// exception is `applyPendingTicks`, used only while ticks made without signal wait to be sent.
import { Schema } from "effect"

/** A product of the usual list ("lista de siempre"). The price is for the whole line. */
export const GroceryItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  priceCrc: Schema.NullOr(Schema.Number),
  /** A short note on the product ("la de tapa azul"). */
  note: Schema.NullOr(Schema.String),
  active: Schema.Boolean,
  sortOrder: Schema.Number
})
export type GroceryItem = typeof GroceryItem.Type

/** The usual list with its totals (grocery_list_summary). */
export const GroceryList = Schema.Struct({
  items: Schema.Array(GroceryItem),
  itemCount: Schema.Number,
  totalEstimated: Schema.Number
})
export type GroceryList = typeof GroceryList.Type

/** A line of the trip's checklist (grocery_trip_list). `itemId` null = only this time. */
export const GroceryTripItem = Schema.Struct({
  id: Schema.String,
  tripId: Schema.String,
  itemId: Schema.NullOr(Schema.String),
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  priceCrc: Schema.NullOr(Schema.Number),
  note: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(Schema.String),
  checkedByName: Schema.NullOr(Schema.String),
  sortOrder: Schema.Number
})
export type GroceryTripItem = typeof GroceryTripItem.Type

/** The open shopping trip: totals from grocery_trip_summary, lines from grocery_trip_list. */
export const GroceryTrip = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.String,
  itemCount: Schema.Number,
  checkedCount: Schema.Number,
  totalEstimated: Schema.Number,
  inCart: Schema.Number,
  leftToBuy: Schema.Number,
  /** The trip's own note; a new trip starts with none. */
  note: Schema.NullOr(Schema.String),
  items: Schema.Array(GroceryTripItem),
  /** Ticks made without signal that have not reached the database yet. */
  pendingSync: Schema.Number
})
export type GroceryTrip = typeof GroceryTrip.Type

/** An unpaid expense a finished trip can be noted on (grocery_expense_targets). */
export const GroceryTarget = Schema.Struct({
  expenseId: Schema.String,
  monthLabel: Schema.String,
  name: Schema.String,
  amountCrc: Schema.Number,
  payDate: Schema.String,
  isFood: Schema.Boolean
})
export type GroceryTarget = typeof GroceryTarget.Type

export const GroceryProductInput = Schema.Struct({
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  priceCrc: Schema.NullOr(Schema.Number),
  note: Schema.NullOr(Schema.String)
})
export type GroceryProductInput = typeof GroceryProductInput.Type

/** Ticks waiting to be sent: trip item id -> in the cart or not. */
export type PendingTicks = Readonly<Record<string, boolean>>

/**
 * The trip as the person left it while offline: the waiting ticks applied on top of the last
 * copy from the database, with the counts and sums redone from the lines. Only used while
 * something is waiting; once sent, the database's own totals are shown again.
 */
export const applyPendingTicks = (trip: GroceryTrip, pending: PendingTicks, who: string | null, nowIso: string): GroceryTrip => {
  const waiting = Object.keys(pending).length
  if (waiting === 0) return trip
  const items = trip.items.map((item) => {
    const want = pending[item.id]
    if (want === undefined || want === (item.checkedAt !== null)) return item
    return want ? { ...item, checkedAt: nowIso, checkedByName: who } : { ...item, checkedAt: null, checkedByName: null }
  })
  const price = (list: ReadonlyArray<GroceryTripItem>) => list.reduce((n, i) => n + (i.priceCrc ?? 0), 0)
  const inCart = items.filter((i) => i.checkedAt !== null)
  return {
    ...trip,
    items,
    checkedCount: inCart.length,
    inCart: price(inCart),
    leftToBuy: price(items) - price(inCart),
    pendingSync: waiting
  }
}
