// What the assistant can do. Every tool is a call to the Backend service, the same one the
// screens use, made with the signed-in person's own session: the database's rules, the
// month's history and "Deshacer" apply to the assistant exactly as to a person.
//
//   read   - looks something up; runs at once
//   write  - changes the budget; waits for "Aprobar" unless "aplicar sin preguntar" is on
//   memory - what it remembers about the household; runs at once (listed under "Lo que recuerda")
//
// Tool names, descriptions and results are in English (they are for the model); `label` and
// `describe` are the Spanish the person reads.
import type { BackendShape } from "#backend/Backend"
import { BackendError, type Slot } from "#domain/Budget"
import { MEMORY_MAX_LENGTH } from "#domain/Assistant"
import { crc, dayMonth } from "#domain/Format"
import type { ShoppingLine, ShoppingList, ShoppingListDetail } from "#domain/Groceries"
import { NOTE_COLORS, type NoteScope, toNoteColor } from "#domain/Notes"
import { Cause, Effect } from "effect"

export type ToolKind = "read" | "write" | "memory"
export type ToolInput = Readonly<Record<string, unknown>>

export interface AssistantTool {
  readonly name: string
  readonly kind: ToolKind
  readonly description: string
  readonly properties: Readonly<Record<string, unknown>>
  readonly required: ReadonlyArray<string>
  /** Reads: what the "Consultó" line names. Writes: the fallback when `describe` cannot look the row up. */
  readonly label: string
  readonly run: (backend: BackendShape, input: ToolInput) => Effect.Effect<unknown, BackendError>
  /** Writes: one Spanish line saying exactly what this call changes, from its real input. */
  readonly describe?: (backend: BackendShape, input: ToolInput) => Effect.Effect<string, BackendError>
}

// ---- reading the model's input (never trusted: every field is checked) ----

const invalid = (message: string) => new BackendError({ reason: "invalid", message })

const has = (input: ToolInput, key: string) => input[key] !== undefined && input[key] !== null
const text = (input: ToolInput, key: string): string => {
  const v = input[key]
  if (typeof v !== "string" || v.trim() === "") throw invalid(`"${key}" must be a non-empty string`)
  return v.trim()
}
const textOrNull = (input: ToolInput, key: string): string | null => {
  const v = input[key]
  if (v === undefined || v === null) return null
  if (typeof v !== "string") throw invalid(`"${key}" must be a string or null`)
  return v.trim() === "" ? null : v.trim()
}
const amount = (input: ToolInput, key: string): number => {
  const v = input[key]
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw invalid(`"${key}" must be a number >= 0`)
  return v
}
const colones = (input: ToolInput, key: string): number => {
  const v = amount(input, key)
  if (!Number.isInteger(v)) throw invalid(`"${key}" must be whole colones (no decimals)`)
  return v
}
const colonesOrNull = (input: ToolInput, key: string): number | null => (has(input, key) ? colones(input, key) : null)
const bool = (input: ToolInput, key: string): boolean => {
  const v = input[key]
  if (typeof v !== "boolean") throw invalid(`"${key}" must be true or false`)
  return v
}
const slot = (input: ToolInput, key: string): Slot => {
  const v = input[key]
  if (v !== 30 && v !== 15) throw invalid(`"${key}" must be 30 or 15`)
  return v
}
const isoDate = (input: ToolInput, key: string): string => {
  const v = text(input, key)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw invalid(`"${key}" must be a date like 2026-12-30`)
  return v
}
const isoDateOrNull = (input: ToolInput, key: string): string | null => (has(input, key) ? isoDate(input, key) : null)
const oneOf = <A extends string>(input: ToolInput, key: string, options: ReadonlyArray<A>): A => {
  const v = input[key]
  if (typeof v !== "string" || !options.includes(v as A)) throw invalid(`"${key}" must be one of: ${options.join(", ")}`)
  return v as A
}

// ---- JSON schema pieces ----

const S = {
  id: (what: string) => ({ type: "string", description: `Id of ${what}, as returned by a read tool.` }),
  string: (description: string) => ({ type: "string", description }),
  stringOrNull: (description: string) => ({ type: ["string", "null"], description }),
  colones: (description: string) => ({ type: "integer", minimum: 0, description: `${description} Whole Costa Rican colones.` }),
  number: (description: string) => ({ type: "number", minimum: 0, description }),
  bool: (description: string) => ({ type: "boolean", description }),
  slot: { type: "integer", enum: [30, 15], description: "Which pay block: 30 (paid around the 30th) or 15 (paid around the 15th)." },
  date: (description: string) => ({ type: "string", description: `${description} Format YYYY-MM-DD.` }),
  dateOrNull: (description: string) => ({ type: ["string", "null"], description: `${description} Format YYYY-MM-DD, or null.` }),
  funded: {
    type: "string",
    enum: ["salary", "extra"],
    description: "Paid from the salary (counts against \"Quedarían\") or from extra income (does not)."
  }
} as const

const slotName = (s: Slot) => (s === 30 ? "quincena del 30" : "quincena del 15")

// ---- shapes sent back to the model (trimmed: only what helps it reason) ----

const noteScope = (input: ToolInput): NoteScope =>
  oneOf(input, "board", ["month", "shopping_list"]) === "month"
    ? { kind: "month", monthId: text(input, "board_id") }
    : { kind: "trip", tripId: text(input, "board_id") }

/** A shopping list as the model sees it. Totals leave out the products without a price. */
const listOut = (l: ShoppingList) => ({
  list_id: l.id,
  name: l.name,
  state: l.state,
  pay_block: l.payPeriodId === null ? null : { month_id: l.monthId, month: l.monthLabel, slot: l.slot, pay_date: l.payDate, month_closed: l.monthClosed },
  products: l.itemCount,
  in_cart: l.checkedCount,
  products_without_price: l.unpricedCount,
  total_estimated_crc: l.totalEstimated,
  in_cart_crc: l.inCart,
  left_to_buy_crc: l.leftToBuy,
  ...(l.state === "finished"
    ? { finished_at: l.finishedAt, finished_by: l.finishedByName, paid_crc: l.paidCrc, noted_on_expense: l.expenseName, noted_in_month: l.expenseMonthLabel }
    : { started_at: l.startedAt, started_by: l.createdByName })
})

const lineOut = (i: ShoppingLine) => ({
  line_id: i.id,
  name: i.name,
  quantity: i.quantity,
  unit_price_crc: i.unitPriceCrc,
  price_crc: i.priceCrc,
  in_cart: i.checkedAt !== null,
  store: i.storeName,
  note: i.note
})

const STORE_PROPERTY = {
  type: ["string", "null"],
  description:
    "Supermarket it is bought at, by name as listed in get_shopping_lists (supermarkets); " +
    "null for none. Leave it out to keep the one the product has (or is known by)."
}

