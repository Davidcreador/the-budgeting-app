// Row mapping for the grocery tables and views (same JSON shape from PostgREST and to_jsonb).
import type {
  GroceryItem,
  GroceryList,
  GroceryPastTrip,
  GroceryProductInput,
  GroceryTarget,
  GroceryTrip,
  GroceryTripItem
} from "#domain/Groceries"
import type { Row } from "./rows.ts"

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v))
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const num = (v: unknown): number => Number(v ?? 0)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

export const toGroceryItem = (r: Row): GroceryItem => ({
  id: str(r.id),
  name: str(r.name),
  quantity: strOrNull(r.quantity),
  unitPriceCrc: numOrNull(r.unit_price_crc),
  priceCrc: numOrNull(r.price_crc),
  note: strOrNull(r.note),
  active: r.active === true,
  sortOrder: num(r.sort_order)
})

export const toGroceryList = (items: ReadonlyArray<Row>, summary: Row | undefined): GroceryList => ({
  items: items.map(toGroceryItem),
  itemCount: num(summary?.item_count),
  totalEstimated: num(summary?.total_estimated)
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
  checkedAt: strOrNull(r.checked_at),
  checkedByName: strOrNull(r.checked_by_name),
  sortOrder: num(r.sort_order)
})

export const toGroceryTrip = (summary: Row, items: ReadonlyArray<Row>): GroceryTrip => ({
  id: str(summary.trip_id),
  startedAt: str(summary.started_at),
  itemCount: num(summary.item_count),
  checkedCount: num(summary.checked_count),
  totalEstimated: num(summary.total_estimated),
  inCart: num(summary.in_cart),
  leftToBuy: num(summary.left_to_buy),
  items: items.map(toGroceryTripItem),
  pendingSync: 0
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
    note: note === "" ? null : note
  }
}
