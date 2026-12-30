// The one data/auth service of the app. Two implementations with the same contract:
//   - LocalBackend.ts:    the real migration SQL running in the browser on PGlite (tests, demo)
//   - SupabaseBackend.ts: supabase-js against the same tables, views and RPCs
// Screens never talk to PGlite or Supabase directly: queries (src/queries) and each
// component's Commands call this service.
//
// Rules for both implementations:
//   - No totals in TypeScript: read them from the views/functions (month_summary,
//     pay_period_summary, extra_balance, month_comparison, salary_crc, ...).
//   - Every write invalidates BudgetKeys through effect's Reactivity, and changes made
//     elsewhere (other tab, other person) do too, so queries refetch by themselves.
//   - Failures are BackendError with a reason the UI can show in Spanish.
import type {
  BackendError,
  BaseExpense,
  BaseExpenseInput,
  BaseExpensePatch,
  BaseImpact,
  BaseUpdateCount,
  ComparisonRow,
  Expense,
  ExpenseEdit,
  ExpensePatch,
  ExtraBalance,
  ExtraIncome,
  ExtraIncomePatch,
  HistoryEntry,
  HistorySummary,
  MonthDetailsInput,
  MonthListItem,
  MonthPatch,
  MonthSummary,
  MonthView,
  NewBaseExpenseInput,
  NewExpenseInput,
  NewExtraIncomeInput,
  NewMonthInput,
  PayPeriod,
  User
} from "#domain/Budget"
import type {
  ExpenseLists,
  FinishInput,
  FinishTarget,
  GroceryStore,
  StoreInput,
  StoreSpending,
  ListState,
  NewShoppingList,
  PayPeriodChoice,
  ProductInput,
  ProductSuggestion,
  ShoppingList,
  ShoppingListDetail,
  ShoppingOverview,
  UsualList
} from "#domain/Groceries"
import type { Note, NoteBoard, NoteInput, NoteScope } from "#domain/Notes"
import type { AssistantConversation, AssistantMemory, AssistantSettingsPatch, AssistantStatus } from "#domain/Assistant"
import type { AssistantReply, AssistantRequest } from "#assistant/model"
import { Context, type Effect, type Option, type Stream } from "effect"

export type BackendMode = "local" | "supabase"

/** A data change somewhere (this tab, another tab, the other person). */
export interface ChangeNotice {
  readonly source: "self" | "remote"
  readonly table?: string | undefined
  readonly monthId?: string | null | undefined
  /** Remote notices: the `changes` row that announced it (realtime insert / local NOTIFY). */
  readonly changeId?: number | undefined
  /** Remote notices: who made it (`changes.changed_by`); null when written outside any user. */
  readonly changedBy?: string | null | undefined
}

/**
 * Whether the data on screen is live. Supabase mode with the offline cache: `online: false`
 * means a read failed for lack of network and the screen shows the copy saved at `cachedAt`;
 * every write is refused (BackendError "offline") until the connection is back. Local mode
 * is always online.
 */
export interface ConnectionState {
  readonly online: boolean
  readonly cachedAt: string | null
}

export interface BackendShape {
  readonly mode: BackendMode

  // ---- auth ----
  /** The signed-in household member, if any. */
  readonly currentUser: Effect.Effect<Option.Option<User>, BackendError>
  /** Emits the user on every sign-in / sign-out (including the initial state). */
  readonly authChanges: Stream.Stream<Option.Option<User>>
  /** Local mode: the two built-in users (David, Pau). Supabase mode: empty. */
  readonly localUsers: Effect.Effect<ReadonlyArray<User>, BackendError>
  /** Local mode only: become this user. */
  readonly signInAs: (userId: string) => Effect.Effect<User, BackendError>
  /** Supabase mode only: email a magic link (and a 6-digit code) to this address. */
  readonly sendMagicLink: (email: string, redirectTo: string) => Effect.Effect<void, BackendError>
  /** Supabase mode only: sign in with the 6-digit code from the email (works inside an installed PWA). */
  readonly verifyEmailCode: (email: string, code: string) => Effect.Effect<User, BackendError>
  /** Supabase mode only: sign in with the email and the password the person chose. */
  readonly signInWithPassword: (email: string, password: string) => Effect.Effect<User, BackendError>
  /** Supabase mode only: set (or change) the signed-in person's password. */
  readonly setPassword: (password: string) => Effect.Effect<void, BackendError>
  /**
   * Whether the signed-in account has chosen a password (so the app can offer to create one).
   * True when signed out and in local mode: there is nothing to offer.
   */
  readonly hasPassword: Effect.Effect<boolean, BackendError>
  readonly signOut: Effect.Effect<void, BackendError>

