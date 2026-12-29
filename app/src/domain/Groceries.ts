// "Súper": the supermarket list. Domain types shared by both backends and the UI.
// Totals (itemCount, totalEstimated, inCart, leftToBuy) come from the database views; the one
// exception is `applyPendingTicks`, used only while ticks made without signal wait to be sent.
import { Schema } from "effect"
import { crc } from "#domain/Format"

/** A supermarket a product is bought at. `color` is a key of the app's palette ("blue", "amber", "rose"). */
export const GroceryStore = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
  active: Schema.Boolean
})
export type GroceryStore = typeof GroceryStore.Type

/** Where a product is bought: all three null = no supermarket chosen. */
const storeFields = {
  storeId: Schema.NullOr(Schema.String),
  storeName: Schema.NullOr(Schema.String),
  storeColor: Schema.NullOr(Schema.String)
}

/**
 * The estimate of one supermarket (grocery_list_by_store, grocery_trip_by_store); `storeId`
 * null is the lines without a supermarket. On the usual list nothing is in the cart.
 */
export const GroceryStoreTotal = Schema.Struct({
  ...storeFields,
  itemCount: Schema.Number,
  checkedCount: Schema.Number,
  totalEstimated: Schema.Number,
  inCart: Schema.Number,
  leftToBuy: Schema.Number
})
export type GroceryStoreTotal = typeof GroceryStoreTotal.Type

/**
 * A product of the usual list ("lista de siempre"). `unitPriceCrc` is what one costs;
 * `priceCrc` is the whole line (units x unit price), worked out by the database.
 */
export const GroceryItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  unitPriceCrc: Schema.NullOr(Schema.Number),
  priceCrc: Schema.NullOr(Schema.Number),
  /** A short note on the product ("la de tapa azul"). */
  note: Schema.NullOr(Schema.String),
  ...storeFields,
  active: Schema.Boolean,
  sortOrder: Schema.Number
})
export type GroceryItem = typeof GroceryItem.Type

/** The usual list with its totals (grocery_list_summary). */
export const GroceryList = Schema.Struct({
  items: Schema.Array(GroceryItem),
  itemCount: Schema.Number,
  totalEstimated: Schema.Number,
  /** The estimate per supermarket; adds up to `totalEstimated`. */
  stores: Schema.Array(GroceryStoreTotal)
})
export type GroceryList = typeof GroceryList.Type

/** A line of the trip's checklist (grocery_trip_list). `itemId` null = only this time. */
export const GroceryTripItem = Schema.Struct({
  id: Schema.String,
  tripId: Schema.String,
  itemId: Schema.NullOr(Schema.String),
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  unitPriceCrc: Schema.NullOr(Schema.Number),
  priceCrc: Schema.NullOr(Schema.Number),
  note: Schema.NullOr(Schema.String),
  ...storeFields,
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
  items: Schema.Array(GroceryTripItem),
  /** The estimate per supermarket; adds up to the trip's totals. */
  stores: Schema.Array(GroceryStoreTotal),
  /** Ticks made without signal that have not reached the database yet. */
  pendingSync: Schema.Number
})
export type GroceryTrip = typeof GroceryTrip.Type

/** A finished shopping trip with its totals (grocery_trip_history). */
export const GroceryPastTrip = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.String,
  finishedByName: Schema.NullOr(Schema.String),
  /** What was paid at the till, when it was noted. */
  paidCrc: Schema.NullOr(Schema.Number),
  /** The expense it was noted on, when there is one. */
  expenseName: Schema.NullOr(Schema.String),
  monthLabel: Schema.NullOr(Schema.String),
  itemCount: Schema.Number,
  checkedCount: Schema.Number,
  totalEstimated: Schema.Number,
  inCart: Schema.Number
})
export type GroceryPastTrip = typeof GroceryPastTrip.Type

/** A finished trip opened: its totals and its lines as they were left. */
export const GroceryPastTripDetail = Schema.Struct({
  trip: GroceryPastTrip,
  items: Schema.Array(GroceryTripItem),
  stores: Schema.Array(GroceryStoreTotal)
})
export type GroceryPastTripDetail = typeof GroceryPastTripDetail.Type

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

/** What the person types for a product: the price is for one unit, the database works out the line. */
export const GroceryProductInput = Schema.Struct({
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  unitPriceCrc: Schema.NullOr(Schema.Number),
  note: Schema.NullOr(Schema.String),
  /** The supermarket it is bought at (grocery_stores.id), null for none; left out = keep the one it has. */
  storeId: Schema.optional(Schema.NullOr(Schema.String))
})
export type GroceryProductInput = typeof GroceryProductInput.Type

/**
 * How many units a quantity means, the same rule as public.grocery_quantity_units: a quantity
 * that is just a number ("4", "1,5") is that many units; anything else ("3l", "2 kg",
 * "cartón de 30", nothing) is one thing to buy.
 */
export const quantityUnits = (quantity: string | null): number => {
  const text = (quantity ?? "").trim()
  return /^\d{1,6}([.,]\d{1,3})?$/.test(text) ? Number(text.replace(",", ".")) : 1
}

/**
 * The line's price for a form that has not been saved yet (units x unit price). Saved lines
 * show the database's own `priceCrc`.
 */
export const linePreview = (quantity: string | null, unitPriceCrc: number): number =>
  Math.round(unitPriceCrc * quantityUnits(quantity))

/** The unit price to edit: the saved one, or worked back from a line saved before unit prices. */
export const unitPriceOf = (
  p: { readonly quantity: string | null; readonly unitPriceCrc: number | null; readonly priceCrc: number | null }
): number | null => {
  if (p.unitPriceCrc !== null || p.priceCrc === null) return p.unitPriceCrc
  const units = quantityUnits(p.quantity)
  return units === 0 ? p.priceCrc : Math.round(p.priceCrc / units)
}

/** What a row shows under the name: "4 × ₡1.000" for several units with a price, else the quantity as typed. */
export const quantityText = (p: { readonly quantity: string | null; readonly unitPriceCrc: number | null }): string | null =>
  p.quantity !== null && p.unitPriceCrc !== null && quantityUnits(p.quantity) !== 1
    ? `${p.quantity} × ${crc(p.unitPriceCrc)}`
    : p.quantity

/** Whether the per-supermarket split says anything: at least one line has a supermarket. */
export const hasStores = (stores: ReadonlyArray<GroceryStoreTotal>): boolean => stores.some((s) => s.storeId !== null)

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
  const stores = trip.stores.map((store) => {
    const lines = items.filter((i) => i.storeId === store.storeId)
    const ticked = lines.filter((i) => i.checkedAt !== null)
    return { ...store, checkedCount: ticked.length, inCart: price(ticked), leftToBuy: price(lines) - price(ticked) }
  })
  return {
    ...trip,
    items,
    stores,
    checkedCount: inCart.length,
    inCart: price(inCart),
    leftToBuy: price(items) - price(inCart),
    pendingSync: waiting
  }
}