/** The supermarket named in `store`: its id, null for none, undefined when the input leaves it out. */
const storeIdOf = (backend: BackendShape, input: ToolInput): Effect.Effect<string | null | undefined, BackendError> => {
  if (input.store === undefined) return Effect.succeed(undefined)
  const name = textOrNull(input, "store")
  if (name === null) return Effect.succeed(null)
  const plain = (v: string) => v.normalize("NFD").replace(/[^a-zA-Z0-9]/g, "").toLowerCase()
  return Effect.flatMap(backend.listGroceryStores, (all) => {
    const stores = all.filter((st) => st.active)
    const found = stores.find((st) => plain(st.name) === plain(name))
    return found === undefined
      ? Effect.fail(invalid(`no supermarket named "${name}"; the supermarkets are: ${stores.map((st) => st.name).join(", ")}`))
      : Effect.succeed(found.id)
  })
}

/** The product as typed, with its supermarket when the input names one. */
const productWithStore = (backend: BackendShape, input: ToolInput) =>
  Effect.map(storeIdOf(backend, input), (storeId) => (storeId === undefined ? productOf(input) : { ...productOf(input), storeId }))

/** ", para PriceSmart" / ", sin supermercado" / "" for the sentence the person approves. */
const storeText = (input: ToolInput): string =>
  input.store === undefined ? "" : has(input, "store") ? `, para ${text(input, "store")}` : ", sin supermercado"

const storeTotalsOut = (
  stores: ReadonlyArray<{
    readonly storeName: string | null
    readonly itemCount: number
    readonly checkedCount: number
    readonly totalEstimated: number
    readonly inCart: number
    readonly paidCrc: number | null
  }>
) =>
  stores.map((st) => ({
    store: st.storeName,
    lines: st.itemCount,
    in_cart: st.checkedCount,
    estimated_total_crc: st.totalEstimated,
    estimated_in_cart_crc: st.inCart,
    paid_crc: st.paidCrc
  }))

const listNameOf = (backend: BackendShape, listId: string) => Effect.map(backend.getShoppingList(listId), (d) => d.list.name)
const lineNameOf = (detail: ShoppingListDetail, lineId: string) => detail.items.find((i) => i.id === lineId)?.name ?? "?"

/** The pay block a list is attached to ("quincena del 30 de Diciembre 2026"): month_id and slot go together, or neither. */
const blockOf = (backend: BackendShape, input: ToolInput): Effect.Effect<{ readonly id: string; readonly text: string } | null, BackendError> => {
  if (has(input, "month_id") !== has(input, "slot")) throw invalid("give both month_id and slot, or neither")
  if (!has(input, "month_id")) return Effect.succeed(null)
  const monthId = text(input, "month_id")
  const s = slot(input, "slot")
  return Effect.all({ period: payPeriodOf(backend, monthId, s), label: monthLabelOf(backend, monthId) }).pipe(
    Effect.map(({ label, period }) => ({ id: period.id, text: `${slotName(s)} de ${label}` }))
  )
}

const productOf = (input: ToolInput) => ({
  name: text(input, "name"),
  quantity: textOrNull(input, "quantity"),
  unitPriceCrc: colonesOrNull(input, "unit_price_crc"),
  note: textOrNull(input, "note")
})

/** A product of a list needs both ids; a usual product only its own. */
const productRef = (input: ToolInput): { readonly listId: string; readonly lineId: string } | { readonly usualId: string } => {
  const lineId = textOrNull(input, "line_id")
  const usualId = textOrNull(input, "usual_item_id")
  if (usualId !== null && lineId === null) return { usualId }
  if (lineId !== null && usualId === null) return { lineId, listId: text(input, "list_id") }
  throw invalid("give either list_id and line_id, or usual_item_id")
}

const monthLabelOf = (backend: BackendShape, monthId: string) =>
  Effect.map(backend.getMonthSummary(monthId), (m) => m.label)

const payPeriodOf = (backend: BackendShape, monthId: string, s: Slot) =>
  Effect.flatMap(backend.getPayPeriods(monthId), (periods) => {
    const period = periods.find((p) => p.slot === s)
    return period === undefined
      ? Effect.fail(new BackendError({ reason: "not_found", message: `month ${monthId} has no pay block ${s}` }))
      : Effect.succeed(period)
  })

/** Costa Rica's calendar date, whatever the phone's clock zone. */
export const todayInCostaRica = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Costa_Rica", year: "numeric", month: "2-digit", day: "2-digit" }).format(now)

const tool = (t: AssistantTool): AssistantTool => t

