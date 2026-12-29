import { SymbolIcon, type SymbolName } from "#components/Icon"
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
import { HasPassword, ListLocalUsers } from "#queries/BudgetQueries"
import { Command, Component, Head, Router, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Effect, Option, Result, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { HomePage } from "./pages/HomePage.ts"
import { AccountPage } from "./pages/cuenta/AccountPage.ts"
import { SignInPage } from "./pages/entrar/SignInPage.ts"
import { AssistantPage } from "./pages/asistente/AssistantPage.ts"
import { AssistantSettingsPage } from "./pages/asistente/AssistantSettingsPage.ts"
import { GroceriesPage } from "./pages/super/GroceriesPage.ts"
import { EditListPage } from "./pages/super/EditListPage.ts"
import { FinishListPage } from "./pages/super/FinishListPage.ts"
import { ListsPage } from "./pages/super/ListsPage.ts"
import { NewListPage } from "./pages/super/NewListPage.ts"
import { ProductPage } from "./pages/super/ProductPage.ts"
import { ShoppingListPage } from "./pages/super/ShoppingListPage.ts"
import { StorePage } from "./pages/super/StorePage.ts"
import { StoresPage } from "./pages/super/StoresPage.ts"
import { UsualListPage } from "./pages/super/UsualListPage.ts"
import { AddExpensePage } from "./pages/mes/agregar/AddExpensePage.ts"
import { EditMonthPage } from "./pages/mes/editar/EditMonthPage.ts"
import { ExtraPage } from "./pages/mes/extra/ExtraPage.ts"
import { EditExpensePage } from "./pages/mes/gasto/EditExpensePage.ts"
import { RealRatePage } from "./pages/mes/tipo-de-cambio/RealRatePage.ts"
import { MonthPage } from "./pages/mes/MonthPage.ts"
import { NewMonthPage } from "./pages/nuevo-mes/NewMonthPage.ts"
import { ChevronIcon, Page, PageHeader } from "#components/Ui"
import { PlaceholderPage } from "./pages/PlaceholderPage.ts"
import { BaseExpenseEditPage } from "./pages/gastos-base/BaseExpenseEditPage.ts"
import { BaseExpensesPage } from "./pages/gastos-base/BaseExpensesPage.ts"
import { MonthsPage } from "./pages/meses/MonthsPage.ts"
import { NotePage } from "./pages/notas/NotePage.ts"
import { CloseMonthPage } from "./pages/mes/cerrar/CloseMonthPage.ts"
import { ComparePage } from "./pages/mes/comparar/ComparePage.ts"
import { HistoryPage } from "./pages/mes/historial/HistoryPage.ts"
import { AppRoute } from "./routes.ts"

const AppNavigation = Router.navigable(AppRoute)

/** The month a route belongs to (its own, or the one "Gastos base" was opened from), if any. */
export const routeMonthId = (route: AppRoute): string | null =>
  AppRoute.match(route, {
    Home: () => null,
    SignIn: () => null,
    Account: () => null,
    More: () => null,
    Assistant: () => null,
    AssistantSettings: () => null,
    Groceries: () => null,
    NewShoppingList: () => null,
    NewUsualProduct: () => null,
    UsualProduct: () => null,
    UsualList: () => null,
    NewGroceryStore: () => null,
    GroceryStore: () => null,
    GroceryStores: () => null,
    FinishedLists: () => null,
    DeletedLists: () => null,
    GroceryNote: () => null,
    GroceryNoteNew: () => null,
    ShoppingLine: () => null,
    FinishList: () => null,
    EditList: () => null,
    ShoppingList: () => null,
    NewMonth: () => null,
    Months: () => null,
    NotFound: () => null,
    BaseExpenses: ({ search }) => fromMonth(search.mes),
    NewBaseExpense: ({ search }) => fromMonth(search.mes),
    EditBaseExpense: ({ search }) => fromMonth(search.mes),
    MonthHistory: ({ params }) => params.monthId,
    AddExpense: ({ params }) => params.monthId,
    EditExpense: ({ params }) => params.monthId,
    EditExtra: ({ params }) => params.monthId,
    AddExtra: ({ params }) => params.monthId,
    MonthNoteNew: ({ params }) => params.monthId,
    MonthNote: ({ params }) => params.monthId,
    RealRate: ({ params }) => params.monthId,
    EditMonth: ({ params }) => params.monthId,
    CloseMonth: ({ params }) => params.monthId,
    Compare: ({ params }) => params.monthId,
    Month: ({ params }) => params.monthId
  })
const fromMonth = (mes: string | undefined): string | null => (mes === undefined || mes === "" || mes === "nuevo" ? null : mes)

export type AppTab = "month" | "super" | "assistant" | "more"

/** Which tab of the bottom bar a route sits under. */
export const routeTab = (route: AppRoute): AppTab | null =>
  AppRoute.match(route, {
    Home: () => "month" as const,
    SignIn: () => "month" as const,
    NewMonth: () => "month" as const,
    Month: () => "month" as const,
    AddExpense: () => "month" as const,
    EditExpense: () => "month" as const,
    EditExtra: () => "month" as const,
    AddExtra: () => "month" as const,
    MonthNoteNew: () => "month" as const,
    MonthNote: () => "month" as const,
    RealRate: () => "month" as const,
    EditMonth: () => "month" as const,
    CloseMonth: () => "month" as const,
    Compare: () => "month" as const,
    MonthHistory: () => "more" as const,
    BaseExpenses: () => "more" as const,
    NewBaseExpense: () => "more" as const,
    EditBaseExpense: () => "more" as const,
    Months: () => "more" as const,
    More: () => "more" as const,
    Assistant: () => "assistant" as const,
    AssistantSettings: () => "assistant" as const,
    Groceries: () => "super" as const,
    NewShoppingList: () => "super" as const,
    NewUsualProduct: () => "super" as const,
    UsualProduct: () => "super" as const,
    UsualList: () => "super" as const,
    NewGroceryStore: () => "super" as const,
    GroceryStore: () => "super" as const,
    GroceryStores: () => "super" as const,
    FinishedLists: () => "super" as const,
    DeletedLists: () => "super" as const,
    GroceryNote: () => "super" as const,
    GroceryNoteNew: () => "super" as const,
    ShoppingLine: () => "super" as const,
    FinishList: () => "super" as const,
    EditList: () => "super" as const,
    ShoppingList: () => "super" as const,
    Account: () => "more" as const,
    NotFound: () => null
  })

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
    /** The month last looked at: where the "Mes" and "Historial" tabs go. Null = the latest month. */
    monthId: Schema.NullOr(Schema.String),
    user: Schema.NullOr(User),
    error: Schema.NullOr(BackendError),
    /** The last change the other person made while this screen was open ("Actualizado"). */
    update: Schema.NullOr(HistoryEntry),
    connection: Schema.Struct({ online: Schema.Boolean, cachedAt: Schema.NullOr(Schema.String) })
  }),
  message: AppMessage,
  queries: {
    users: { query: ListLocalUsers, args: ({ props }) => (props.mode === "local" ? {} : undefined) },
    // Keyed by the signed-in person, so it is asked again after every sign-in.
    hasPassword: {
      query: HasPassword,
      args: ({ model, props }) => (props.mode === "supabase" && model.user !== null ? { userId: model.user.id } : undefined)
    }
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
      h.props.mode === "supabase" &&
        h.a.class("text-link").attr("href", AppRoute.Account.href()).attr("data-testid", "account-link").children("Cuenta"),
      h.button.class("text-link").attr("type", "button").on("click", AppMessage.ClickedSignOut()).children("Salir")
    )
  )
})

