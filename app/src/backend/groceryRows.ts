// Row mapping for the grocery tables and views (same JSON shape from PostgREST and to_jsonb).
import type {
  GroceryItem,
  GroceryList,
  GroceryPastTrip,
  GroceryProductInput,
  GroceryStore,
  GroceryStoreTotal,
  GroceryTarget,
  GroceryTrip,
  GroceryTripItem
} from "#domain/Groceries"
import type { Row } from "./rows.ts"

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v))
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const num = (v: unknown): number => Number(v ?? 0)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

const storeOf = (r: Row) => ({
  storeId: strOrNull(r.store_id),
  storeName: strOrNull(r.store_name),
  storeColor: strOrNull(r.store_color)
})

export const toGroceryStore = (r: Row): GroceryStore => ({
  id: str(r.id),
  name: str(r.name),
  color: str(r.color),
  active: r.active === true
})

/** A row of grocery_list_by_store or grocery_trip_by_store (the list has no cart columns). */
export const toGroceryStoreTotal = (r: Row): GroceryStoreTotal => ({
  ...storeOf(r),
  itemCount: num(r.item_count),
  checkedCount: num(r.checked_count),
  totalEstimated: num(r.total_estimated),
  inCart: num(r.in_cart),
  leftToBuy: r.left_to_buy === undefined ? num(r.total_estimated) : num(r.left_to_buy)
})

/** The supermarkets in their own order, the lines without one last. */
const storeTotals = (stores: ReadonlyArray<Row>): Array<GroceryStoreTotal> =>
  [...stores].sort((a, b) => num(a.sort_order) - num(b.sort_order)).map(toGroceryStoreTotal)

export const toGroceryItem = (r: Row): GroceryItem => ({
  id: str(r.id),
  name: str(r.name),
  quantity: strOrNull(r.quantity),
  unitPriceCrc: numOrNull(r.unit_price_crc),
  priceCrc: numOrNull(r.price_crc),
  note: strOrNull(r.note),
  ...storeOf(r),
  active: r.active === true,
  sortOrder: num(r.sort_order)
})

export const toGroceryList = (items: ReadonlyArray<Row>, summary: Row | undefined, stores: ReadonlyArray<Row>): GroceryList => ({
  items: items.map(toGroceryItem),
  itemCount: num(summary?.item_count),
  totalEstimated: num(summary?.total_estimated),
  stores: storeTotals(stores)
})

export const toGroceryTripItem = (r: Row): GroceryTripItem => ({
  id: str(r.id),
  tripId: str(r.trip_id),
  itemId: strOrNull(r.item_id),
  name: str(r.name),
  quantity: strOrNull(r.quantity),
  unitPriceCrc: numOrNull(r.unit_price_crc),
  priceCrc: numOrNull(r.price_crc),
  note: strOrNull(r.note),
  ...storeOf(r),
  checkedAt: strOrNull(r.checked_at),
  checkedByName: strOrNull(r.checked_by_name),
  sortOrder: num(r.sort_order)
})

export const toGroceryTrip = (summary: Row, items: ReadonlyArray<Row>, stores: ReadonlyArray<Row>): GroceryTrip => ({
  id: str(summary.trip_id),
  startedAt: str(summary.started_at),
  itemCount: num(summary.item_count),
  checkedCount: num(summary.checked_count),
  totalEstimated: num(summary.total_estimated),
  inCart: num(summary.in_cart),
  leftToBuy: num(summary.left_to_buy),
  items: items.map(toGroceryTripItem),
  stores: storeTotals(stores),
  pendingSync: 0
})

export const toGroceryPastTripDetail = (trip: Row, items: ReadonlyArray<Row>, stores: ReadonlyArray<Row>) => ({
  trip: toGroceryPastTrip(trip),
  items: items.map(toGroceryTripItem),
  stores: storeTotals(stores)
})

export const toGroceryPastTrip = (r: Row): GroceryPastTrip => ({
  id: str(r.trip_id),
  startedAt: str(r.started_at),
  finishedAt: str(r.finished_at),
  finishedByName: strOrNull(r.finished_by_name),
  paidCrc: numOrNull(r.paid_crc),
  expenseName: strOrNull(r.expense_name),
  monthLabel: strOrNull(r.month_label),
  itemCount: num(r.item_count),
  checkedCount: num(r.checked_count),
  totalEstimated: num(r.total_estimated),
  inCart: num(r.in_cart)
})

export const toGroceryTarget = (r: Row): GroceryTarget => ({
  expenseId: str(r.expense_id),
  monthLabel: str(r.month_label),
  name: str(r.name),
  amountCrc: num(r.amount_crc),
  payDate: str(r.pay_date),
  isFood: r.is_food === true
})

/**
 * Columns of a product as typed: the name trimmed, an empty quantity or note as null. Only the
 * unit price is written; the database derives price_crc (the line) from it.
 */
export const groceryColumns = (input: GroceryProductInput): Record<string, unknown> => {
  const quantity = (input.quantity ?? "").trim()
  const note = (input.note ?? "").trim()
  return {
    name: input.name.trim(),
    quantity: quantity === "" ? null : quantity,
    unit_price_crc: input.unitPriceCrc,
    note: note === "" ? null : note,
    ...(input.storeId === undefined ? {} : { store_id: input.storeId })
  }
}