  // ---- months ----
  /** All months, newest first, with their "Quedarían" (month_summary). */
  readonly listMonths: Effect.Effect<ReadonlyArray<MonthListItem>, BackendError>
  readonly getMonthSummary: (monthId: string) => Effect.Effect<MonthSummary, BackendError>
  readonly getPayPeriods: (monthId: string) => Effect.Effect<ReadonlyArray<PayPeriod>, BackendError>
  /** Everything the "Mes" screen shows. */
  readonly getMonthView: (monthId: string) => Effect.Effect<MonthView, BackendError>
  /** create_month_from_base: month + both splits + active base expenses minus exclusions. Returns the month id. */
  readonly createMonthFromBase: (input: NewMonthInput) => Effect.Effect<string, BackendError>
  /** Salary in colones by the database rule (salary_crc), for the "Nuevo mes" preview. */
  readonly previewSalaryCrc: (salaryUsd: number, exchangeRate: number) => Effect.Effect<number, BackendError>
  readonly updateMonth: (monthId: string, patch: MonthPatch) => Effect.Effect<void, BackendError>
  readonly closeMonth: (monthId: string) => Effect.Effect<void, BackendError>
  readonly reopenMonth: (monthId: string) => Effect.Effect<void, BackendError>
  readonly updatePayDate: (payPeriodId: string, payDate: string) => Effect.Effect<void, BackendError>
  /** "Editar mes": label, salary, planned rate, rate date, subs and both pay dates in one transaction. */
  readonly updateMonthDetails: (monthId: string, input: MonthDetailsInput) => Effect.Effect<void, BackendError>

  // ---- expenses ----
  readonly listExpenses: (
    monthId: string,
    options?: { readonly includeDeleted?: boolean | undefined }
  ) => Effect.Effect<ReadonlyArray<Expense>, BackendError>
  readonly getExpense: (expenseId: string) => Effect.Effect<Expense, BackendError>
  /** add_expense: with repeatMonthly also creates and links a base expense. Returns the expense id. */
  readonly addExpense: (input: NewExpenseInput) => Effect.Effect<string, BackendError>
  readonly updateExpense: (expenseId: string, patch: ExpensePatch) => Effect.Effect<void, BackendError>
  /**
   * "Editar gasto": fields, paid state and real amount in ONE update (all or nothing).
   * Marking paid stamps paid_at now; unmarking clears the real amount (database rule).
   * Nothing to change = no write.
   */
  readonly saveExpense: (expenseId: string, edit: ExpenseEdit) => Effect.Effect<void, BackendError>
  /**
   * Mark paid (with an optional real amount) or unpaid. Unpaid clears the real amount
   * (database rule, recorded in history).
   */
  readonly setExpensePaid: (
    expenseId: string,
    paid: boolean,
    actualAmountCrc?: number | null | undefined
  ) => Effect.Effect<void, BackendError>
  /** Real amount of a paid expense (null = same as planned). Rejected if not paid. */
  readonly setExpenseActualAmount: (expenseId: string, actualAmountCrc: number | null) => Effect.Effect<void, BackendError>
  readonly deleteExpense: (expenseId: string) => Effect.Effect<void, BackendError>
  readonly restoreExpense: (expenseId: string) => Effect.Effect<void, BackendError>