/** Small "Actualizado" line: who changed what, from the history row; links to it in Historial. */
const UpdateNotice = AppDef.fragment((h, entry: HistoryEntry) => {
  const { detail, excerpt, text } = remoteChangeText(entry)
  const link = entry.tableName === "notes"
    // A note: open it (its own history is there). Anything else of a month: its Historial entry.
    ? h.a.class("update-notice__link").attr("href", entry.monthId !== null
      ? AppRoute.MonthNote.href({ params: { monthId: entry.monthId, noteId: entry.rowId } })
      : AppRoute.GroceryNote.href({ params: { noteId: entry.rowId } })).attr("data-testid", "update-notice-link").children("Ver")
    : entry.monthId !== null &&
      h.a.class("update-notice__link").attr("href", AppRoute.MonthHistory.href({
        params: { monthId: entry.monthId },
        search: { cambio: String(entry.id) }
      })).children("Ver")
  const close = h.button.class("update-notice__close").attr("type", "button").attr("aria-label", "Cerrar aviso")
    .on("click", AppMessage.ClickedDismissUpdate()).children("×")
  // A note: two short lines, "Pau cambió la nota" (Ver ×), then the note's first words.
  if (excerpt !== undefined) {
    return h.div.class("update-notice", "update-notice--brief").attr("role", "status").attr("data-testid", "update-notice").children(
      h.span.class("update-notice__dot").attr("aria-hidden", "true"),
      h.span.class("update-notice__text").children(h.span.class("visually-hidden").children("Actualizado: "), text),
      h.span.class("update-notice__excerpt").attr("data-testid", "update-notice-excerpt").children(excerpt),
      link,
      close
    )
  }
  return h.div.class("update-notice").attr("role", "status").attr("data-testid", "update-notice").children(
    h.span.class("update-notice__dot").attr("aria-hidden", "true"),
    h.span.class("update-notice__text").children(
      h.strong.children("Actualizado"),
      ` · ${text}`,
      detail !== undefined ? h.span.class("update-notice__detail").children(` (${detail})`) : "",
      h.span.class("update-notice__when").children(` · ${whenShort(entry.changedAt)}`)
    ),
    link,
    close
  )
})

