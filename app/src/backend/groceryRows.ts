// Row mapping for the grocery tables and views (same JSON shape from PostgREST and to_jsonb).
import type {
  ExpenseLists,
  FinishInput,
  FinishTarget,
  GroceryStore,
  NewShoppingList,
  PayPeriodChoice,
  ProductInput,
  ProductSuggestion,
  ShoppingLine,
  ShoppingList,
  ShoppingListDetail,
  ShoppingOverview,
  StoreSpending,
  StoreTotal,
  UsualList,
  UsualProduct
} from "#domain/Groceries"
import type { Row } from "./rows.ts"

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v))
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const num = (v: unknown): number => Number(v ?? 0)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const slot = (v: unknown): 30 | 15 => (Number(v) === 15 ? 15 : 30)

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

/** A row of grocery_list_by_store or grocery_trip_by_store (the usual list has no cart columns). */
export const toStoreTotal = (r: Row): StoreTotal => ({
  ...storeOf(r),
  itemCount: num(r.item_count),
  checkedCount: num(r.checked_count),
  totalEstimated: num(r.total_estimated),
  inCart: num(r.in_cart),
  leftToBuy: r.left_to_buy === undefined ? num(r.total_estimated) : num(r.left_to_buy),
  paidCrc: r.paid_crc === undefined || r.paid_crc === null ? null : num(r.paid_crc)
})

export const toStoreSpending = (r: Row): StoreSpending => ({
  month: str(r.month),
  storeName: strOrNull(r.store_name),
  listCount: num(r.list_count),
  paidCrc: num(r.paid_crc),
  estimatedCrc: num(r.estimated_crc)
})

/** The supermarkets in their own order, the lines without one last. */
const storeTotals = (stores: ReadonlyArray<Row>): Array<StoreTotal> =>
  [...stores].sort((a, b) => num(a.sort_order) - num(b.sort_order)).map(toStoreTotal)

