// "Súper": shopping lists and the usual list. Domain types shared by both backends and the UI.
// Counts, totals and order come from the database (grocery_lists and friends); the one exception
// is `applyPendingTicks`, used only while ticks made without signal wait to be sent.
import { Schema } from "effect"
import { crc, dayMonth } from "#domain/Format"

const Text = Schema.NullOr(Schema.String)
const Amount = Schema.NullOr(Schema.Number)

/** A supermarket a product is bought at. `color` is a key of the app's palette ("blue", "amber", "rose"). */
export const GroceryStore = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
  active: Schema.Boolean
})
export type GroceryStore = typeof GroceryStore.Type

/** The colours a supermarket can have (grocery_stores.color), with their names on screen. */
export const STORE_COLORS = [
  { key: "blue", label: "Azul" },
  { key: "amber", label: "Ámbar" },
  { key: "rose", label: "Rosa" },
  { key: "green", label: "Verde" },
  { key: "violet", label: "Violeta" }
] as const
export const storeColorLabel = (color: string): string => STORE_COLORS.find((c) => c.key === color)?.label ?? color
export const STORE_NAME_MAX = 30

/** What the person chooses for a supermarket. */
export const StoreInput = Schema.Struct({ name: Schema.String, color: Schema.String })
export type StoreInput = typeof StoreInput.Type

/** Where a product is bought: all three null = no supermarket chosen. */
const storeFields = { storeId: Text, storeName: Text, storeColor: Text }

/**
 * The estimate of one supermarket (grocery_list_by_store, grocery_trip_by_store); `storeId`
 * null is the lines without a supermarket. On the usual list nothing is in the cart.
 */
export const StoreTotal = Schema.Struct({
  ...storeFields,
  itemCount: Schema.Number,
  checkedCount: Schema.Number,
  totalEstimated: Schema.Number,
  inCart: Schema.Number,
  leftToBuy: Schema.Number,
  /** What was paid there when the list was finished; null = not recorded (always null on the usual list). */
  paidCrc: Schema.NullOr(Schema.Number)
})
export type StoreTotal = typeof StoreTotal.Type

/** Whether the per-supermarket split says anything: at least one line has a supermarket. */
/** What was paid at one supermarket in one calendar month (grocery_store_spending). `storeName` null = products without one. */
export const StoreSpending = Schema.Struct({
  month: Schema.String,
  storeName: Text,
  listCount: Schema.Number,
  paidCrc: Schema.Number,
  estimatedCrc: Schema.Number
})
export type StoreSpending = typeof StoreSpending.Type

export const hasStores = (stores: ReadonlyArray<StoreTotal>): boolean => stores.some((s) => s.storeId !== null)

/**
 * A product of the usual list ("la lista de siempre"). `unitPriceCrc` is what one costs;
 * `priceCrc` is the whole line (units x unit price), worked out by the database.
 */
export const UsualProduct = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  quantity: Text,
  unitPriceCrc: Amount,
  priceCrc: Amount,
  /** A short note on the product ("la de tapa azul"). */
  note: Text,
  ...storeFields,
  active: Schema.Boolean,
  sortOrder: Schema.Number
})
export type UsualProduct = typeof UsualProduct.Type

/** The usual list, the template for new lists, with its totals. */
export const UsualList = Schema.Struct({
  items: Schema.Array(UsualProduct),
  itemCount: Schema.Number,
  /** How many products have no price: the total does not include them. */
  unpricedCount: Schema.Number,
  totalEstimated: Schema.Number,
  /** The estimate per supermarket; adds up to `totalEstimated`. */
  stores: Schema.Array(StoreTotal)
})
export type UsualList = typeof UsualList.Type

export const ListState = Schema.Literals(["open", "finished", "deleted"])
export type ListState = typeof ListState.Type