/**
 * "Sin conexión · datos de 3:41 p. m.": the screen shows the saved copy; nothing can be saved,
 * except the ticks on a shopping list, which the phone keeps and sends later.
 */
const OfflineBanner = AppDef.fragment((h, cachedAt: string | null, route: AppRoute) =>
  h.div.class("offline-banner").attr("role", "status").attr("data-testid", "offline-banner").children(
    h.strong.children(cachedAt !== null ? `Sin conexión · datos de ${time(cachedAt)}` : "Sin conexión"),
    h.span.children(
      route._tag === "ShoppingList" || route._tag === "Groceries"
        ? "Puede marcar productos: quedan en este teléfono y se envían solos. Para lo demás hace falta conexión."
        : "Solo lectura: para guardar cambios hace falta conexión. No se guarda nada mientras tanto."
    )
  ))

/**
 * The bottom bar: the three places used every day and "Más" for the rest (history, base
 * expenses, every month, the account). "Mes" opens the month last looked at.
 */
const TabBar = AppDef.fragment((h, route: AppRoute, monthId: string | null) => {
  const current = routeTab(route)
  const tabs: ReadonlyArray<{ readonly tab: AppTab; readonly label: string; readonly href: string }> = [
    { tab: "month", label: "Mes", href: monthId !== null ? AppRoute.Month.href({ params: { monthId } }) : AppRoute.Home.href() },
    { tab: "super", label: "Súper", href: AppRoute.Groceries.href() },
    { tab: "assistant", label: "Asistente", href: AppRoute.Assistant.href() },
    { tab: "more", label: "Más", href: AppRoute.More.href() }
  ]
  return h.nav.class("tab-bar").attr("aria-label", "Secciones").attr("data-testid", "tab-bar").children(
    h.div.class("tab-bar__inner").children(
      ...tabs.map((t) =>
        h.a.key(t.tab).class("tab-bar__tab", current === t.tab && "is-current").attr("href", t.href)
          .attr("aria-current", current === t.tab ? "page" : undefined).attr("data-testid", `tab-${t.tab}`)
          .children(SymbolIcon(h, t.tab), h.span.children(t.label))
      )
    )
  )
})

/** Signed in by email and no password yet: offer to create one, so the email step is not needed again. */
const PasswordOffer = AppDef.fragment((h) =>
  h.div.class("update-notice").attr("role", "status").attr("data-testid", "password-offer").children(
    h.span.class("update-notice__dot").attr("aria-hidden", "true"),
    h.span.class("update-notice__text").children(
      h.strong.children("Cree una contraseña"),
      " para entrar la próxima vez sin esperar un correo."
    ),
    h.a.class("update-notice__link").attr("href", AppRoute.Account.href()).children("Crear")
  ))

const MoreItem = AppDef.fragment((h, options: { readonly href: string; readonly title: string; readonly detail: string; readonly icon: SymbolName; readonly testId: string }) =>
  h.a.key(options.testId).class("more-list__item").attr("href", options.href).attr("data-testid", options.testId).children(
    SymbolIcon(h, options.icon),
    h.span.class("card__grow").children(
      h.span.class("card__title").children(options.title),
      h.span.class("small muted").children(options.detail)
    ),
    ChevronIcon(h)
  ))

/** "Más" (#/mas): everything that is not in the bottom bar, as one list. */
const MoreScreen = AppDef.fragment((h, monthId: string | null) =>
  Page(h, "Más").children(
    PageHeader(h, { title: "Más" }),
    h.nav.class("more-list sections-menu").attr("aria-label", "Más secciones").attr("data-testid", "more-screen").children(
      MoreItem(h, {
        href: monthId !== null ? AppRoute.MonthHistory.href({ params: { monthId } }) : AppRoute.Home.href(),
        title: "Historial",
        detail: "Cada cambio del mes, quién lo hizo, y deshacer.",
        icon: "history", testId: "tab-history"
      }),
      MoreItem(h, {
        href: AppRoute.BaseExpenses.href({ search: monthId !== null ? { mes: monthId } : {} }),
        title: "Gastos base",
        detail: "Lo que se copia en cada mes nuevo.",
        icon: "receipt", testId: "tab-base"
      }),
      MoreItem(h, {
        href: AppRoute.Months.href(),
        title: "Todos los meses",
        detail: "Abiertos y cerrados, con lo que quedaría en cada uno.",
        icon: "calendar", testId: "tab-months"
      }),
      MoreItem(h, {
        href: AppRoute.AssistantSettings.href(),
        title: "Ajustes del asistente",
        detail: "Lo que ha gastado, el límite y lo que recuerda.",
        icon: "settings", testId: "more-assistant-settings"
      }),
      h.props.mode === "supabase" &&
        MoreItem(h, { href: AppRoute.Account.href(), title: "Cuenta", detail: "Su contraseña para entrar.", icon: "account", testId: "more-account" })
    )
  ))