  // ---- extra income ----
  readonly getExtraBalance: (monthId: string) => Effect.Effect<ExtraBalance, BackendError>
  readonly listExtraIncome: (
    monthId: string,
    options?: { readonly includeDeleted?: boolean | undefined }
  ) => Effect.Effect<ReadonlyArray<ExtraIncome>, BackendError>
  readonly addExtraIncome: (input: NewExtraIncomeInput) => Effect.Effect<string, BackendError>
  readonly updateExtraIncome: (id: string, patch: ExtraIncomePatch) => Effect.Effect<void, BackendError>
  readonly deleteExtraIncome: (id: string) => Effect.Effect<void, BackendError>
  readonly restoreExtraIncome: (id: string) => Effect.Effect<void, BackendError>

  // ---- base expenses ----
  readonly listBaseExpenses: (
    options?: { readonly includeInactive?: boolean | undefined }
  ) => Effect.Effect<ReadonlyArray<BaseExpense>, BackendError>
  readonly addBaseExpense: (input: NewBaseExpenseInput) => Effect.Effect<string, BackendError>
  /** Name/amount changes propagate to open current/later months (database trigger). */
  readonly updateBaseExpense: (id: string, patch: BaseExpensePatch) => Effect.Effect<void, BackendError>

  /**
   * "Gastos base" edit (update_base_expense): name, amount, split and note in one write. The
   * database propagates name/amount to the current and later open months (skipping paid and
   * hand-edited expenses) and this returns how many expenses it updated in each month.
   */
  readonly saveBaseExpense: (id: string, input: BaseExpenseInput) => Effect.Effect<ReadonlyArray<BaseUpdateCount>, BackendError>
  /** base_expense_impact: linked expenses in the current/later months and whether a change reaches them. */
  readonly getBaseExpenseImpact: (id: string) => Effect.Effect<ReadonlyArray<BaseImpact>, BackendError>
  /** make_expense_repeat: "Repetir cada mes" on an existing expense. Returns the new base expense id. */
  readonly makeExpenseRepeat: (expenseId: string) => Effect.Effect<string, BackendError>

  // ---- history ----
  /** month_history: newest first. */
  readonly getMonthHistory: (monthId: string) => Effect.Effect<ReadonlyArray<HistoryEntry>, BackendError>
  readonly getHistorySummary: (monthId: string) => Effect.Effect<HistorySummary, BackendError>
  /** Base expense changes, newest first. */
  readonly getBaseHistory: Effect.Effect<ReadonlyArray<HistoryEntry>, BackendError>
  /** One change_history row by id (the "Actualizado" notice says who changed what). */
  readonly getChange: (changeId: number) => Effect.Effect<HistoryEntry, BackendError>
  /** undo_change: "Deshacer" / "Restaurar". Returns the id of the change the undo wrote. */
  readonly undoChange: (changeId: number) => Effect.Effect<number, BackendError>