/** A shopping list as a card shows it (grocery_lists). */
export const ShoppingList = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: ListState,
  startedAt: Schema.String,
  createdByName: Text,
  finishedAt: Text,
  finishedByName: Text,
  deletedAt: Text,
  deletedByName: Text,
  /** The part of the month it belongs to, when it was attached to one. */
  payPeriodId: Text,
  slot: Schema.NullOr(Schema.Literals([30, 15])),
  payDate: Text,
  monthId: Text,
  monthLabel: Text,
  /** That month is closed: nothing can be noted in it. */
  monthClosed: Schema.Boolean,
  /** What was paid at the till, when it was said. */
  paidCrc: Amount,
  /** The expense it was noted on, when there is one. */
  expenseId: Text,
  expenseName: Text,
  expenseMonthId: Text,
  expenseMonthLabel: Text,
  /** It was noted, but the note was undone (or that expense was deleted): it counts nowhere. */
  noteUndone: Schema.Boolean,
  itemCount: Schema.Number,
  checkedCount: Schema.Number,
  /** How many products have no price: the totals do not include them. */
  unpricedCount: Schema.Number,
  totalEstimated: Schema.Number,
  inCart: Schema.Number,
  leftToBuy: Schema.Number
})
export type ShoppingList = typeof ShoppingList.Type

/** A line of a list (grocery_trip_list). */
export const ShoppingLine = Schema.Struct({
  id: Schema.String,
  listId: Schema.String,
  /** The usual product it came from, if any. */
  itemId: Text,
  name: Schema.String,
  quantity: Text,
  unitPriceCrc: Amount,
  priceCrc: Amount,
  note: Text,
  ...storeFields,
  checkedAt: Text,
  checkedByName: Text,
  sortOrder: Schema.Number
})
export type ShoppingLine = typeof ShoppingLine.Type

/** One list with its lines. */
export const ShoppingListDetail = Schema.Struct({
  list: ShoppingList,
  items: Schema.Array(ShoppingLine),
  /** The estimate per supermarket; adds up to the list's totals. */
  stores: Schema.Array(StoreTotal),
  /** Ticks of this list made without signal that have not reached the database yet. */
  pendingSync: Schema.Number
})
export type ShoppingListDetail = typeof ShoppingListDetail.Type

/** What the Súper tab opens on: the open lists, and the rest at a glance. */
export const ShoppingOverview = Schema.Struct({
  open: Schema.Array(ShoppingList),
  lastFinished: Schema.NullOr(ShoppingList),
  finishedCount: Schema.Number,
  deletedCount: Schema.Number,
  usualCount: Schema.Number,
  usualUnpricedCount: Schema.Number,
  usualTotal: Schema.Number
})
export type ShoppingOverview = typeof ShoppingOverview.Type

/** A pay split a list can be attached to: one of an open month. */
export const PayPeriodChoice = Schema.Struct({
  payPeriodId: Schema.String,
  slot: Schema.Literals([30, 15]),
  payDate: Schema.String,
  monthId: Schema.String,
  monthLabel: Schema.String
})
export type PayPeriodChoice = typeof PayPeriodChoice.Type

/** "Pago 30 · 30 noviembre": how a pay split is called in Súper. */
export const payLabel = (slot: number, payDate: string): string => `Pago ${slot} · ${dayMonth(payDate)}`
export const listPayLabel = (list: ShoppingList): string | null =>
  list.slot !== null && list.payDate !== null ? payLabel(list.slot, list.payDate) : null

/** An expense a list can be noted on when it finishes (grocery_finish_targets). */
export const FinishTarget = Schema.Struct({
  expenseId: Schema.String,
  monthLabel: Schema.String,
  name: Schema.String,
  slot: Schema.Literals([30, 15]),
  payDate: Schema.String,
  amountCrc: Schema.Number,
  /** What it already carries as its real amount (this list adds to that); null = not paid yet. */
  notedCrc: Amount,
  /** Its real amount with this list, for the amount asked about; null without an amount. */
  resultCrc: Amount,
  /** How much that is over the plan; 0 when it is not. */
  overCrc: Amount,
  /** Of the split the list is attached to. */
  inSplit: Schema.Boolean,
  isFood: Schema.Boolean,
  isDefault: Schema.Boolean
})
export type FinishTarget = typeof FinishTarget.Type

/**
 * What explains an expense's real amount: what each list put on it, and the rest, typed by hand
 * (negative when the amount was lowered). `realCrc` / `handCrc` null = not paid.
 */
