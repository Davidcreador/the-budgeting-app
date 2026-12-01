// Every screen's URL. Hash routes (BrowserRouter.layerHash): "#/mes/<id>", so the static
// build works on any host without rewrites. Build links with AppRoute.X.href(...), never by hand.
import { Route } from "@effect/ui"
import { Schema } from "effect"

const monthParams = { params: { monthId: Schema.String } }

export const AppRoute = Route.union({
  /** The latest month, or the empty state. */
  Home: Route.make("/"),
  SignIn: Route.make("/entrar"),
  NewMonth: Route.make("/nuevo-mes"),
  // More specific month routes first.
  MonthHistory: Route.make("/mes/:monthId/historial", monthParams),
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
  RealRate: Route.make("/mes/:monthId/tipo-de-cambio", monthParams),
  EditMonth: Route.make("/mes/:monthId/editar", monthParams),
  CloseMonth: Route.make("/mes/:monthId/cerrar", monthParams),
  Compare: Route.make("/mes/:monthId/comparar", monthParams),
  Month: Route.make("/mes/:monthId", monthParams),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