  // ---- comparison ----
  /** month_comparison: added / removed / changed vs the previous month. */
  readonly getMonthComparison: (monthId: string) => Effect.Effect<ReadonlyArray<ComparisonRow>, BackendError>
  /** month_comparison_preview: the same, for a month not created yet ("Nuevo mes"). */
  readonly previewMonthComparison: (
    periodStart: string,
    excludeBaseIds: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyArray<ComparisonRow>, BackendError>

  // ---- groceries ("Súper"): shopping lists ----
  /** The open lists (the latest first) and the rest at a glance. Reading never creates a list. */
  readonly getShoppingOverview: Effect.Effect<ShoppingOverview, BackendError>
  /** The lists of one state, the latest first ("Terminadas", "Eliminadas"). */
  readonly listShoppingLists: (state: ListState) => Effect.Effect<ReadonlyArray<ShoppingList>, BackendError>
  /** The lists attached to a month's pay splits (open ones first), for the Mes screen. */
  readonly listMonthShoppingLists: (monthId: string) => Effect.Effect<ReadonlyArray<ShoppingList>, BackendError>
  /** One list, whatever its state, with its lines. */
  readonly getShoppingList: (listId: string) => Effect.Effect<ShoppingListDetail, BackendError>
  /** The pay splits a list can be attached to: those of open months, by date. */
  readonly listPayPeriodChoices: Effect.Effect<ReadonlyArray<PayPeriodChoice>, BackendError>
  /** grocery_create_list: empty, from the usual list, or a copy. Returns the list's id. */
  readonly createShoppingList: (input: NewShoppingList) => Effect.Effect<string, BackendError>
  /** Name and pay split (null = not attached). A split of a closed month is refused. */
  readonly updateShoppingList: (
    listId: string,
    input: { readonly name: string; readonly payPeriodId: string | null }
  ) => Effect.Effect<void, BackendError>
  /** Puts an open list away (soft delete), and brings it back. */
  readonly deleteShoppingList: (listId: string) => Effect.Effect<void, BackendError>
  readonly restoreShoppingList: (listId: string) => Effect.Effect<void, BackendError>
  /** Known products that are not on the list yet, best match first. */
  readonly suggestProducts: (listId: string, query: string) => Effect.Effect<ReadonlyArray<ProductSuggestion>, BackendError>
  /**
   * grocery_add_to_list: with only a name, what is known of the product comes with it; `always`
   * also keeps it on the usual list. Refused when it is already on the list. Returns the line's id.
   */
  readonly addToShoppingList: (listId: string, input: ProductInput, always: boolean) => Effect.Effect<string, BackendError>
  readonly updateShoppingLine: (lineId: string, input: ProductInput) => Effect.Effect<void, BackendError>
  /** Takes a line off its list (the usual list is not touched). */
  readonly removeShoppingLine: (lineId: string) => Effect.Effect<void, BackendError>
  /** Puts a line that was taken off back as it was. */
  readonly restoreShoppingLine: (lineId: string) => Effect.Effect<void, BackendError>
  /**
   * Tick / untick a line. Supabase mode without signal: the tick is kept on the device, shown at
   * once, and sent when the connection is back (the one write that is queued), whatever its list.
   */
  readonly setLineChecked: (lineId: string, checked: boolean) => Effect.Effect<void, BackendError>
  /**
   * The expenses the list can be noted on (its own split first, food first), each with what it
   * already carries and, for `paidCrc`, what it would carry and how much that is over its plan.
   */
  readonly listFinishTargets: (listId: string, paidCrc: number | null) => Effect.Effect<ReadonlyArray<FinishTarget>, BackendError>
  /** The lists noted on an expense, and the part of its real amount put by hand. */
  readonly getExpenseLists: (expenseId: string) => Effect.Effect<ExpenseLists, BackendError>
  /**
   * grocery_finish_list: finishes the list and, when asked, notes what was paid on an expense (an
   * existing one, adding to what it carries, or a new one in a split), recorded in the month's history like any expense change.
   */
  readonly finishShoppingList: (listId: string, input: FinishInput) => Effect.Effect<void, BackendError>
  /** The usual list ("la lista de siempre"): the active products with their totals. */
  readonly getUsualList: Effect.Effect<UsualList, BackendError>
  /** The supermarkets, in their order; hidden ones (`active` false) included, which are not offered on a product. */
  readonly listGroceryStores: Effect.Effect<ReadonlyArray<GroceryStore>, BackendError>
  /** Adds a supermarket at the end; a name already used is refused. Returns its id. */
  readonly addGroceryStore: (input: StoreInput) => Effect.Effect<string, BackendError>
  readonly updateGroceryStore: (storeId: string, input: StoreInput) => Effect.Effect<void, BackendError>
  /** Hides a supermarket (products and lists keep it) or shows it again. Never deleted. */
  readonly setGroceryStoreActive: (storeId: string, active: boolean) => Effect.Effect<void, BackendError>
  /** What was paid per supermarket and calendar month on finished lists, newest month first. */
  readonly listStoreSpending: Effect.Effect<ReadonlyArray<StoreSpending>, BackendError>
  /** Adds a product to the usual list (existing lists are not touched). */
  readonly addUsualProduct: (input: ProductInput) => Effect.Effect<string, BackendError>
  readonly updateUsualProduct: (itemId: string, input: ProductInput) => Effect.Effect<void, BackendError>
  /** Removes a product from the usual list (active false) or brings it back. */
  readonly setUsualProductActive: (itemId: string, active: boolean) => Effect.Effect<void, BackendError>

  // ---- notes ("notas", on a month or on a shopping trip) ----
  /** The board: notes not deleted (newest first) with the open / done counts, lock and default colour. */
  readonly getNoteBoard: (scope: NoteScope) => Effect.Effect<NoteBoard, BackendError>
  /** One note, deleted or not (note_list). */
  readonly getNote: (noteId: string) => Effect.Effect<Note, BackendError>
  /** note_history: the note's own changes, newest first. */
  readonly getNoteHistory: (noteId: string) => Effect.Effect<ReadonlyArray<HistoryEntry>, BackendError>
  /** Adds a note on top of the board. Returns its id. Refused in a closed month / finished trip. */
  readonly addNote: (scope: NoteScope, input: NoteInput) => Effect.Effect<string, BackendError>
  /** Text and colour; only what changed is written (nothing changed = no write). */
  readonly updateNote: (noteId: string, input: NoteInput) => Effect.Effect<void, BackendError>
  /** "Lista" (the database stamps the time) / "Reabrir". */
  readonly setNoteDone: (noteId: string, done: boolean) => Effect.Effect<void, BackendError>
  readonly deleteNote: (noteId: string) => Effect.Effect<void, BackendError>
  readonly restoreNote: (noteId: string) => Effect.Effect<void, BackendError>

  // ---- assistant ("Asistente") ----
  /** The signed-in person's conversation in progress (an empty one when there is none). */
  readonly getAssistantConversation: Effect.Effect<AssistantConversation, BackendError>
  /** Stores the conversation as it is now (src/assistant/engine.ts saves after every step). */
  readonly saveAssistantConversation: (
    conversationId: string,
    messages: ReadonlyArray<unknown>,
    descriptions: Readonly<Record<string, string>>
  ) => Effect.Effect<void, BackendError>
  /** "Nueva conversación": puts the current one away and starts an empty one. Returns its id. */
  readonly startAssistantConversation: Effect.Effect<string, BackendError>
  /** What the assistant remembers about the household, oldest first. */
  readonly listAssistantMemory: Effect.Effect<ReadonlyArray<AssistantMemory>, BackendError>
  readonly addAssistantMemory: (content: string) => Effect.Effect<string, BackendError>
  readonly deleteAssistantMemory: (memoryId: string) => Effect.Effect<void, BackendError>
  /** The monthly cap, what this month has cost, and whether changes are applied without asking. */
  readonly getAssistantStatus: Effect.Effect<AssistantStatus, BackendError>
  readonly updateAssistantSettings: (patch: AssistantSettingsPatch) => Effect.Effect<void, BackendError>
  /**
   * One model call, through the `assistant` Edge Function (it holds the API key and enforces
   * the cap). Fails "unavailable" where the function is not set up (demo mode), "limit" at the cap.
   */
  readonly assistantComplete: (request: AssistantRequest) => Effect.Effect<AssistantReply, BackendError>

  // ---- live updates ----
  /** Emits after every data change (own writes and remote ones). Queries refresh via Reactivity anyway. */
  readonly changes: Stream.Stream<ChangeNotice>
  /** Current connection state first, then every change of it. */
  readonly connection: Stream.Stream<ConnectionState>
}

export class Backend extends Context.Service<Backend, BackendShape>()("budget/Backend") {}
