# Presupuesto (app)

The web app: Effect UI (`@effect/ui`, `@effect/ui-kit`) + `effect` v4, Vite, TypeScript, own CSS.
UI in Spanish (Costa Rica); code and docs in English.

## Commands

From the repo root (`npm run setup` installs both packages):

| Command | What it does |
| --- | --- |
| `npm test` | database tests (PGlite, `supabase/tests`) |
| `npm run test:app` | Backend contract tests (Vitest, LocalBackend on PGlite in Node) |
| `npm run test:e2e` | builds, serves `dist/` with `vite preview` on :4173, runs Playwright with `/usr/bin/google-chrome` |
| `npm run build` | type-check (`tsc`) + production build into `app/dist` |

Inside `app/`: `npm run dev` (Vite dev server), `npm run preview`, `npm run typecheck`, `npm run icons`
(re-render the PNG icons from `public/icon.svg` with Chrome).

Dependencies `@effect/ui` and `@effect/ui-kit` come from `../vendor/*.tgz` (`file:` deps, plus an
`overrides` entry so the kit resolves `@effect/ui` to the same vendored file). `effect` is pinned to 4.1.6,
the version the vendored build was made with.

## Backends

One `Backend` service (`src/backend/Backend.ts`), two implementations, picked in `src/backend/select.ts`:

- **LocalBackend** (default, and always with `?local=1`): the real `supabase/migrations/*.sql`, seed and
  the test stubs (`supabase/tests/supabase-stubs.sql`) on PGlite in the browser, stored in IndexedDB.
  Two users, David and Pau, with a switcher. `?reset=1` starts from an empty database. One tab at a time.
  The SQL is imported from `../supabase` at build time (`src/backend/sql.ts`), never copied.
