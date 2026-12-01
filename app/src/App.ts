// Root component: holds the route and the signed-in user, guards every screen behind
// sign-in, draws the account bar (local user switcher / sign out) and picks the page.
//
// To add a screen: add its route in routes.ts, write the page under pages/<url folders>/,
// and replace its PlaceholderPage branch in `view` below (see app/README.md).
import { Backend, type BackendMode } from "#backend/Backend"
import { BackendError, HistoryEntry, User } from "#domain/Budget"
import { errorText } from "#domain/Errors"
import { time, whenShort } from "#domain/Format"
import { remoteChangeText } from "#domain/HistoryText"
import { ListLocalUsers } from "#queries/BudgetQueries"
import { Command, Component, Head, Router, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Effect, Option, Result, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { HomePage } from "./pages/HomePage.ts"
import { SignInPage } from "./pages/entrar/SignInPage.ts"
import { AddExpensePage } from "./pages/mes/agregar/AddExpensePage.ts"
import { EditMonthPage } from "./pages/mes/editar/EditMonthPage.ts"
import { ExtraPage } from "./pages/mes/extra/ExtraPage.ts"
import { EditExpensePage } from "./pages/mes/gasto/EditExpensePage.ts"
import { RealRatePage } from "./pages/mes/tipo-de-cambio/RealRatePage.ts"
import { MonthPage } from "./pages/mes/MonthPage.ts"
import { NewMonthPage } from "./pages/nuevo-mes/NewMonthPage.ts"
import { PlaceholderPage } from "./pages/PlaceholderPage.ts"
import { BaseExpenseEditPage } from "./pages/gastos-base/BaseExpenseEditPage.ts"
import { BaseExpensesPage } from "./pages/gastos-base/BaseExpensesPage.ts"
import { MonthsPage } from "./pages/meses/MonthsPage.ts"
import { CloseMonthPage } from "./pages/mes/cerrar/CloseMonthPage.ts"
import { ComparePage } from "./pages/mes/comparar/ComparePage.ts"
import { HistoryPage } from "./pages/mes/historial/HistoryPage.ts"
import { AppRoute } from "./routes.ts"

const AppNavigation = Router.navigable(AppRoute)

const AppProps = Schema.Struct({
  route: AppRoute,
  mode: Schema.Literals(["local", "supabase"]),
  user: Schema.NullOr(User),
  /** Why the current session was refused, if it was (e.g. no household profile). */
  authNotice: Schema.NullOr(Schema.String)
})

/**
 * Root props, read when the app mounts: route, backend mode and current user (a stored
 * Supabase session is restored here). `linkNotice`: a failed magic link (pwa/authRedirect.ts).
 */
export const appProps = (linkNotice: string | null = null) => Effect.gen(function*() {
  const route = yield* Router.currentRoute(AppRoute)
  const backend = yield* Backend
  const current = yield* Effect.result(backend.currentUser)
  const mode: BackendMode = backend.mode
  return {
    route,
    mode,
    user: current._tag === "Success" ? Option.getOrNull(current.success) : null,
    authNotice: current._tag === "Failure" ? errorText(current.failure) : linkNotice
  }
})

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ChangedUser: { user: Schema.NullOr(User) },
  ClickedSwitchUser: { userId: Schema.String },
  ClickedSignOut: {},
  CompletedAccountAction: {},
  FailedAccountAction: { error: BackendError },
  ReceivedRemoteChange: { changeId: Schema.Number },
  LoadedRemoteChange: { entry: HistoryEntry },
  FailedLoadRemoteChange: {},
  ClickedDismissUpdate: {},
  ChangedConnection: { online: Schema.Boolean, cachedAt: Schema.NullOr(Schema.String) }
})

/** The history row of a change the other person made (for the "Actualizado" notice). */
export class LoadRemoteChange extends Command.Service<LoadRemoteChange>()("budget/LoadRemoteChange", {
  args: { changeId: Schema.Number },
  success: AppMessage,
  // One operation can write several rows: only the last one is shown.
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ changeId }) =>
      backend.getChange(changeId).pipe(
        Effect.match({
          onSuccess: (entry) => AppMessage.LoadedRemoteChange({ entry }),
          onFailure: () => AppMessage.FailedLoadRemoteChange()
        })
      )
    )
  )
}

export class SwitchUser extends Command.Service<SwitchUser>()("auth/SwitchUser", {
  args: { userId: Schema.String },
  success: AppMessage
}) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => ({ userId }) =>
      backend.signInAs(userId).pipe(
        Effect.match({
          onSuccess: () => AppMessage.CompletedAccountAction(),
          onFailure: (error) => AppMessage.FailedAccountAction({ error })
        })
      )
    )
  )
}

