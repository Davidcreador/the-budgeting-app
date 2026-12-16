// Every screen's URL. Hash routes (BrowserRouter.layerHash): "#/mes/<id>", so the static
// build works on any host without rewrites. Build links with AppRoute.X.href(...), never by hand.
import { Route } from "@effect/ui"
import { Schema } from "effect"

const monthParams = { params: { monthId: Schema.String } }
/** Where "Volver" goes on screens that are not inside one month: the month it was opened from. */
const fromMonth = { mes: Schema.optional(Schema.String) }

/** Historial filter chips, as they appear in the URL. */
export const HistoryFilter = Schema.Literals(["agregados", "cambios", "eliminados", "notas"])
export type HistoryFilter = typeof HistoryFilter.Type

export const AppRoute = Route.union({
  /** The latest month, or the empty state. */
  Home: Route.make("/"),
  SignIn: Route.make("/entrar"),
  /** The signed-in person's account: choose or change the password. */
  Account: Route.make("/cuenta"),
  // "Súper": the supermarket list. More specific routes first.
  /** Add a product to the trip in progress. */
  GroceryAdd: Route.make("/super/agregar"),
  /** One line of the trip in progress. */
  GroceryTripItem: Route.make("/super/producto/:lineId", { params: { lineId: Schema.String } }),
  GroceryFinish: Route.make("/super/terminar"),
  GroceryListNew: Route.make("/super/lista/nuevo"),
  /** One product of the usual list. */
  GroceryListItem: Route.make("/super/lista/:itemId", { params: { itemId: Schema.String } }),
  /** The usual list ("lista de siempre"). */
  GroceryList: Route.make("/super/lista"),
  /** One finished trip: what was bought, what was not, what was paid. */
  GroceryPastTrip: Route.make("/super/compras/:tripId", { params: { tripId: Schema.String } }),
  /** The finished trips ("Compras anteriores"). */
  GroceryHistory: Route.make("/super/compras"),
  /** A new note on the trip in progress. */
  GroceryNoteNew: Route.make("/super/notas/nueva"),
  /** One note of a trip (open it, change it, mark it "lista", delete it, its history). */
  GroceryNote: Route.make("/super/notas/:noteId", { params: { noteId: Schema.String } }),
  /** The trip in progress: the checklist. */
  Groceries: Route.make("/super"),
  /** What the assistant has cost, its mode and what it remembers. */
  AssistantSettings: Route.make("/asistente/ajustes"),
  /** The conversation with the finance assistant. */
  Assistant: Route.make("/asistente"),
  /** "Más": the places that are not in the bottom bar (history, base expenses, every month, account). */
  More: Route.make("/mas"),
  NewMonth: Route.make("/nuevo-mes"),
  /** Every month with its state and "Quedarían". */
  Months: Route.make("/meses"),
  NewBaseExpense: Route.make("/gastos-base/nuevo", { search: fromMonth }),
  EditBaseExpense: Route.make("/gastos-base/:baseId", { params: { baseId: Schema.String }, search: fromMonth }),
  BaseExpenses: Route.make("/gastos-base", { search: fromMonth }),
  // More specific month routes first.
  /** `filtro` preselects a chip; `cambio` shows one change and the undo linked to it. */
  MonthHistory: Route.make("/mes/:monthId/historial", {
    params: { monthId: Schema.String },
    search: { filtro: Schema.optional(HistoryFilter), cambio: Schema.optional(Schema.String) }
  }),
  AddExpense: Route.make("/mes/:monthId/agregar", {
    params: { monthId: Schema.String },
    search: { slot: Schema.optional(Schema.Literals(["30", "15"])) }
  }),
  EditExpense: Route.make("/mes/:monthId/gasto/:expenseId", {
    params: { monthId: Schema.String, expenseId: Schema.String }
  }),
  EditExtra: Route.make("/mes/:monthId/extra/:extraId", {
    params: { monthId: Schema.String, extraId: Schema.String }
  }),
  AddExtra: Route.make("/mes/:monthId/extra", monthParams),
  /** A new note on the month's board. */
  MonthNoteNew: Route.make("/mes/:monthId/notas/nueva", monthParams),
  /** One note of the month (open it, change it, mark it "lista", delete it, its history). */
  MonthNote: Route.make("/mes/:monthId/notas/:noteId", { params: { monthId: Schema.String, noteId: Schema.String } }),
  RealRate: Route.make("/mes/:monthId/tipo-de-cambio", monthParams),
  EditMonth: Route.make("/mes/:monthId/editar", monthParams),
  CloseMonth: Route.make("/mes/:monthId/cerrar", monthParams),
  Compare: Route.make("/mes/:monthId/comparar", monthParams),
  /** `efecto=cierre`: the month was just closed; the Mes screen plays the closing effect once. */
  Month: Route.make("/mes/:monthId", {
    params: { monthId: Schema.String },
    search: { efecto: Schema.optional(Schema.Literals(["cierre"])) }
  }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