- **SupabaseBackend**: when `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are set
  (`app/.env.local`, see `.env.example`). Magic link + 6-digit code (PKCE), realtime on `changes`.
  **Not yet run against the live project** (this build machine cannot reach Supabase); type-checked only.
  Supabase checklist: invite-only sign-up; the two emails in `allowed_emails` (see `docs/data-model.md`);
  redirect URL = the deployed origin; email template includes `{{ .Token }}` for the code.

Both read rows as Postgres JSON (PostgREST / `to_jsonb`) and share the mappers in `src/backend/rows.ts`.
No totals are computed in TypeScript: every number comes from a view or SQL function.

## How the app is structured

```text
src/
  main.ts            entry: platform Layers only (backend, Reactivity, hash router, install prompt), SW registration
  App.ts             root: route + signed-in user, sign-in guard, account bar, route -> page
  routes.ts          AppRoute (hash routes: #/, #/nuevo-mes, #/mes/:monthId, #/mes/:monthId/historial, ...)
  domain/            Schemas and pure functions (Budget.ts types/errors, Format.ts ₡/$ formatting, Errors.ts Spanish
                     messages, HistoryText.ts Spanish text for history entries)
  backend/           Backend service, LocalBackend, SupabaseBackend, rows.ts, sql.ts, select.ts (+ LocalBackend.test.ts)
  queries/           Query.Service definitions over the Backend (BudgetQueries.ts)
  components/        shared view functions (Ui.ts, ChangeList.ts) and small components (InstallCard.ts)
  pages/             one file per route, folders mirror the URL: HomePage.ts (#/), mes/MonthPage.ts,
                     mes/agregar/AddExpensePage.ts, mes/gasto/EditExpensePage.ts, mes/extra/ExtraPage.ts
                     (add + edit extra), mes/tipo-de-cambio/RealRatePage.ts, mes/editar/EditMonthPage.ts,
                     mes/historial/HistoryPage.ts, mes/cerrar/CloseMonthPage.ts, mes/comparar/ComparePage.ts,
                     meses/MonthsPage.ts, gastos-base/BaseExpensesPage.ts + BaseExpenseEditPage.ts,
                     nuevo-mes/NewMonthPage.ts, entrar/SignInPage.ts, PlaceholderPage.ts (only "not found" now)
  pwa/               install prompt service, service worker registration
  styles/            tokens.css (design tokens), base.css (layout), components.css (shared classes), fonts.css
e2e/                 Playwright tests (phase-1..4.spec.ts) + fixtures (screenshots -> docs/evidence/phase-N/)
```

Imports: `#domain/*`, `#backend/*`, `#queries/*`, `#components/*` (package.json `imports`); relative
imports elsewhere, with `.ts` extensions.

### Data flow

- Reads: a page declares `queries: { view: { query: GetMonthView, args: ({ props }) => ... } }` and renders
  `h.queries.view` with `AsyncResult.match`. Every budget query has `reactivityKeys: () => BudgetKeys`.
- Writes: a page defines a `Command.Service` in its own file whose body calls a Backend method and maps the
  result to the page's messages (see `CreateMonth` in `NewMonthPage.ts`). Both backends call
  `reactivity.invalidate(BudgetKeys)` after every successful write and on every remote change, so all
  visible queries refetch on their own: **no `invalidates`, no manual refresh**.
- Each page provides its own query/command Layers with `Component.provide([...])` and exports
  `XNoDeps` (without) and `X` (with). `Backend` and `Reactivity` are provided once in `main.ts`.

### How to add a screen

1. Route: already in `routes.ts` for the planned screens (`MonthHistory`, `AddExpense`, `EditExpense`,
   `AddExtra`, `CloseMonth`, `Compare`). Add one there if new.
2. Page: `src/pages/mes/<...>/XPage.ts` with `Html.component({ name, props, model, message, queries })`.
   Use `Page`, `PageHeader`, `TextLink` from `#components/Ui` and the classes in `styles/components.css`
   (`.field`, `.input`, `.btn--primary`, `.card`, `.rows`/`.row`, ...). Colours and sizes only via the
   variables in `styles/tokens.css`.
3. Writes: a `Command.Service` in the page file calling the Backend method (they all exist, with tests in
   `LocalBackend.test.ts`). Map `BackendError` to text with `errorText` from `#domain/Errors`.
   After a save, navigate with `Router.navigable(AppRoute).Month.push({ params: { monthId } }).pipe(Command.asNoop)`.
4. In `App.ts`, replace the screen's `PlaceholderPage(...)` branch with `XPage(h, { key, props })`.
5. e2e: a test in `app/e2e/`, screenshot with `shot(page, "<nn>-<slug>")` into `docs/evidence/<phase>/`,
   a row in `docs/evidence/README.md`.

### Phase 2 additions (the month, day to day)

- Routes: `EditExtra` (`#/mes/:id/extra/:extraId`), `RealRate` (`#/mes/:id/tipo-de-cambio`), `EditMonth`
  (`#/mes/:id/editar`). `MonthHistory`, `CloseMonth`, `Compare` were built in phase 3/4 (below).
- Backend: `saveExpense(id, ExpenseEdit)` (fields + paid + real amount in ONE update; only changed fields are
  written; the column logic is shared in `rows.ts › expenseEditColumns`) and `updateMonthDetails(id, input)`
  (RPC `update_month_details`, migration `20261202000100`). Use them instead of chaining several writes, so a
  refused save never leaves a half-saved state.
- Queries: `GetExpense` (includes deleted rows), `ListExtraIncome` (not deleted).
- `MonthPage` now has `MonthPageMessage` with `TogglePaid` (mode `queue`, `group: ["expenseId"]`; the button is
  disabled while `h.isRunning(TogglePaid, { expenseId })`) and `SaveMonthNote`. Its view helpers are
  `MonthDef.fragment`s; add the close action (agent 3) the same way. Test ids used by e2e: `expense-row`
  (+ `data-expense-id`), `toggle-paid`, `split-left`, `split-paid-count`, `row-amount`, `row-plan`,
  `row-previous`, `row-note`, `row-extra`, `extra-*`, `real-rate-action`, `rate-planned`, `rate-actual`,
  `notes`, `saved`, `closed-notice` (the "Mes cerrado" notice), `closed-month` (the "Mes cerrado por …" line).
- Shared view functions in `Ui.ts`: `TextField` (label + input + error + hint, `big` for the ₡ style),
  `ChoiceGroup` (big `aria-pressed` buttons), `SwitchRow` (`role="switch"`), `FieldError`, `ClosedNotice`,
  `Saved`, `NoteIcon`. They are generic over the message type: pass the message (or `(value) => message`),
  so they need no `fragment`. `ChangeList` renders history entries described by `HistoryText.describeChange`
  (old value in `<s>` → new, then "who · when"): reuse both on the Historial screen.
- Money fields: `typedColones` (on input: digits only, dot thousands), `parseColones` (to a number),
  `colonesField` (number → field text). Rates/USD fields use `parseAmount` / `numberField` (decimal comma).
- Edit forms seed their Model from a query `onChange` message until the person touches a field
  (`touched` flag). Don't seed only "when the form is null": a cached, stale value is served first and the
  fresh one arrives right after (Query serves stale entries at once while refetching).
- Closed month: wrap a form's fields in `<fieldset class="plain" disabled>` and hide save/delete buttons; show
  `ClosedNotice`.
- Delete confirmations are in-page (`.confirm` block with "No, volver" / "Sí, eliminar"), never `confirm()`.

### Phase 3/4 additions (traceability, closing, comparison, base expenses)

- Database: migration `20261203000100_history_tx_and_base_tools.sql` (tests: `supabase/tests/phase-3-4.test.mjs`):
  `changes.tx_id` (one operation = one transaction id), `change_history` gains `tx_id`, `base_change_id`
  (an expense update made by a base expense edit), `row_amount_crc`, `row_pay_period_id`; functions
  `update_base_expense` (returns updated count per month), `base_expense_impact` (follows / paid /
  hand_edited / closed per linked expense), `make_expense_repeat`, `month_comparison_preview`.
- Backend: `saveBaseExpense`, `getBaseExpenseImpact`, `makeExpenseRepeat`, `previewMonthComparison`;
  `listMonths` now reads `month_summary` and carries `remaining`; `HistorySummary.deletedCount`;
  `HistoryEntry` gains `txId`, `baseChangeId`, `rowAmountCrc`, `rowPayPeriodId`.
- Routes: `Months` (`#/meses`), `BaseExpenses` / `NewBaseExpense` / `EditBaseExpense`
  (`#/gastos-base[/nuevo|/:baseId]?mes=<monthId|nuevo>`, `mes` = where "Volver" goes), `MonthHistory` has
  `?filtro=agregados|cambios|eliminados` and `?cambio=<changeId>` (shows that change and its undo).
- History text: `HistoryText.historyItems` (kind, category, tone, title, lines; folds everything of the
  "Mes creado" transaction into one entry), `historyKind`, `undoLabel` (null = no button: closed month,
  already undone, month/split creation, close/reopen), `dayHeading`. Errors: `undoErrorText`.
- `ChangeList` items take an optional `undo` control (`UndoControl`: label, message, busy, done, error) and
  `note`; `UndoControlView` is used by the Historial too. `MonthNav` (prev/next/all, `closedLine`,
  `neighbours`), `Comparison` (`ComparisonGroups`, `comparisonSummary`).
- Undo commands are per page (`UndoFromHistory`, `UndoExpenseChange`), `group: ["changeId"]`, disabled
  while `h.isRunning(Cmd, { changeId })`. Outcomes are kept in the model by change id.
- Home opens the latest OPEN month (latest month if all are closed).
- Test ids added: `history-entry` (+ `data-change-id`, `data-kind`), `entry-meta`, `entry-title`,
  `entry-undone`, `entry-undo-of`, `undo-button`, `undo-done`, `undo-error`, `history-filters`,
  `history-empty`, `focus-notice`, `deleted-link`, `base-link`, `compare-card(-detail)`, `close-action`,
  `reopen-action`, `close-section`, `close-confirm`, `reopen-confirm`, `close-split-30|15`, `close-left`,
  `month-nav`, `month-prev|next|all`, `month-item`, `month-state`, `month-remaining`, `compare-*`,
  `totals-*`, `base-item`, `base-30|15|inactive`, `base-impact`, `impact-row`, `base-result`,
  `base-active`, `repeat-offer`, `repeat-linked`, `base-expense-link`, `new-month-compare(-summary)`.

### LocalBackend inspector (e2e)

In local mode `window.__presupuestoLocal` has `sql(query, params)` (runs as the database owner: read state,
or simulate a change made elsewhere that the screen has not heard about) and `call(method, ...args)` (a
Backend method as the signed-in user; the app refreshes). Helpers `localSql` / `localCall` in
`e2e/fixtures.ts`, plus `createDecember(page, who)` and `shotIn("phase-N")`.
Note: PGlite uses relaxed durability, so a `sql(...)` write may not be flushed before a `page.reload()`;
avoid reloading right after one (use `call(...)` or navigate inside the app instead).

**Never with Supabase** (`src/backend/inspector.ts`): it is set only through `exposeInspector(_, "local")`
(LocalBackend with `exposeInspector: true`). When `select.ts` picks SupabaseBackend it first calls
`sealInspector()`, which deletes the global and redefines it as a non-writable, non-configurable
`undefined`; after that `exposeInspector` throws and a plain assignment throws in strict mode, so no code
loaded later can bring it back. Tested in `src/backend/inspector.test.ts` (builds the real Supabase layer
with a fake URL in Node). `?local=1` still forces LocalBackend in a Supabase-configured build: then there is
no Supabase backend in the page, only the local demo database.

### Deterministic e2e runs

The `test` fixture in `e2e/fixtures.ts` starts every page's clock at 30 Nov 2026 3:41 p. m. (Costa Rica)
with `page.clock.setSystemTime` (`setClock(page, "16:05")` moves it). PGlite's `now()` follows the page's
`Date`, so stored timestamps start there too and base-expense propagation ("current month" =
Noviembre 2026) does not depend on the real date. Re-running the suite leaves `git status` clean.
Do NOT use `clock.setFixedTime`: Emscripten's IDBFS persists only files whose mtime changed, so with a
frozen clock nothing after the first sync reaches IndexedDB and a reload loses the data. What still varies:
the seconds/milliseconds of stored timestamps and the uuids (neither is on screen). Keep each screenshot
within the first minute of its test (or after a `setClock`), or the minute shown could change.

## Gotchas (Effect UI and friends)

- `staleTime` is required on every `Query.Service`.
- A Context.Service in effect v4 has no `asEffect()`; build layers with `Backend.useSync((backend) => ...)`
  or `Effect.gen(function* () { const b = yield* Backend })`.
- A component's `view` must return an element: wrap optional content (`cond && h.section...`) in a parent.
- A component with no props is still called with an options object: `InstallCard(h, {})`.
- View helpers that send a specific component's messages must be `Def.fragment((h, ...) => ...)`, not
  generic `<M>(h: Html.H<M>)` functions (those can't build that component's messages).
- `.attr("novalidate", "")` (string), `aria-*` booleans as `"true"`/`"false"`.
- Reactivity must be the SAME instance for the Backend and the query cache: `main.ts` uses
  `Layer.provideMerge(Reactivity.layer)` over the platform layers passed to `BrowserHost.mount`.
- `BrowserHost.mount` appends to `#root`; the static "Cargando…" is hidden by CSS once the app renders.
- PGlite logs one `ErrnoError` page error the first time it creates its IndexedDB store; harmless (the
  e2e helper `collectErrors` ignores exactly that one).
- `<input type="month">`/`type="date"` render in the browser's UI locale (English in this Chrome).
- `getByLabel("X")` in Playwright also matches a `<main>`/`<form>` with `aria-label="X"`; when a field label
  equals the page title use `getByRole("textbox", { name })`.
- `page.goto` to a URL that differs only in the hash does not reload the app (hash navigation).