export class SignOut extends Command.Service<SignOut>()("auth/SignOut", { success: AppMessage }) {
  static readonly layer = this.toLayer(
    Backend.useSync((backend) => () =>
      backend.signOut.pipe(
        Effect.match({
          onSuccess: () => AppMessage.CompletedAccountAction(),
          onFailure: (error) => AppMessage.FailedAccountAction({ error })
        })
      )
    )
  )
}

const AppDef = Html.component({
  name: "App",
  props: AppProps,
  model: Schema.Struct({
    route: AppRoute,
    user: Schema.NullOr(User),
    error: Schema.NullOr(BackendError),
    /** The last change the other person made while this screen was open ("Actualizado"). */
    update: Schema.NullOr(HistoryEntry),
    connection: Schema.Struct({ online: Schema.Boolean, cachedAt: Schema.NullOr(Schema.String) })
  }),
  message: AppMessage,
  queries: {
    users: { query: ListLocalUsers, args: ({ props }) => (props.mode === "local" ? {} : undefined) }
  }
})

const AccountBar = AppDef.fragment((h, user: User) => {
  const others = AsyncResult.isSuccess(h.queries.users)
    ? h.queries.users.value.filter((u) => u.id !== user.id)
    : []
  return h.nav.class("account-bar").attr("aria-label", "Cuenta").attr("data-testid", "account-bar").children(
    h.span.children(
      h.props.mode === "local" ? "Modo local · " : "",
      "Sesión: ",
      h.strong.attr("data-testid", "current-user").children(user.name)
    ),
    h.div.class("account-bar__users").children(
      ...others.map((u) =>
        h.button.key(u.id).class("btn btn--chip").attr("type", "button")
          .on("click", AppMessage.ClickedSwitchUser({ userId: u.id })).children(`Cambiar a ${u.name}`)
      ),
      h.button.class("text-link").attr("type", "button").on("click", AppMessage.ClickedSignOut()).children("Salir")
    )
  )
})

/** Small "Actualizado" line: who changed what, from the history row; links to it in Historial. */
const UpdateNotice = AppDef.fragment((h, entry: HistoryEntry) => {
  const { detail, text } = remoteChangeText(entry)
  return h.div.class("update-notice").attr("role", "status").attr("data-testid", "update-notice").children(
    h.span.class("update-notice__dot").attr("aria-hidden", "true"),
    h.span.class("update-notice__text").children(
      h.strong.children("Actualizado"),
      ` · ${text}`,
      detail !== undefined ? h.span.class("update-notice__detail").children(` (${detail})`) : "",
      h.span.class("update-notice__when").children(` · ${whenShort(entry.changedAt)}`)
    ),
    entry.monthId !== null &&
      h.a.class("update-notice__link").attr("href", AppRoute.MonthHistory.href({
        params: { monthId: entry.monthId },
        search: { cambio: String(entry.id) }
      })).children("Ver"),
    h.button.class("update-notice__close").attr("type", "button").attr("aria-label", "Cerrar aviso")
      .on("click", AppMessage.ClickedDismissUpdate()).children("×")
  )
})

/** "Sin conexión · datos de 3:41 p. m.": the screen shows the saved copy; nothing can be saved. */
const OfflineBanner = AppDef.fragment((h, cachedAt: string | null) =>
  h.div.class("offline-banner").attr("role", "status").attr("data-testid", "offline-banner").children(
    h.strong.children(cachedAt !== null ? `Sin conexión · datos de ${time(cachedAt)}` : "Sin conexión"),
    h.span.children("Solo lectura: para guardar cambios hace falta conexión. No se guarda nada mientras tanto.")
  ))

const Screen = AppDef.fragment((h, route: AppRoute) =>
  AppRoute.match(route, {
    Home: () => HomePage(h, { key: "home" }),
    SignIn: () => HomePage(h, { key: "home" }),
    NewMonth: () => NewMonthPage(h, { key: "new-month" }),
    Month: ({ params, search }) =>
      MonthPage(h, {
        key: `month-${params.monthId}`,
        props: { monthId: params.monthId, closingEffect: search.efecto === "cierre" }
      }),
    Months: () => MonthsPage(h, { key: "months" }),
    BaseExpenses: ({ search }) =>
      BaseExpensesPage(h, { key: `base-${search.mes ?? ""}`, props: { fromMonthId: search.mes ?? null } }),
    NewBaseExpense: ({ search }) =>
      BaseExpenseEditPage(h, { key: `base-new-${search.mes ?? ""}`, props: { baseId: null, fromMonthId: search.mes ?? null } }),
    EditBaseExpense: ({ params, search }) =>
      BaseExpenseEditPage(h, {
        key: `base-${params.baseId}-${search.mes ?? ""}`,
        props: { baseId: params.baseId, fromMonthId: search.mes ?? null }
      }),
    MonthHistory: ({ params, search }) => {
      const changeId = search.cambio !== undefined && /^\d+$/.test(search.cambio) ? Number(search.cambio) : null
      return HistoryPage(h, {
        key: `history-${params.monthId}-${search.filtro ?? ""}-${changeId ?? ""}`,
        props: { monthId: params.monthId, filter: search.filtro ?? null, changeId }
      })
    },
    AddExpense: ({ params, search }) =>
      AddExpensePage(h, {
        key: `add-${params.monthId}-${search.slot ?? ""}`,
        props: { monthId: params.monthId, slot: search.slot ?? null }
      }),
    EditExpense: ({ params }) =>
      EditExpensePage(h, { key: `edit-${params.expenseId}`, props: params }),
    EditExtra: ({ params }) =>
      ExtraPage(h, { key: `extra-${params.extraId}`, props: { monthId: params.monthId, extraId: params.extraId } }),
    RealRate: ({ params }) => RealRatePage(h, { key: `real-rate-${params.monthId}`, props: params }),
    EditMonth: ({ params }) => EditMonthPage(h, { key: `edit-month-${params.monthId}`, props: params }),
    AddExtra: ({ params }) =>
      ExtraPage(h, { key: `extra-new-${params.monthId}`, props: { monthId: params.monthId, extraId: null } }),
    CloseMonth: ({ params }) => CloseMonthPage(h, { key: `close-${params.monthId}`, props: params }),
    Compare: ({ params }) => ComparePage(h, { key: `compare-${params.monthId}`, props: params }),
    NotFound: () => PlaceholderPage(h, { title: "Página no encontrada", backHref: AppRoute.Home.href(), description: "Esta dirección no existe." })
  })
)