export const ExpenseLists = Schema.Struct({
  lists: Schema.Array(ShoppingList),
  realCrc: Amount,
  handCrc: Amount
})
export type ExpenseLists = typeof ExpenseLists.Type

/** A known product to add with one tap: a usual one, or one from an earlier list. */
export const ProductSuggestion = Schema.Struct({
  name: Schema.String,
  quantity: Text,
  unitPriceCrc: Amount,
  note: Text,
  isUsual: Schema.Boolean,
  /** The supermarket it is known by. */
  storeId: Text,
  /** What is being written is this product (accents and capitals aside); it comes first. */
  isExact: Schema.Boolean
})
export type ProductSuggestion = typeof ProductSuggestion.Type

/** How a list starts: with nothing, with the usual list, or as a copy of another list. */
export const NewShoppingList = Schema.Struct({
  /** null = the database names it ("Compra del 22 dic"). */
  name: Text,
  payPeriodId: Text,
  from: Schema.Literals(["empty", "usual", "copy"]),
  copyOf: Text
})
export type NewShoppingList = typeof NewShoppingList.Type

/** What finishing a list notes in the budget: nothing, an existing expense, or a new one in a split. */
export const FinishInput = Schema.Struct({
  paidCrc: Amount,
  expenseId: Text,
  newExpense: Schema.NullOr(Schema.Struct({ name: Schema.String, payPeriodId: Schema.String })),
  /** What was paid at each supermarket (`storeId` null = the products without one); `paidCrc` is then their sum. */
  paidByStore: Schema.optional(Schema.Array(Schema.Struct({ storeId: Schema.NullOr(Schema.String), paidCrc: Schema.Number })))
})
export type FinishInput = typeof FinishInput.Type

export const LIST_NAME_MAX = 60

/** "1 producto", "3 productos". */
export const productCount = (n: number): string => `${n} ${n === 1 ? "producto" : "productos"}`

/** "3 productos sin precio", or null when every one has it. */
export const unpricedText = (count: number): string | null =>
  count === 0 ? null : `${productCount(count)} sin precio`

/** What the person types for a product: the price is for one unit, the database works out the line. */
export const ProductInput = Schema.Struct({
  name: Schema.String,
  quantity: Schema.NullOr(Schema.String),
  unitPriceCrc: Schema.NullOr(Schema.Number),
  note: Schema.NullOr(Schema.String),
  /** The supermarket it is bought at (grocery_stores.id), null for none; left out = the one it has, or is known by. */
  storeId: Schema.optional(Schema.NullOr(Schema.String))
})
export type ProductInput = typeof ProductInput.Type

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

/** Ticks waiting to be sent: line id -> in the cart or not (every list together). */
export type PendingTicks = Readonly<Record<string, boolean>>

/**
 * The list as the person left it while offline: the waiting ticks of ITS lines applied on top of
 * the last copy from the database, with the counts and sums redone from the lines. Only used
 * while something is waiting; once sent, the database's own totals are shown again.
 */
export const applyPendingTicks = (detail: ShoppingListDetail, pending: PendingTicks, who: string | null, nowIso: string): ShoppingListDetail => {
  const waiting = detail.items.filter((i) => pending[i.id] !== undefined).length
  if (waiting === 0) return detail
  const items = detail.items.map((item) => {
    const want = pending[item.id]
    if (want === undefined || want === (item.checkedAt !== null)) return item
    return want ? { ...item, checkedAt: nowIso, checkedByName: who } : { ...item, checkedAt: null, checkedByName: null }
  })
  const price = (lines: ReadonlyArray<ShoppingLine>) => lines.reduce((n, i) => n + (i.priceCrc ?? 0), 0)
  const inCart = items.filter((i) => i.checkedAt !== null)
  const stores = detail.stores.map((store) => {
    const lines = items.filter((i) => i.storeId === store.storeId)
    const ticked = lines.filter((i) => i.checkedAt !== null)
    return { ...store, checkedCount: ticked.length, inCart: price(ticked), leftToBuy: price(lines) - price(ticked) }
  })
  return {
    list: {
      ...detail.list,
      checkedCount: inCart.length,
      inCart: price(inCart),
      leftToBuy: price(items) - price(inCart)
    },
    items,
    stores,
    pendingSync: waiting
  }
}
