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
  oneOf(input, "board", ["month", "shopping_trip"]) === "month"
    ? { kind: "month", monthId: text(input, "board_id") }
    : { kind: "trip", tripId: text(input, "board_id") }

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

const STORE_PROPERTY = {
  type: ["string", "null"],
  description:
    "Supermarket it is bought at, by name as listed in get_groceries (\"PriceSmart\", \"Maxi Palí\", \"Más x Menos\"); " +
    "null for none. Leave it out to keep the one the product has."
}

/** The supermarket named in `store`: its id, null for none, undefined when the input leaves it out. */
const storeIdOf = (backend: BackendShape, input: ToolInput): Effect.Effect<string | null | undefined, BackendError> => {
  if (input.store === undefined) return Effect.succeed(undefined)
  const name = textOrNull(input, "store")
  if (name === null) return Effect.succeed(null)
  const plain = (v: string) => v.normalize("NFD").replace(/[^a-zA-Z0-9]/g, "").toLowerCase()
  return Effect.flatMap(backend.listGroceryStores, (stores) => {
    const found = stores.find((st) => plain(st.name) === plain(name))
    return found === undefined
      ? Effect.fail(invalid(`no supermarket named "${name}"; the supermarkets are: ${stores.map((st) => st.name).join(", ")}`))
      : Effect.succeed(found.id)
  })
}