export const ASSISTANT_TOOLS: ReadonlyArray<AssistantTool> = [
  // ------------------------------------------------------------------ reads
  tool({
    name: "get_overview",
    kind: "read",
    label: "los meses",
    description:
      "Start here. Lists every month of the household budget, newest first, with its id, whether it is closed, and its " +
      "\"Quedarían\" (what is left of the salary after all planned expenses). Use the ids with the other tools.",
    properties: {},
    required: [],
    run: (backend) =>
      Effect.map(backend.listMonths, (months) => ({
        months: months.map((m) => ({
          month_id: m.id,
          label: m.label,
          period_start: m.periodStart,
          closed: m.closedAt !== null,
          remaining_crc: m.remaining
        }))
      }))
  }),
  tool({
    name: "get_month",
    kind: "read",
    label: "el mes",
    description:
      "Everything about one month: salary and exchange rates, totals, both pay blocks (30 and 15) with their totals, every " +
      "expense (planned amount, real amount once paid, who funds it), and extra income with its balance. All totals come " +
      "from the database: quote them, do not re-add them yourself.",
    properties: { month_id: S.id("the month") },
    required: ["month_id"],
    run: (backend, input) => {
      const monthId = text(input, "month_id")
      return Effect.all({ view: backend.getMonthView(monthId), extras: backend.listExtraIncome(monthId) }).pipe(
        Effect.map(({ extras, view }) => ({
          month_id: monthId,
          label: view.summary.label,
          period_start: view.summary.periodStart,
          closed: view.summary.closedAt !== null,
          salary_usd: view.summary.salaryUsd,
          planned_exchange_rate: view.summary.exchangeRate,
          real_exchange_rate: view.summary.actualRate,
          subscriptions_usd_informational: view.summary.subsUsd,
          salary_crc: view.summary.salaryCrc,
          salary_crc_uses: view.summary.remainingRateSource === "actual" ? "real exchange rate" : "planned exchange rate",
          total_expenses_from_salary_crc: view.summary.totalExpensesSalary,
          remaining_crc: view.summary.remaining,
          pay_blocks: view.payPeriods.map((p) => ({
            slot: p.slot,
            pay_date: p.payDate,
            total_planned_crc: p.totalPlanned,
            total_paid_crc: p.totalPaid,
            left_to_pay_crc: p.leftToPay,
            expenses: p.expenseCount,
            paid: p.paidCount
          })),
          expenses: view.expenses.map((e) => ({
            expense_id: e.id,
            name: e.name,
            slot: e.slot,
            planned_crc: e.amountCrc,
            paid: e.paidAt !== null,
            real_crc: e.actualAmountCrc,
            funded_by: e.fundedBy,
            repeats_monthly: e.baseExpenseId !== null,
            note: e.note
          })),
          extra_income: {
            carried_in_crc: view.extra.carriedIn,
            received_crc: view.extra.received,
            used_crc: view.extra.used,
            available_crc: view.extra.available,
            entries: extras.map((x) => ({
              extra_income_id: x.id,
              name: x.name,
              amount_crc: x.amountCrc,
              received_on: x.receivedOn,
              note: x.note
            }))
          }
        }))
      )
    }
  }),
  tool({
    name: "get_month_history",
    kind: "read",
    label: "el historial",
    description:
      "The month's change log, newest first: who changed what and when, with before/after values. Each entry has a " +
      "change_id that undo_change accepts.",
    properties: {
      month_id: S.id("the month"),
      limit: { type: "integer", minimum: 1, maximum: 200, description: "How many entries (default 40)." }
    },
    required: ["month_id"],
    run: (backend, input) =>
      Effect.map(backend.getMonthHistory(text(input, "month_id")), (entries) =>
        entries.slice(0, has(input, "limit") ? Math.min(200, Math.max(1, Math.round(amount(input, "limit")))) : 40).map((h) => ({
          change_id: h.id,
          what: h.tableName,
          action: h.action,
          name: h.rowName,
          fields: h.fields,
          by: h.changedByName,
          at: h.changedAt,
          already_undone: h.undoneBy !== null,
          is_an_undo: h.undoOf !== null
        })))
  }),
  tool({
    name: "compare_with_previous_month",
    kind: "read",
    label: "la comparación con el mes anterior",
    description: "What was added, removed or changed in a month's expenses compared with the month before it.",
    properties: { month_id: S.id("the month") },
    required: ["month_id"],
    run: (backend, input) =>
      Effect.map(backend.getMonthComparison(text(input, "month_id")), (rows) =>
        rows.map((r) => ({
          change: r.change,
          name: r.name,
          slot: r.slot,
          previous_crc: r.previousAmountCrc,
          current_crc: r.currentAmountCrc,
          difference_crc: r.differenceCrc
        })))
  }),
  tool({
    name: "list_base_expenses",
    kind: "read",
    label: "los gastos base",
    description:
      "The \"gastos base\": the recurring expenses every new month starts from. Changing one updates the current and " +
      "later open months (not paid or hand-edited expenses).",
    properties: { include_inactive: S.bool("Also list the ones switched off.") },
    required: [],
    run: (backend, input) =>
      Effect.map(backend.listBaseExpenses({ includeInactive: has(input, "include_inactive") && bool(input, "include_inactive") }), (rows) =>
        rows.map((b) => ({
          base_expense_id: b.id,
          name: b.name,
          amount_crc: b.defaultAmountCrc,
          slot: b.periodSlot,
          active: b.active,
          note: b.note
        })))
  }),
  tool({
    name: "get_shopping_lists",
    kind: "read",
    label: "las listas del súper",
    description:
      "The supermarket (\"Súper\"): every open shopping list with its progress, estimated total and the pay block it belongs " +
      "to (if any), the last finished one, and the usual list (\"la lista de siempre\"), the template a new list can start " +
      "from. There can be none or many open lists. Totals leave out products_without_price: say so when it is not 0. " +
      "supermarkets are where products can be bought; each usual product has one (store, null = none) and by_store splits " +
      "the usual list's estimate per supermarket.",
    properties: {},
    required: [],
    run: (backend) =>
      Effect.all({ overview: backend.getShoppingOverview, usual: backend.getUsualList, stores: backend.listGroceryStores }).pipe(
        Effect.map(({ overview, stores, usual }) => ({
          supermarkets: stores.filter((st) => st.active).map((st) => st.name),
          open_lists: overview.open.map(listOut),
          last_finished: overview.lastFinished === null ? null : listOut(overview.lastFinished),
          finished_lists: overview.finishedCount,
          usual_list: {
            total_estimated_crc: usual.totalEstimated,
            products_without_price: usual.unpricedCount,
            by_store: storeTotalsOut(usual.stores),
            products: usual.items.map((i) => ({
              usual_item_id: i.id,
              name: i.name,
              quantity: i.quantity,
              unit_price_crc: i.unitPriceCrc,
              price_crc: i.priceCrc,
              store: i.storeName,
              note: i.note
            }))
          }
        }))
      )
  }),
  tool({
    name: "get_shopping_list",
    kind: "read",
    label: "una lista del súper",
    description:
      "One shopping list, open or finished, line by line (in the cart / bought or not). A line's price is quantity x unit " +
      "price when the quantity is a plain number. Each line has the supermarket it is bought at (store, null = none); " +
      "by_store splits the list's estimate per supermarket (for a finished list, estimated_in_cart_crc is what was bought " +
      "there and paid_crc what was really paid there, null when it was not written per supermarket).",
    properties: { list_id: S.id("the shopping list") },
    required: ["list_id"],
    run: (backend, input) =>
      Effect.map(backend.getShoppingList(text(input, "list_id")), (d) => ({
        ...listOut(d.list),
        by_store: storeTotalsOut(d.stores),
        lines: d.items.map(lineOut)
      }))
  }),
  tool({
    name: "get_shopping_history",
    kind: "read",
    label: "las compras terminadas",
    description:
      "Finished shopping lists, newest first: when, how much was estimated, what was paid at the till, and the expense it " +
      "was noted on. Use get_shopping_list to see one line by line.",
    properties: {},
    required: [],
    run: (backend) => Effect.map(backend.listShoppingLists("finished"), (lists) => lists.map(listOut))
  }),
  tool({
    name: "get_supermarket_spending",
    kind: "read",
    label: "lo pagado por supermercado",
    description:
      "What was really paid at each supermarket, per calendar month, on finished shopping lists: number of lists, amount " +
      "paid and the estimate of what was bought there. Only lists whose amounts were written per supermarket count; a " +
      "list finished with one total and products of several supermarkets is not in here (get_shopping_history has it). " +
      "store null = products without a supermarket. Use it for \"how much do we spend at PriceSmart\".",
    properties: {},
    required: [],
    run: (backend) =>
      Effect.map(backend.listStoreSpending, (rows) =>
        rows.map((r) => ({
          month: r.month,
          store: r.storeName,
          lists: r.listCount,
          paid_crc: r.paidCrc,
          estimated_crc: r.estimatedCrc
        })))
  }),
  tool({
    name: "get_notes",
    kind: "read",
    label: "las notas",
    description: "The paper notes on a month's board or on a shopping list's board (open and done).",
    properties: {
      board: { type: "string", enum: ["month", "shopping_list"], description: "Which kind of board." },
      board_id: S.string("The month_id or the list_id.")
    },
    required: ["board", "board_id"],
    run: (backend, input) =>
      Effect.map(backend.getNoteBoard(noteScope(input)), (board) => ({
        read_only: board.locked,
        notes: board.notes.map((n) => ({
          note_id: n.id,
          text: n.body,
          done: n.doneAt !== null,
          by: n.createdByName,
          created_at: n.createdAt
        }))
      }))
  }),

  // ------------------------------------------------------------------ writes: expenses
  tool({
    name: "add_expense",
    kind: "write",
    label: "Agregar un gasto",
    description:
      "Adds an expense to one pay block of an open month. repeat_monthly also makes it a \"gasto base\" so later months " +
      "start with it.",
    properties: {
      month_id: S.id("the month"),
      slot: S.slot,
      name: S.string("Short name, in Spanish, as the household would write it."),
      amount_crc: S.colones("Planned amount."),
      funded_by: S.funded,
      note: S.stringOrNull("Optional note."),
      repeat_monthly: S.bool("true to repeat it every month from now on.")
    },
    required: ["month_id", "slot", "name", "amount_crc"],
    describe: (backend, input) =>
      Effect.map(monthLabelOf(backend, text(input, "month_id")), (label) =>
        `Agregar el gasto «${text(input, "name")}» por ${crc(colones(input, "amount_crc"))} en ${label}, ${slotName(slot(input, "slot"))}` +
        (has(input, "funded_by") && oneOf(input, "funded_by", ["salary", "extra"]) === "extra" ? ", pagado con ingreso extra" : "") +
        (has(input, "repeat_monthly") && bool(input, "repeat_monthly") ? ", y repetirlo cada mes" : "") + "."),
    run: (backend, input) =>
      Effect.flatMap(payPeriodOf(backend, text(input, "month_id"), slot(input, "slot")), (period) =>
        backend.addExpense({
          payPeriodId: period.id,
          name: text(input, "name"),
          amountCrc: colones(input, "amount_crc"),
          fundedBy: has(input, "funded_by") ? oneOf(input, "funded_by", ["salary", "extra"]) : "salary",
          note: textOrNull(input, "note"),
          repeatMonthly: has(input, "repeat_monthly") && bool(input, "repeat_monthly")
        })).pipe(Effect.map((id) => ({ expense_id: id })))
  }),
  tool({
    name: "update_expense",
    kind: "write",
    label: "Cambiar un gasto",
    description:
      "Changes an expense: only the fields you pass change. paid=true marks it paid (real_amount_crc is what was really " +
      "paid; omit it when it equals the plan); paid=false marks it unpaid and clears the real amount. Fails in a closed month.",
    properties: {
      expense_id: S.id("the expense"),
      name: S.string("New name."),
      amount_crc: S.colones("New planned amount."),
      slot: S.slot,
      funded_by: S.funded,
      note: S.stringOrNull("New note; null clears it."),
      paid: S.bool("Mark paid / unpaid."),
      real_amount_crc: { type: ["integer", "null"], minimum: 0, description: "Real amount paid, whole colones; null = same as planned." }
    },
    required: ["expense_id"],
    describe: (backend, input) =>
      Effect.map(backend.getExpense(text(input, "expense_id")), (e) => {
        const parts: Array<string> = []
        if (has(input, "name") && text(input, "name") !== e.name) parts.push(`nombre «${text(input, "name")}»`)
        if (has(input, "amount_crc")) parts.push(`monto ${crc(e.amountCrc)} → ${crc(colones(input, "amount_crc"))}`)
        if (has(input, "slot")) parts.push(`pasa a la ${slotName(slot(input, "slot"))}`)
        if (has(input, "funded_by")) parts.push(oneOf(input, "funded_by", ["salary", "extra"]) === "extra" ? "pagado con ingreso extra" : "pagado con el salario")
        if (input.note !== undefined) parts.push(textOrNull(input, "note") === null ? "sin nota" : `nota «${textOrNull(input, "note")}»`)
        if (has(input, "paid")) {
          parts.push(
            bool(input, "paid")
              ? `marcar pagado${has(input, "real_amount_crc") ? ` (monto real ${crc(colones(input, "real_amount_crc"))})` : ""}`
              : "marcar sin pagar"
          )
        } else if (input.real_amount_crc !== undefined) {
          parts.push(has(input, "real_amount_crc") ? `monto real ${crc(colones(input, "real_amount_crc"))}` : "monto real igual al plan")
        }
        return `Cambiar el gasto «${e.name}» (${crc(e.amountCrc)}): ${parts.length > 0 ? parts.join("; ") : "sin cambios"}.`
      }),
    run: (backend, input) => {
      const expenseId = text(input, "expense_id")
      const edit = {
        ...(has(input, "name") ? { name: text(input, "name") } : {}),
        ...(has(input, "amount_crc") ? { amountCrc: colones(input, "amount_crc") } : {}),
        ...(has(input, "funded_by") ? { fundedBy: oneOf(input, "funded_by", ["salary", "extra"]) } : {}),
        ...(input.note !== undefined ? { note: textOrNull(input, "note") } : {}),
        ...(has(input, "paid") ? { paid: bool(input, "paid") } : {}),
        ...(input.real_amount_crc !== undefined ? { actualAmountCrc: colonesOrNull(input, "real_amount_crc") } : {})
      }
      const moved = has(input, "slot")
        ? Effect.flatMap(backend.getExpense(expenseId), (e) => payPeriodOf(backend, e.monthId, slot(input, "slot"))).pipe(
          Effect.map((period) => ({ ...edit, payPeriodId: period.id }))
        )
        : Effect.succeed(edit)
      return Effect.flatMap(moved, (full) => backend.saveExpense(expenseId, full)).pipe(Effect.as({ saved: true }))
    }
  }),
  tool({
    name: "delete_expense",
    kind: "write",
    label: "Eliminar un gasto",
    description: "Removes an expense from its month (it can be restored from the month's history).",
    properties: { expense_id: S.id("the expense") },
    required: ["expense_id"],
    describe: (backend, input) =>
      Effect.map(backend.getExpense(text(input, "expense_id")), (e) => `Eliminar el gasto «${e.name}» (${crc(e.amountCrc)}).`),
    run: (backend, input) => backend.deleteExpense(text(input, "expense_id")).pipe(Effect.as({ deleted: true }))
  }),

  // ------------------------------------------------------------------ writes: extra income
  tool({
    name: "add_extra_income",
    kind: "write",
    label: "Agregar un ingreso extra",
    description: "Records extra income (outside the salary) in a month. It adds to the extra balance, not to \"Quedarían\".",
    properties: {
      month_id: S.id("the month"),
      name: S.string("What it is."),
      amount_crc: S.colones("Amount received."),
      received_on: S.dateOrNull("When it came in."),
      note: S.stringOrNull("Optional note.")
    },
    required: ["month_id", "name", "amount_crc"],
    describe: (backend, input) =>
      Effect.map(monthLabelOf(backend, text(input, "month_id")), (label) =>
        `Agregar el ingreso extra «${text(input, "name")}» por ${crc(colones(input, "amount_crc"))} en ${label}.`),
    run: (backend, input) =>
      backend.addExtraIncome({
        monthId: text(input, "month_id"),
        name: text(input, "name"),
        amountCrc: colones(input, "amount_crc"),
        receivedOn: isoDateOrNull(input, "received_on"),
        note: textOrNull(input, "note")
      }).pipe(Effect.map((id) => ({ extra_income_id: id })))
  }),
  tool({
    name: "update_extra_income",
    kind: "write",
    label: "Cambiar un ingreso extra",
    description: "Changes an extra income entry: only the fields you pass change.",
    properties: {
      extra_income_id: S.id("the extra income entry"),
      name: S.string("New name."),
      amount_crc: S.colones("New amount."),
      received_on: S.dateOrNull("New date; null clears it."),
      note: S.stringOrNull("New note; null clears it.")
    },
    required: ["extra_income_id"],
    describe: (_backend, input) =>
      Effect.sync(() => {
        const parts: Array<string> = []
        if (has(input, "name")) parts.push(`nombre «${text(input, "name")}»`)
        if (has(input, "amount_crc")) parts.push(`monto ${crc(colones(input, "amount_crc"))}`)
        if (input.received_on !== undefined) parts.push(has(input, "received_on") ? `fecha ${dayMonth(isoDate(input, "received_on"))}` : "sin fecha")
        if (input.note !== undefined) parts.push(textOrNull(input, "note") === null ? "sin nota" : `nota «${textOrNull(input, "note")}»`)
        return `Cambiar un ingreso extra: ${parts.length > 0 ? parts.join("; ") : "sin cambios"}.`
      }),
    run: (backend, input) =>
      backend.updateExtraIncome(text(input, "extra_income_id"), {
        ...(has(input, "name") ? { name: text(input, "name") } : {}),
        ...(has(input, "amount_crc") ? { amountCrc: colones(input, "amount_crc") } : {}),
        ...(input.received_on !== undefined ? { receivedOn: isoDateOrNull(input, "received_on") } : {}),
        ...(input.note !== undefined ? { note: textOrNull(input, "note") } : {})
      }).pipe(Effect.as({ saved: true }))
  }),
  tool({
    name: "delete_extra_income",
    kind: "write",
    label: "Eliminar un ingreso extra",
    description: "Removes an extra income entry (it can be restored from the month's history).",
    properties: { extra_income_id: S.id("the extra income entry") },
    required: ["extra_income_id"],
    run: (backend, input) => backend.deleteExtraIncome(text(input, "extra_income_id")).pipe(Effect.as({ deleted: true }))
  }),

  // ------------------------------------------------------------------ writes: base expenses
  tool({
    name: "add_base_expense",
    kind: "write",
    label: "Agregar un gasto base",
    description: "Adds a recurring \"gasto base\": months created from now on start with it. It does not touch existing months.",
    properties: {
      name: S.string("Short name."),
      amount_crc: S.colones("Monthly amount."),
      slot: S.slot,
      note: S.stringOrNull("Optional note.")
    },
    required: ["name", "amount_crc", "slot"],
    describe: (_backend, input) =>
      Effect.sync(() =>
        `Agregar el gasto base «${text(input, "name")}» por ${crc(colones(input, "amount_crc"))} cada mes, ${slotName(slot(input, "slot"))}.`
      ),
    run: (backend, input) =>
      backend.addBaseExpense({
        name: text(input, "name"),
        defaultAmountCrc: colones(input, "amount_crc"),
        periodSlot: slot(input, "slot"),
        note: textOrNull(input, "note")
      }).pipe(Effect.map((id) => ({ base_expense_id: id })))
  }),
  tool({
    name: "update_base_expense",
    kind: "write",
    label: "Cambiar un gasto base",
    description:
      "Changes a \"gasto base\": only the fields you pass change. A new name or amount also updates the linked expense in the " +
      "current and later open months, except expenses already paid or edited by hand. active=false stops it from being " +
      "added to new months. The result says how many expenses were updated in each month.",
    properties: {
      base_expense_id: S.id("the base expense"),
      name: S.string("New name."),
      amount_crc: S.colones("New monthly amount."),
      slot: S.slot,
      note: S.stringOrNull("New note; null clears it."),
      active: S.bool("false switches it off for new months; true brings it back.")
    },
    required: ["base_expense_id"],
    describe: (backend, input) =>
      Effect.map(backend.listBaseExpenses({ includeInactive: true }), (all) => {
        const b = all.find((x) => x.id === text(input, "base_expense_id"))
        const parts: Array<string> = []
        if (has(input, "name")) parts.push(`nombre «${text(input, "name")}»`)
        if (has(input, "amount_crc")) parts.push(`monto ${b !== undefined ? `${crc(b.defaultAmountCrc)} → ` : ""}${crc(colones(input, "amount_crc"))}`)
        if (has(input, "slot")) parts.push(`pasa a la ${slotName(slot(input, "slot"))}`)
        if (input.note !== undefined) parts.push(textOrNull(input, "note") === null ? "sin nota" : `nota «${textOrNull(input, "note")}»`)
        if (has(input, "active")) parts.push(bool(input, "active") ? "volver a activarlo" : "desactivarlo para los meses nuevos")
        return `Cambiar el gasto base «${b?.name ?? "?"}»: ${parts.length > 0 ? parts.join("; ") : "sin cambios"}. ` +
          "También cambia en los meses abiertos, de este en adelante."
      }),
    run: (backend, input) => {
      const id = text(input, "base_expense_id")
      return Effect.gen(function*() {
        const current = (yield* backend.listBaseExpenses({ includeInactive: true })).find((b) => b.id === id)
        if (current === undefined) return yield* Effect.fail(new BackendError({ reason: "not_found", message: `base expense ${id} not found` }))
        const fields = ["name", "amount_crc", "slot"].some((k) => has(input, k)) || input.note !== undefined
        const updated = fields
          ? yield* backend.saveBaseExpense(id, {
            name: has(input, "name") ? text(input, "name") : current.name,
            defaultAmountCrc: has(input, "amount_crc") ? colones(input, "amount_crc") : current.defaultAmountCrc,
            periodSlot: has(input, "slot") ? slot(input, "slot") : current.periodSlot,
            note: input.note !== undefined ? textOrNull(input, "note") : current.note
          })
          : []
        if (has(input, "active")) yield* backend.updateBaseExpense(id, { active: bool(input, "active") })
        return { saved: true, expenses_updated: updated.map((u) => ({ month: u.label, count: u.updatedCount })) }
      })
    }
  }),

  // ------------------------------------------------------------------ writes: months
  tool({
    name: "create_month",
    kind: "write",
    label: "Crear un mes",
    description:
      "Creates a new month from the active \"gastos base\". The salary is in US dollars; exchange_rate is the planned " +
      "colones-per-dollar rate. Look at the latest month first and reuse its salary and pattern of pay dates unless told otherwise.",
    properties: {
      label: S.string("Name of the month in Spanish, e.g. \"Enero 2027\"."),
      period_start: S.date("First day of the month."),
      salary_usd: S.number("Monthly salary in US dollars."),
      exchange_rate: S.number("Planned exchange rate, colones per dollar."),
      rate_date: S.dateOrNull("Date of that rate."),
      pay_date_30: S.date("Pay date of the 30 block."),
      pay_date_15: S.date("Pay date of the 15 block."),
      exclude_base_expense_ids: { type: "array", items: { type: "string" }, description: "Base expenses to leave out of this month." }
    },
    required: ["label", "period_start", "salary_usd", "exchange_rate", "pay_date_30", "pay_date_15"],
    describe: (_backend, input) =>
      Effect.sync(() =>
        `Crear el mes «${text(input, "label")}» con salario de $${amount(input, "salary_usd")} a ₡${amount(input, "exchange_rate")} por dólar, ` +
        `pagos el ${dayMonth(isoDate(input, "pay_date_30"))} y el ${dayMonth(isoDate(input, "pay_date_15"))}, a partir de los gastos base.`
      ),
    run: (backend, input) => {
      const exclude = input.exclude_base_expense_ids
      if (exclude !== undefined && exclude !== null && !(Array.isArray(exclude) && exclude.every((x) => typeof x === "string"))) {
        throw invalid("\"exclude_base_expense_ids\" must be a list of ids")
      }
      return backend.createMonthFromBase({
        label: text(input, "label"),
        periodStart: isoDate(input, "period_start"),
        salaryUsd: amount(input, "salary_usd"),
        exchangeRate: amount(input, "exchange_rate"),
        rateDate: isoDateOrNull(input, "rate_date"),
        payDate30: isoDate(input, "pay_date_30"),
        payDate15: isoDate(input, "pay_date_15"),
        excludeBaseIds: (exclude as ReadonlyArray<string> | null | undefined) ?? []
      }).pipe(Effect.map((id) => ({ month_id: id })))
    }
  }),
  tool({
    name: "update_month",
    kind: "write",
    label: "Cambiar los datos del mes",
    description:
      "Changes a month's header: only the fields you pass change. real_exchange_rate is the rate the salary was really " +
      "changed at (null clears it); once set, \"Quedarían\" uses it instead of the planned rate.",
    properties: {
      month_id: S.id("the month"),
      label: S.string("New name."),
      salary_usd: S.number("Salary in US dollars."),
      exchange_rate: S.number("Planned exchange rate, colones per dollar."),
      rate_date: S.dateOrNull("Date of the planned rate."),
      subscriptions_usd: { type: ["number", "null"], minimum: 0, description: "Subscriptions in dollars (informational, never in totals)." },
      pay_date_30: S.date("Pay date of the 30 block."),
      pay_date_15: S.date("Pay date of the 15 block."),
      real_exchange_rate: { type: ["number", "null"], minimum: 0, description: "Real exchange rate, colones per dollar; null clears it." },
      real_exchange_rate_date: S.dateOrNull("Date of the real rate.")
    },
    required: ["month_id"],
    describe: (backend, input) =>
      Effect.map(monthLabelOf(backend, text(input, "month_id")), (label) => {
        const parts: Array<string> = []
        if (has(input, "label")) parts.push(`nombre «${text(input, "label")}»`)
        if (has(input, "salary_usd")) parts.push(`salario $${amount(input, "salary_usd")}`)
        if (has(input, "exchange_rate")) parts.push(`tipo de cambio planeado ₡${amount(input, "exchange_rate")}`)
        if (input.subscriptions_usd !== undefined) parts.push(has(input, "subscriptions_usd") ? `suscripciones $${amount(input, "subscriptions_usd")}` : "sin suscripciones")
        if (has(input, "pay_date_30")) parts.push(`pago del 30 el ${dayMonth(isoDate(input, "pay_date_30"))}`)
        if (has(input, "pay_date_15")) parts.push(`pago del 15 el ${dayMonth(isoDate(input, "pay_date_15"))}`)
        if (input.real_exchange_rate !== undefined) {
          parts.push(has(input, "real_exchange_rate") ? `tipo de cambio real ₡${amount(input, "real_exchange_rate")}` : "quitar el tipo de cambio real")
        }
        return `Cambiar ${label}: ${parts.length > 0 ? parts.join("; ") : "sin cambios"}.`
      }),
    run: (backend, input) => {
      const monthId = text(input, "month_id")
      return Effect.gen(function*() {
        const details = ["label", "salary_usd", "exchange_rate", "pay_date_30", "pay_date_15"].some((k) => has(input, k)) ||
          input.rate_date !== undefined || input.subscriptions_usd !== undefined
        if (details) {
          const summary = yield* backend.getMonthSummary(monthId)
          const periods = yield* backend.getPayPeriods(monthId)
          const payDate = (s: Slot, key: string) => has(input, key) ? isoDate(input, key) : periods.find((p) => p.slot === s)?.payDate
          const payDate30 = payDate(30, "pay_date_30")
          const payDate15 = payDate(15, "pay_date_15")
          if (payDate30 === undefined || payDate15 === undefined) {
            return yield* Effect.fail(new BackendError({ reason: "not_found", message: "the month has no pay blocks" }))
          }
          yield* backend.updateMonthDetails(monthId, {
            label: has(input, "label") ? text(input, "label") : summary.label,
            periodStart: summary.periodStart,
            salaryUsd: has(input, "salary_usd") ? amount(input, "salary_usd") : summary.salaryUsd,
            exchangeRate: has(input, "exchange_rate") ? amount(input, "exchange_rate") : summary.exchangeRate,
            rateDate: input.rate_date !== undefined ? isoDateOrNull(input, "rate_date") : summary.rateDate,
            subsUsd: input.subscriptions_usd !== undefined
              ? (has(input, "subscriptions_usd") ? amount(input, "subscriptions_usd") : null)
              : summary.subsUsd,
            payDate30,
            payDate15
          })
        }
        if (input.real_exchange_rate !== undefined) {
          const real = has(input, "real_exchange_rate") ? amount(input, "real_exchange_rate") : null
          yield* backend.updateMonth(monthId, {
            actualRate: real,
            actualRateDate: real === null ? null : isoDateOrNull(input, "real_exchange_rate_date")
          })
        }
        return { saved: true }
      })
    }
  }),
  tool({
    name: "set_month_closed",
    kind: "write",
    label: "Cerrar o reabrir un mes",
    description: "Closes a month (read only from then on) or reopens it.",
    properties: { month_id: S.id("the month"), closed: S.bool("true closes it, false reopens it.") },
    required: ["month_id", "closed"],
    describe: (backend, input) =>
      Effect.map(monthLabelOf(backend, text(input, "month_id")), (label) => `${bool(input, "closed") ? "Cerrar" : "Reabrir"} ${label}.`),
    run: (backend, input) =>
      (bool(input, "closed") ? backend.closeMonth(text(input, "month_id")) : backend.reopenMonth(text(input, "month_id")))
        .pipe(Effect.as({ saved: true }))
  }),

  // ------------------------------------------------------------------ writes: groceries
  tool({
    name: "create_shopping_list",
    kind: "write",
    label: "Crear una lista del súper",
    description:
      "Creates a shopping list. start_from: \"empty\", \"usual_list\" (all of \"la lista de siempre\") or \"copy\" (the products " +
      "of copy_list_id). Without a name it is called after today (\"Compra del 22 dic\"). month_id and slot attach it to a " +
      "pay block of an open month; leave both out for none. Returns list_id, which add_grocery_product needs.",
    properties: {
      name: S.stringOrNull("Name in Spanish, at most 60 characters, or null for the default."),
      start_from: { type: "string", enum: ["empty", "usual_list", "copy"], description: "How it starts." },
      copy_list_id: S.stringOrNull("The list to copy, when start_from is \"copy\"."),
      month_id: S.stringOrNull("Month of the pay block it belongs to."),
      slot: S.slot
    },
    required: ["start_from"],
    describe: (backend, input) =>
      Effect.gen(function*() {
        const from = oneOf(input, "start_from", ["empty", "usual_list", "copy"])
        const name = textOrNull(input, "name")
        const block = yield* blockOf(backend, input)
        const start = from === "empty" ? "vacía" : from === "usual_list" ? "con la lista de siempre" : `copiando «${yield* listNameOf(backend, text(input, "copy_list_id"))}»`
        return `Crear la lista del súper${name !== null ? ` «${name}»` : ""} ${start}${block !== null ? `, para la ${block.text}` : ""}.`
      }),
    run: (backend, input) =>
      Effect.flatMap(blockOf(backend, input), (block) => {
        const from = oneOf(input, "start_from", ["empty", "usual_list", "copy"])
        return backend.createShoppingList({
          name: textOrNull(input, "name"),
          payPeriodId: block?.id ?? null,
          from: from === "usual_list" ? "usual" : from,
          copyOf: from === "copy" ? text(input, "copy_list_id") : null
        })
      }).pipe(Effect.map((id) => ({ list_id: id })))
  }),
  tool({
    name: "update_shopping_list",
    kind: "write",
    label: "Cambiar una lista del súper",
    description:
      "Renames an open shopping list and / or changes the pay block it belongs to: month_id and slot attach it to that " +
      "block (of an open month); detach=true leaves it in none. Only what you pass changes.",
    properties: {
      list_id: S.id("the shopping list"),
      name: S.stringOrNull("New name, at most 60 characters."),
      month_id: S.stringOrNull("Month of the pay block."),
      slot: S.slot,
      detach: S.bool("true: not attached to any pay block.")
    },
    required: ["list_id"],
    describe: (backend, input) =>
      Effect.gen(function*() {
        const current = yield* listNameOf(backend, text(input, "list_id"))
        const block = yield* blockOf(backend, input)
        const parts = [
          has(input, "name") ? `nombre «${text(input, "name")}»` : undefined,
          block !== null ? `asignarla a la ${block.text}` : has(input, "detach") && bool(input, "detach") ? "dejarla sin asignar a un pago" : undefined
        ].filter((x) => x !== undefined)
        return `Cambiar la lista «${current}»: ${parts.length > 0 ? parts.join("; ") : "sin cambios"}.`
      }),
    run: (backend, input) =>
      Effect.gen(function*() {
        const listId = text(input, "list_id")
        const { list } = yield* backend.getShoppingList(listId)
        const block = yield* blockOf(backend, input)
        yield* backend.updateShoppingList(listId, {
          name: has(input, "name") ? text(input, "name") : list.name,
          payPeriodId: block !== null ? block.id : has(input, "detach") && bool(input, "detach") ? null : list.payPeriodId
        })
        return { saved: true }
      })
  }),
  tool({
    name: "set_shopping_list_deleted",
    kind: "write",
    label: "Eliminar o restaurar una lista del súper",
    description: "Deletes an open shopping list (it can be restored), or restores a deleted one. Finished lists stay.",
    properties: { list_id: S.id("the shopping list"), deleted: S.bool("true deletes it, false restores it.") },
    required: ["list_id", "deleted"],
    describe: (backend, input) =>
      Effect.map(listNameOf(backend, text(input, "list_id")), (name) =>
        `${bool(input, "deleted") ? "Eliminar" : "Restaurar"} la lista del súper «${name}».`),
    run: (backend, input) =>
      (bool(input, "deleted") ? backend.deleteShoppingList(text(input, "list_id")) : backend.restoreShoppingList(text(input, "list_id")))
        .pipe(Effect.as({ saved: true }))
  }),
  tool({
    name: "add_grocery_product",
    kind: "write",
    label: "Agregar un producto al súper",
    description:
      "Adds one product. where: \"list\" (the open list list_id), \"usual_list\" (\"la lista de siempre\", for lists made from " +
      "now on) or \"both\". With only a name, the quantity and price it was last known by are used. quantity is free text; " +
      "when it is a plain number (\"4\") the line costs quantity x unit price. A product already on the list is refused: " +
      "change its line instead.",
    properties: {
      where: { type: "string", enum: ["list", "usual_list", "both"], description: "Where to add it." },
      list_id: S.stringOrNull("The open list (for \"list\" and \"both\")."),
      name: S.string("Product name."),
      quantity: S.stringOrNull("Quantity as written on a list: \"4\", \"2 kg\", \"cartón de 30\"."),
      unit_price_crc: { type: ["integer", "null"], minimum: 0, description: "Estimated price of one unit, whole colones." },
      note: S.stringOrNull("Optional note (brand, size)."),
      store: STORE_PROPERTY
    },
    required: ["where", "name"],
    describe: (backend, input) =>
      Effect.gen(function*() {
        const where = oneOf(input, "where", ["list", "usual_list", "both"])
        const p = productOf(input)
        const target = where === "usual_list"
          ? "a la lista de siempre"
          : `a la lista «${yield* listNameOf(backend, text(input, "list_id"))}»${where === "both" ? " y a la lista de siempre" : ""}`
        return `Agregar «${p.name}»${p.quantity !== null ? ` (${p.quantity})` : ""}${p.unitPriceCrc !== null ? ` a ${crc(p.unitPriceCrc)} la unidad` : ""} ${target}${storeText(input)}.`
      }),
    run: (backend, input) => {
      const where = oneOf(input, "where", ["list", "usual_list", "both"])
      return Effect.flatMap(productWithStore(backend, input), (product): Effect.Effect<unknown, BackendError> =>
        where === "usual_list"
          ? Effect.map(backend.addUsualProduct(product), (id) => ({ usual_item_id: id }))
          : Effect.map(backend.addToShoppingList(text(input, "list_id"), product, where === "both"), (id) => ({ line_id: id })))
    }
  }),
  tool({
    name: "update_grocery_product",
    kind: "write",
    label: "Cambiar un producto del súper",
    description:
      "Changes a product: a line of an open list (list_id and line_id) or a product of the usual list (usual_item_id). name, " +
      "quantity, unit_price_crc and note are saved as given: pass the current values for what should stay. store is " +
      "optional: on the usual list it is where the product is bought from now on (open lists follow); on a line it is for " +
      "that list only.",
    properties: {
      list_id: S.stringOrNull("The list the line is on."),
      line_id: S.stringOrNull("A line of that list."),
      usual_item_id: S.stringOrNull("A product of the usual list."),
      name: S.string("Product name."),
      quantity: S.stringOrNull("Quantity as written on a list."),
      unit_price_crc: { type: ["integer", "null"], minimum: 0, description: "Estimated price of one unit, whole colones." },
      note: S.stringOrNull("Note."),
      store: STORE_PROPERTY
    },
    required: ["name", "quantity", "unit_price_crc", "note"],
    describe: (backend, input) =>
      Effect.gen(function*() {
        const p = productOf(input)
        const ref = productRef(input)
        const where = "usualId" in ref ? "en la lista de siempre" : `en la lista «${yield* listNameOf(backend, ref.listId)}»`
        return `Dejar «${p.name}»${p.quantity !== null ? ` (${p.quantity})` : ""}${p.unitPriceCrc !== null ? ` a ${crc(p.unitPriceCrc)} la unidad` : " sin precio"} ${where}${storeText(input)}.`
      }),
    run: (backend, input) => {
      const ref = productRef(input)
      return Effect.flatMap(productWithStore(backend, input), (product) =>
        "usualId" in ref ? backend.updateUsualProduct(ref.usualId, product) : backend.updateShoppingLine(ref.lineId, product))
        .pipe(Effect.as({ saved: true }))
    }
  }),
  tool({
    name: "remove_grocery_product",
    kind: "write",
    label: "Quitar un producto del súper",
    description:
      "Takes a product off: a line of one open list (list_id and line_id), or a product of the usual list (usual_item_id), " +
      "which does not touch the lists already made.",
    properties: {
      list_id: S.stringOrNull("The list the line is on."),
      line_id: S.stringOrNull("A line of that list."),
      usual_item_id: S.stringOrNull("A product of the usual list.")
    },
    required: [],
    describe: (backend, input) => {
      const ref = productRef(input)
      return "usualId" in ref
        ? Effect.map(backend.getUsualList, (l) => `Quitar «${l.items.find((i) => i.id === ref.usualId)?.name ?? "?"}» de la lista de siempre.`)
        : Effect.map(backend.getShoppingList(ref.listId), (d) => `Quitar «${lineNameOf(d, ref.lineId)}» de la lista «${d.list.name}».`)
    },
    run: (backend, input) => {
      const ref = productRef(input)
      return ("usualId" in ref ? backend.setUsualProductActive(ref.usualId, false) : backend.removeShoppingLine(ref.lineId))
        .pipe(Effect.as({ removed: true }))
    }
  }),
  tool({
    name: "set_grocery_in_cart",
    kind: "write",
    label: "Marcar un producto en el carrito",
    description: "Ticks (in the cart) or unticks a line of an open list.",
    properties: { list_id: S.id("the list"), line_id: S.id("the line"), in_cart: S.bool("true = in the cart.") },
    required: ["list_id", "line_id", "in_cart"],
    describe: (backend, input) =>
      Effect.map(backend.getShoppingList(text(input, "list_id")), (d) =>
        `${bool(input, "in_cart") ? "Marcar en el carrito" : "Sacar del carrito"} «${lineNameOf(d, text(input, "line_id"))}» de la lista «${d.list.name}».`),
    run: (backend, input) =>
      backend.setLineChecked(text(input, "line_id"), bool(input, "in_cart")).pipe(Effect.as({ saved: true }))
  }),

  // ------------------------------------------------------------------ writes: notes, undo
  tool({
    name: "add_note",
    kind: "write",
    label: "Agregar una nota",
    description: "Sticks a paper note on a month's board or on an open shopping list's board (max 500 characters).",
    properties: {
      board: { type: "string", enum: ["month", "shopping_list"], description: "Which kind of board." },
      board_id: S.string("The month_id or the list_id."),
      text: S.string("The note, in Spanish."),
      color: { type: "string", enum: NOTE_COLORS.map((c) => c.key), description: "Paper colour (default yellow)." }
    },
    required: ["board", "board_id", "text"],
    describe: (_backend, input) =>
      Effect.sync(() =>
        `Agregar la nota «${text(input, "text")}» ${oneOf(input, "board", ["month", "shopping_list"]) === "month" ? "en el mes" : "en la lista del súper"}.`
      ),
    run: (backend, input) =>
      backend.addNote(noteScope(input), { body: text(input, "text"), color: toNoteColor(input.color) })
        .pipe(Effect.map((id) => ({ note_id: id })))
  }),
  tool({
    name: "set_note_done",
    kind: "write",
    label: "Marcar una nota",
    description: "Marks a note done (\"lista\") or reopens it.",
    properties: { note_id: S.id("the note"), done: S.bool("true = done.") },
    required: ["note_id", "done"],
    describe: (backend, input) =>
      Effect.map(backend.getNote(text(input, "note_id")), (n) =>
        `${bool(input, "done") ? "Marcar como lista" : "Reabrir"} la nota «${n.body.length > 60 ? `${n.body.slice(0, 60)}…` : n.body}».`),
    run: (backend, input) => backend.setNoteDone(text(input, "note_id"), bool(input, "done")).pipe(Effect.as({ saved: true }))
  }),
  tool({
    name: "undo_change",
    kind: "write",
    label: "Deshacer un cambio",
    description:
      "Undoes one change from a month's history (get_month_history gives the change_id). Refused when the same data " +
      "changed again afterwards: undo the newest change first.",
    properties: { change_id: { type: "integer", description: "The change to undo." } },
    required: ["change_id"],
    describe: (backend, input) =>
      Effect.map(backend.getChange(amount(input, "change_id")), (h) =>
        `Deshacer el cambio de ${h.changedByName ?? "alguien"} en «${h.rowName ?? h.tableName}».`),
    run: (backend, input) => Effect.map(backend.undoChange(amount(input, "change_id")), (id) => ({ undo_change_id: id }))
  }),

  // ------------------------------------------------------------------ memory
  tool({
    name: "remember",
    kind: "memory",
    label: "Recordar",
    description:
      "Saves one durable fact about how this household manages money, so future conversations start knowing it: a " +
      "preference, a habit, a goal, a decision and its reason. One fact per call, in Spanish, self-contained, max " +
      `${MEMORY_MAX_LENGTH} characters. Not for numbers that live in the budget (read those fresh) and not for one-off chat.`,
    properties: { fact: S.string("The fact to remember.") },
    required: ["fact"],
    run: (backend, input) => Effect.map(backend.addAssistantMemory(text(input, "fact")), (id) => ({ memory_id: id }))
  }),
  tool({
    name: "forget",
    kind: "memory",
    label: "Olvidar",
    description: "Removes a remembered fact that is wrong or no longer true (memory ids are in the conversation's context).",
    properties: { memory_id: S.id("the remembered fact") },
    required: ["memory_id"],
    run: (backend, input) => backend.deleteAssistantMemory(text(input, "memory_id")).pipe(Effect.as({ forgotten: true }))
  })
]