const Screen = AppDef.fragment((h, route: AppRoute, user: User, monthId: string | null) =>
  AppRoute.match(route, {
    More: () => MoreScreen(h, monthId),
    Assistant: () => AssistantPage(h, { key: "assistant" }),
    AssistantSettings: () => AssistantSettingsPage(h, { key: "assistant-settings" }),
    Groceries: () => GroceriesPage(h, { key: "groceries" }),
    NewShoppingList: () => NewListPage(h, { key: "new-list" }),
    NewUsualProduct: () => ProductPage(h, { key: "usual-new", props: { place: "usual-new", id: null, listId: null } }),
    UsualProduct: ({ params }) =>
      ProductPage(h, { key: `usual-${params.itemId}`, props: { place: "usual-edit", id: params.itemId, listId: null } }),
    UsualList: () => UsualListPage(h, { key: "usual-list" }),
    NewGroceryStore: () => StorePage(h, { key: "store-new", props: { id: null } }),
    GroceryStore: ({ params }) => StorePage(h, { key: `store-${params.storeId}`, props: { id: params.storeId } }),
    GroceryStores: () => StoresPage(h, { key: "stores" }),
    FinishedLists: () => ListsPage(h, { key: "finished-lists", props: { state: "finished" } }),
    DeletedLists: () => ListsPage(h, { key: "deleted-lists", props: { state: "deleted" } }),
    ShoppingList: ({ params }) => ShoppingListPage(h, { key: `list-${params.listId}`, props: params }),
    ShoppingLine: ({ params }) =>
      ProductPage(h, { key: `line-${params.lineId}`, props: { place: "line", id: params.lineId, listId: params.listId } }),
    EditList: ({ params }) => EditListPage(h, { key: `edit-list-${params.listId}`, props: params }),
    FinishList: ({ params }) => FinishListPage(h, { key: `finish-${params.listId}`, props: params }),
    GroceryNoteNew: ({ params }) =>
      NotePage(h, { key: `list-note-new-${params.listId}`, props: { place: "trip", monthId: null, tripId: params.listId, noteId: null } }),
    GroceryNote: ({ params }) =>
      NotePage(h, { key: `list-note-${params.noteId}`, props: { place: "trip", monthId: null, tripId: null, noteId: params.noteId } }),
    MonthNoteNew: ({ params }) =>
      NotePage(h, { key: `month-note-new-${params.monthId}`, props: { place: "month", monthId: params.monthId, tripId: null, noteId: null } }),
    MonthNote: ({ params }) =>
      NotePage(h, {
        key: `month-note-${params.noteId}`,
        props: { place: "month", monthId: params.monthId, tripId: null, noteId: params.noteId }
      }),
    Account: () => AccountPage(h, { key: "account", props: { mode: h.props.mode, userId: user.id, name: user.name, email: user.email } }),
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
    monthId: routeMonthId($.props.route),
    user: $.props.user,
    error: null,
    update: null,
    connection: { online: true, cachedAt: null }
  }),
  update: {
    // "Meses" and the screens outside a month keep the month last looked at.
    ChangedRoute: ($, { route }) => $.evolve({ route, monthId: routeMonthId(route) ?? $.model.monthId }),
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
          !model.connection.online && OfflineBanner(h, model.connection.cachedAt, model.route),
          model.update !== null && UpdateNotice(h, model.update),
          model.error !== null && h.p.class("alert account-alert").attr("role", "alert").children(errorText(model.error)),
          // Keyed by user: switching user remounts the screen and its queries.
          AsyncResult.isSuccess(h.queries.hasPassword) && !h.queries.hasPassword.value && model.route._tag !== "Account" &&
            PasswordOffer(h),
          h.div.key(`screen-${model.user.id}`).class("screen").children(
            Screen(h, model.route, model.user, model.monthId),
            (model.route._tag === "More" || model.route._tag === "Month" || model.route._tag === "Home" ||
              model.route._tag === "Groceries") && AccountBar(h, model.user),
            (model.route._tag === "Month" || model.route._tag === "Home") &&
              h.a.class("profile-link").attr("href", AppRoute.More.href()).attr("aria-label", `Cuenta de ${model.user.name}`)
                .children(model.user.name.slice(0, 1).toUpperCase())
          ),
          TabBar(h, model.route, model.monthId)
        ]
    )
})

export const App = AppNoDeps.pipe(
  Component.provide([ListLocalUsers.layer, HasPassword.layer, SwitchUser.layer, SignOut.layer, LoadRemoteChange.layer])
)