export const AppNoDeps = AppDef.make({
  init: ($) => ({
    route: $.props.route,
    user: $.props.user,
    error: null,
    update: null,
    connection: { online: true, cachedAt: null }
  }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    ChangedUser: ($, { user }) => {
      const next = $.evolve({ user, error: null })
      // Signed in on the sign-in URL: go home.
      return user !== null && $.model.route._tag === "SignIn"
        ? next.run(AppNavigation.Home.replace().pipe(Command.asNoop))
        : next
    },
    ClickedSwitchUser: ($, { userId }) => $.run(SwitchUser.make({ userId })),
    ClickedSignOut: ($) => $.run(SignOut.make()),
    CompletedAccountAction: ($) => $.model,
    FailedAccountAction: ($, { error }) => $.evolve({ error }),
    ReceivedRemoteChange: ($, { changeId }) => $.run(LoadRemoteChange.make({ changeId })),
    LoadedRemoteChange: ($, { entry }) =>
      // Only changes by someone else (the database's author, not this screen's user).
      entry.changedBy !== null && entry.changedBy !== $.model.user?.id ? $.evolve({ update: entry }) : $.model,
    FailedLoadRemoteChange: ($) => $.model,
    ClickedDismissUpdate: ($) => $.evolve({ update: null }),
    ChangedConnection: ($, connection) => $.evolve({ connection: { online: connection.online, cachedAt: connection.cachedAt } })
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make(
      "auth",
      Stream.unwrap(Backend.useSync((backend) => backend.authChanges)).pipe(
        Stream.map((user) => AppMessage.ChangedUser({ user: Option.getOrNull(user) }))
      )
    ),
    // Changes by the other person (realtime): the queries refresh by themselves (Reactivity);
    // this only feeds the "Actualizado" notice.
    model.user !== null && Subscription.make(
      `remote-changes:${model.user.id}`,
      Stream.unwrap(Backend.useSync((backend) => backend.changes)).pipe(
        Stream.filterMap((notice) =>
          notice.source === "remote" && notice.changeId !== undefined && notice.changedBy !== null
            ? Result.succeed(AppMessage.ReceivedRemoteChange({ changeId: notice.changeId }))
            : Result.failVoid
        )
      )
    ),
    Subscription.make(
      "connection",
      Stream.unwrap(Backend.useSync((backend) => backend.connection)).pipe(
        Stream.map((c) => AppMessage.ChangedConnection({ online: c.online, cachedAt: c.cachedAt }))
      )
    )
  ],
  head: () => [Head.titleTemplate((title) => (title === "Presupuesto" ? title : `${title} · Presupuesto`)), HtmlHead.lang("es-CR")],
  view: (h, model) =>
    h.div.class("app").children(
      model.user === null
        ? SignInPage(h, { key: "sign-in", props: { mode: h.props.mode, notice: h.props.authNotice } })
        : [
          AccountBar(h, model.user),
          !model.connection.online && OfflineBanner(h, model.connection.cachedAt),
          model.update !== null && UpdateNotice(h, model.update),
          model.error !== null && h.p.class("alert account-alert").attr("role", "alert").children(errorText(model.error)),
          // Keyed by user: switching user remounts the screen and its queries.
          h.div.key(`screen-${model.user.id}`).children(Screen(h, model.route))
        ]
    )
})

export const App = AppNoDeps.pipe(
  Component.provide([ListLocalUsers.layer, SwitchUser.layer, SignOut.layer, LoadRemoteChange.layer])
)