const byName = new Map(ASSISTANT_TOOLS.map((t) => [t.name, t]))
export const findTool = (name: string): AssistantTool | undefined => byName.get(name)

const asInput = (input: unknown): ToolInput =>
  typeof input === "object" && input !== null && !Array.isArray(input) ? (input as ToolInput) : {}

const asBackendError = (cause: Cause.Cause<unknown>): BackendError => {
  const error = Cause.squash(cause)
  return error instanceof BackendError ? error : invalid(error instanceof Error ? error.message : String(error))
}

/**
 * Runs a tool. A bad input (the checks above throw while reading it, wherever that happens)
 * fails like any other BackendError, so the model is told and can correct itself.
 */
export const runTool = (backend: BackendShape, name: string, input: unknown): Effect.Effect<unknown, BackendError> =>
  Effect.suspend(() => {
    const t = findTool(name)
    return t === undefined ? Effect.fail(invalid(`unknown tool ${name}`)) : t.run(backend, asInput(input))
  }).pipe(Effect.catchCause((cause) => Effect.fail(asBackendError(cause))))

/** The Spanish line for a write call; the tool's label when the row cannot be read. */
export const describeCall = (backend: BackendShape, name: string, input: unknown): Effect.Effect<string> => {
  const t = findTool(name)
  if (t === undefined) return Effect.succeed(name)
  const fallback = `${t.label}.`
  const describe = t.describe
  if (describe === undefined) return Effect.succeed(fallback)
  return Effect.suspend(() => describe(backend, asInput(input))).pipe(Effect.catchCause(() => Effect.succeed(fallback)))
}