const storeTotals = (
  stores: ReadonlyArray<{
    readonly storeName: string | null
    readonly itemCount: number
    readonly checkedCount: number
    readonly totalEstimated: number
    readonly inCart: number
  }>
) =>
  stores.map((st) => ({
    store: st.storeName,
    lines: st.itemCount,
    in_cart: st.checkedCount,
    estimated_total_crc: st.totalEstimated,
    estimated_in_cart_crc: st.inCart
  }))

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
    name: "get_groceries",
    kind: "read",
    label: "la lista del súper",
    description:
      "The supermarket (\"Súper\"): the shopping trip in progress with each line (in the cart or not) and the usual list " +
      "every new trip starts from. A line's price is quantity x unit price when the quantity is a plain number. Each " +
      "product has the supermarket it is bought at (store, null = none); by_store splits the estimate per supermarket.",
    properties: {},
    required: [],
    run: (backend) =>
      Effect.all({ trip: backend.getGroceryTrip, list: backend.getGroceryList, stores: backend.listGroceryStores }).pipe(
        Effect.map(({ list, stores, trip }) => ({
          supermarkets: stores.map((st) => st.name),
          trip_in_progress: {
            trip_id: trip.id,
            started_at: trip.startedAt,
            total_estimated_crc: trip.totalEstimated,
            in_cart_crc: trip.inCart,
            left_to_buy_crc: trip.leftToBuy,
            by_store: storeTotals(trip.stores),
            lines: trip.items.map((i) => ({
              trip_line_id: i.id,
              name: i.name,
              quantity: i.quantity,
              unit_price_crc: i.unitPriceCrc,
              price_crc: i.priceCrc,
              in_cart: i.checkedAt !== null,
              from_usual_list: i.itemId !== null,
              store: i.storeName,
              note: i.note
            }))
          },
          usual_list: {
            total_estimated_crc: list.totalEstimated,
            by_store: storeTotals(list.stores),
            products: list.items.map((i) => ({
              usual_item_id: i.id,
              name: i.name,
              quantity: i.quantity,
              unit_price_crc: i.unitPriceCrc,
              price_crc: i.priceCrc,
              note: i.note
            }))
          }
        }))
      )
  }),
  tool({
    name: "get_shopping_history",
    kind: "read",
    label: "las compras anteriores",
    description:
      "Finished shopping trips, newest first: when, how much was estimated, what was paid at the till, and the expense it " +
      "was noted on. Pass trip_id to also get that trip's lines.",
    properties: { trip_id: S.stringOrNull("A finished trip to see line by line, or null for the list of trips.") },
    required: [],
    run: (backend, input) => {
      const pastTrip = (t: {
        readonly id: string
        readonly finishedAt: string
        readonly finishedByName: string | null
        readonly paidCrc: number | null
        readonly expenseName: string | null
        readonly monthLabel: string | null
        readonly itemCount: number
        readonly checkedCount: number
        readonly totalEstimated: number
        readonly inCart: number
      }) => ({
        trip_id: t.id,
        finished_at: t.finishedAt,
        finished_by: t.finishedByName,
        paid_crc: t.paidCrc,
        noted_on_expense: t.expenseName,
        month: t.monthLabel,
        lines: t.itemCount,
        bought: t.checkedCount,
        estimated_total_crc: t.totalEstimated,
        estimated_bought_crc: t.inCart
      })
      const tripId = textOrNull(input, "trip_id")
      return tripId === null
        ? Effect.map(backend.listGroceryHistory, (trips) => trips.map(pastTrip))
        : Effect.map(backend.getGroceryPastTrip(tripId), (d) => ({
          ...pastTrip(d.trip),
          by_store: storeTotals(d.stores),
          items: d.items.map((i) => ({
            name: i.name,
            store: i.storeName,
            quantity: i.quantity,
            unit_price_crc: i.unitPriceCrc,
            price_crc: i.priceCrc,
            bought: i.checkedAt !== null
          }))
        }))
    }
  }),
  tool({
    name: "get_notes",
    kind: "read",
    label: "las notas",
    description: "The paper notes on a month's board or on a shopping trip's board (open and done).",
    properties: {
      board: { type: "string", enum: ["month", "shopping_trip"], description: "Which kind of board." },
      board_id: S.string("The month_id or the trip_id.")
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
    name: "add_grocery_product",
    kind: "write",
    label: "Agregar un producto al súper",
    description:
      "Adds a product to the supermarket. where: \"this_trip\" (only the trip in progress), \"usual_list\" (every future " +
      "trip, not this one) or \"both\". quantity is free text; when it is a plain number (\"4\") the line costs quantity x " +
      "unit price.",
    properties: {
      where: { type: "string", enum: ["this_trip", "usual_list", "both"], description: "Where to add it." },
      name: S.string("Product name."),
      quantity: S.stringOrNull("Quantity as written on a list: \"4\", \"2 kg\", \"cartón de 30\"."),
      unit_price_crc: { type: ["integer", "null"], minimum: 0, description: "Estimated price of one unit, whole colones." },
      note: S.stringOrNull("Optional note (brand, size)."),
      store: STORE_PROPERTY
    },
    required: ["where", "name"],
    describe: (_backend, input) =>
      Effect.sync(() => {
        const where = oneOf(input, "where", ["this_trip", "usual_list", "both"])
        const quantity = textOrNull(input, "quantity")
        const price = colonesOrNull(input, "unit_price_crc")
        return `Agregar «${text(input, "name")}»${quantity !== null ? ` (${quantity})` : ""}${price !== null ? ` a ${crc(price)} la unidad` : ""} ` +
          (where === "this_trip" ? "a la compra de hoy" : where === "usual_list" ? "a la lista de siempre" : "a la compra de hoy y a la lista de siempre") +
          (has(input, "store") ? `, para ${text(input, "store")}.` : ".")
      }),
    run: (backend, input) => {
      const where = oneOf(input, "where", ["this_trip", "usual_list", "both"])
      const product = {
        name: text(input, "name"),
        quantity: textOrNull(input, "quantity"),
        unitPriceCrc: colonesOrNull(input, "unit_price_crc"),
        note: textOrNull(input, "note")
      }
      return Effect.flatMap(storeIdOf(backend, input), (storeId): Effect.Effect<unknown, BackendError> =>
        where === "usual_list"
          ? Effect.map(backend.addGroceryItem({ ...product, storeId }), (id) => ({ usual_item_id: id }))
          : Effect.map(backend.addGroceryToTrip({ ...product, storeId }, where === "both"), (id) => ({ trip_line_id: id })))
    }
  }),
  tool({
    name: "update_grocery_product",
    kind: "write",
    label: "Cambiar un producto del súper",
    description:
      "Changes a product. Give trip_line_id (a line of the trip in progress) or usual_item_id (a product of the usual " +
      "list). name, quantity, unit_price_crc and note are saved as given: pass the current values for what should stay. " +
      "store is optional. On the usual list it is where the product is bought from now on (the trip in progress follows); " +
      "on a trip line it is for this trip only.",
    properties: {
      trip_line_id: S.stringOrNull("A line of the trip in progress."),
      usual_item_id: S.stringOrNull("A product of the usual list."),
      name: S.string("Product name."),
      quantity: S.stringOrNull("Quantity as written on a list."),
      unit_price_crc: { type: ["integer", "null"], minimum: 0, description: "Estimated price of one unit, whole colones." },
      note: S.stringOrNull("Note."),
      store: STORE_PROPERTY
    },
    required: ["name", "quantity", "unit_price_crc", "note"],
    describe: (_backend, input) =>
      Effect.sync(() => {
        const quantity = textOrNull(input, "quantity")
        const price = colonesOrNull(input, "unit_price_crc")
        return `Dejar «${text(input, "name")}»${quantity !== null ? ` (${quantity})` : ""}${price !== null ? ` a ${crc(price)} la unidad` : " sin precio"} ` +
          (has(input, "trip_line_id") ? "en la compra de hoy" : "en la lista de siempre") +
          (input.store === undefined ? "." : has(input, "store") ? `, para ${text(input, "store")}.` : ", sin supermercado.")
      }),
    run: (backend, input) => {
      const product = {
        name: text(input, "name"),
        quantity: textOrNull(input, "quantity"),
        unitPriceCrc: colonesOrNull(input, "unit_price_crc"),
        note: textOrNull(input, "note")
      }
      const line = textOrNull(input, "trip_line_id")
      const item = textOrNull(input, "usual_item_id")
      if ((line === null) === (item === null)) throw invalid("give exactly one of trip_line_id or usual_item_id")
      return Effect.flatMap(storeIdOf(backend, input), (storeId) => {
        const changed = storeId === undefined ? product : { ...product, storeId }
        return line !== null ? backend.updateGroceryTripItem(line, changed) : backend.updateGroceryItem(item as string, changed)
      }).pipe(Effect.as({ saved: true }))
    }
  }),
  tool({
    name: "remove_grocery_product",
    kind: "write",
    label: "Quitar un producto del súper",
    description:
      "Takes a product off. trip_line_id removes that line from the trip in progress only; usual_item_id removes the " +
      "product from the usual list (future trips).",
    properties: {
      trip_line_id: S.stringOrNull("A line of the trip in progress."),
      usual_item_id: S.stringOrNull("A product of the usual list.")
    },
    required: [],
    describe: (backend, input) => {
      const line = textOrNull(input, "trip_line_id")
      const item = textOrNull(input, "usual_item_id")
      return line !== null
        ? Effect.map(backend.getGroceryTrip, (trip) => `Quitar «${trip.items.find((i) => i.id === line)?.name ?? "?"}» de la compra de hoy.`)
        : Effect.map(backend.getGroceryList, (list) => `Quitar «${list.items.find((i) => i.id === item)?.name ?? "?"}» de la lista de siempre.`)
    },
    run: (backend, input) => {
      const line = textOrNull(input, "trip_line_id")
      const item = textOrNull(input, "usual_item_id")
      if ((line === null) === (item === null)) throw invalid("give exactly one of trip_line_id or usual_item_id")
      return (line !== null ? backend.removeGroceryTripItem(line) : backend.setGroceryItemActive(item as string, false))
        .pipe(Effect.as({ removed: true }))
    }
  }),
  tool({
    name: "set_grocery_in_cart",
    kind: "write",
    label: "Marcar un producto en el carrito",
    description: "Ticks (in the cart) or unticks a line of the trip in progress.",
    properties: { trip_line_id: S.id("the trip line"), in_cart: S.bool("true = in the cart.") },
    required: ["trip_line_id", "in_cart"],
    describe: (backend, input) =>
      Effect.map(backend.getGroceryTrip, (trip) =>
        `${bool(input, "in_cart") ? "Marcar en el carrito" : "Sacar del carrito"} «${trip.items.find((i) => i.id === text(input, "trip_line_id"))?.name ?? "?"}».`),
    run: (backend, input) =>
      backend.setGroceryChecked(text(input, "trip_line_id"), bool(input, "in_cart")).pipe(Effect.as({ saved: true }))
  }),

  // ------------------------------------------------------------------ writes: notes, undo
  tool({
    name: "add_note",
    kind: "write",
    label: "Agregar una nota",
    description: "Sticks a paper note on a month's board or on the shopping trip's board (max 500 characters).",
    properties: {
      board: { type: "string", enum: ["month", "shopping_trip"], description: "Which kind of board." },
      board_id: S.string("The month_id or the trip_id."),
      text: S.string("The note, in Spanish."),
      color: { type: "string", enum: NOTE_COLORS.map((c) => c.key), description: "Paper colour (default yellow)." }
    },
    required: ["board", "board_id", "text"],
    describe: (_backend, input) =>
      Effect.sync(() =>
        `Agregar la nota «${text(input, "text")}» ${oneOf(input, "board", ["month", "shopping_trip"]) === "month" ? "en el mes" : "en la compra"}.`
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