export const toUsualProduct = (r: Row): UsualProduct => ({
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

/** The usual products (grocery_list_items) with the usual_* columns of grocery_lists_summary and grocery_list_by_store. */
export const toUsualList = (items: ReadonlyArray<Row>, summary: Row | undefined, stores: ReadonlyArray<Row>): UsualList => ({
  items: items.map(toUsualProduct),
  itemCount: num(summary?.usual_count),
  unpricedCount: num(summary?.usual_unpriced_count),
  totalEstimated: num(summary?.usual_total),
  stores: storeTotals(stores)
})

export const toShoppingList = (r: Row): ShoppingList => ({
  id: str(r.list_id),
  name: str(r.name),
  state: r.state === "finished" ? "finished" : r.state === "deleted" ? "deleted" : "open",
  startedAt: str(r.started_at),
  createdByName: strOrNull(r.created_by_name),
  finishedAt: strOrNull(r.finished_at),
  finishedByName: strOrNull(r.finished_by_name),
  deletedAt: strOrNull(r.deleted_at),
  deletedByName: strOrNull(r.deleted_by_name),
  payPeriodId: strOrNull(r.pay_period_id),
  slot: r.slot === null || r.slot === undefined ? null : slot(r.slot),
  payDate: strOrNull(r.pay_date),
  monthId: strOrNull(r.month_id),
  monthLabel: strOrNull(r.month_label),
  monthClosed: r.month_closed === true,
  paidCrc: numOrNull(r.paid_crc),
  expenseId: strOrNull(r.expense_id),
  expenseName: strOrNull(r.expense_name),
  expenseMonthId: strOrNull(r.expense_month_id),
  expenseMonthLabel: strOrNull(r.expense_month_label),
  noteUndone: r.note_undone === true,
  itemCount: num(r.item_count),
  checkedCount: num(r.checked_count),
  unpricedCount: num(r.unpriced_count),
  totalEstimated: num(r.total_estimated),
  inCart: num(r.in_cart),
  leftToBuy: num(r.left_to_buy)
})

export const toShoppingLine = (r: Row): ShoppingLine => ({
  id: str(r.id),
  listId: str(r.trip_id),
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

export const toShoppingListDetail = (list: Row, lines: ReadonlyArray<Row>, stores: ReadonlyArray<Row>): ShoppingListDetail => ({
  list: toShoppingList(list),
  items: lines.map(toShoppingLine),
  stores: storeTotals(stores),
  pendingSync: 0
})

export const toShoppingOverview = (
  open: ReadonlyArray<Row>,
  lastFinished: Row | undefined,
  summary: Row | undefined
): ShoppingOverview => ({
  open: open.map(toShoppingList),
  lastFinished: lastFinished === undefined ? null : toShoppingList(lastFinished),
  finishedCount: num(summary?.finished_count),
  deletedCount: num(summary?.deleted_count),
  usualCount: num(summary?.usual_count),
  usualUnpricedCount: num(summary?.usual_unpriced_count),
  usualTotal: num(summary?.usual_total)
})

export const toPayPeriodChoice = (r: Row): PayPeriodChoice => ({
  payPeriodId: str(r.pay_period_id),
  slot: slot(r.slot),
  payDate: str(r.pay_date),
  monthId: str(r.month_id),
  monthLabel: str(r.month_label)
})

export const toFinishTarget = (r: Row): FinishTarget => ({
  expenseId: str(r.expense_id),
  monthLabel: str(r.month_label),
  name: str(r.name),
  slot: slot(r.slot),
  payDate: str(r.pay_date),
  amountCrc: num(r.amount_crc),
  notedCrc: numOrNull(r.noted_crc),
  resultCrc: numOrNull(r.result_crc),
  overCrc: numOrNull(r.over_crc),
  inSplit: r.in_split === true,
  isFood: r.is_food === true,
  isDefault: r.is_default === true
})

export const toExpenseLists = (lists: ReadonlyArray<Row>, notes: Row | undefined): ExpenseLists => ({
  lists: lists.map(toShoppingList),
  realCrc: numOrNull(notes?.real_crc),
  handCrc: numOrNull(notes?.hand_crc)
})

export const toProductSuggestion = (r: Row): ProductSuggestion => ({
  name: str(r.name),
  quantity: strOrNull(r.quantity),
  unitPriceCrc: numOrNull(r.unit_price_crc),
  note: strOrNull(r.note),
  isUsual: r.is_usual === true,
  storeId: strOrNull(r.store_id),
  isExact: r.is_exact === true
})

/**
 * Columns of a product as typed: the name trimmed, an empty quantity or note as null. Only the
 * unit price is written; the database derives price_crc (the line) from it.
 */
export const groceryColumns = (input: ProductInput) => {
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

/** Parameters of the three list functions, by name (both backends send exactly these). */
export const createListParams = (input: NewShoppingList) => ({
  p_name: input.name,
  p_pay_period_id: input.payPeriodId,
  p_from: input.from,
  p_copy_of: input.copyOf
})
export const addToListParams = (listId: string, input: ProductInput, always: boolean) => {
  const c = groceryColumns(input)
  return {
    p_list_id: listId,
    p_name: c.name,
    p_quantity: c.quantity,
    p_unit_price_crc: c.unit_price_crc,
    p_note: c.note,
    p_always: always,
    p_store_id: c.store_id ?? null,
    // Left out: the database uses the supermarket the product is known by. null is "none", chosen.
    p_use_known_store: input.storeId === undefined
  }
}
export const finishListParams = (listId: string, input: FinishInput) => ({
  p_list_id: listId,
  p_paid_crc: input.paidCrc,
  p_expense_id: input.expenseId,
  p_new_expense_name: input.newExpense?.name ?? null,
  p_new_pay_period_id: input.newExpense?.payPeriodId ?? null,
  p_paid_by_store: input.paidByStore === undefined || input.paidByStore.length === 0
    ? null
    : input.paidByStore.map((p) => ({ store_id: p.storeId, paid_crc: p.paidCrc }))
})
