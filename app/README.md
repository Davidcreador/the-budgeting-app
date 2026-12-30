# Presupuesto (app)

The web app: Effect UI (`@effect/ui`, `@effect/ui-kit`) + `effect` v4, Vite, TypeScript, own CSS.
UI in Spanish (Costa Rica); code and docs in English.

## Commands

From the repo root (`npm run setup` installs both packages):

| Command | What it does |
| --- | --- |
| `npm test` | database tests (PGlite, `supabase/tests`) |
| `npm run test:app` | Backend contract tests (Vitest, LocalBackend on PGlite in Node) |
| `npm run test:e2e` | builds `dist/` and `dist-e2e-supabase/`, serves them with `vite preview` on :4173 / :4174, runs Playwright with `/usr/bin/google-chrome` (under `xvfb-run` when available, see Phase 5) |
| `npm run build` | type-check (`tsc`) + production build into `app/dist` |

Inside `app/`: `npm run dev` (Vite dev server), `npm run preview`, `npm run typecheck`, `npm run icons`
(re-render the PNG icons from `public/ave.png` with Chrome). Set `CHROME_PATH` to use a different
Chrome or Chromium executable for icons and browser tests.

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
  **Not yet run against the live project** (this build machine cannot reach Supabase). Tested with a fake
  supabase-js client (`SupabaseBackend.test.ts`) and, in a browser, against a fake Supabase HTTP API
  (`e2e/phase-5-supabase.spec.ts`); the owner's steps and checks are in `docs/SETUP.md`.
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
  components/        shared view functions (Ui.ts, ChangeList.ts) and small components (InstallCard.ts, NotesBoard.ts)
  pages/             one file per route, folders mirror the URL: HomePage.ts (#/), mes/MonthPage.ts,
                     mes/agregar/AddExpensePage.ts, mes/gasto/EditExpensePage.ts, mes/extra/ExtraPage.ts
                     (add + edit extra), mes/tipo-de-cambio/RealRatePage.ts, mes/editar/EditMonthPage.ts,
                     mes/historial/HistoryPage.ts, mes/cerrar/CloseMonthPage.ts, mes/comparar/ComparePage.ts,
                     meses/MonthsPage.ts, gastos-base/BaseExpensesPage.ts + BaseExpenseEditPage.ts,
                     nuevo-mes/NewMonthPage.ts, entrar/SignInPage.ts, notas/NotePage.ts (the note editor),
                     super/*, PlaceholderPage.ts (only "not found" now)
  pwa/               install prompt service, service worker registration
  styles/            tokens.css (design tokens), base.css (layout), components.css (shared classes), notes.css
                     (paper notes), fonts.css and cordillera.css (shared visual theme and responsive layouts)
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
  (RPC `update_month_details`, migrations `20261202000100` and `20261225000100`, which can also correct which month it is). Use them instead of chaining several writes, so a
  refused save never leaves a half-saved state.
- Queries: `GetExpense` (includes deleted rows), `ListExtraIncome` (not deleted).
- `MonthPage` now has `MonthPageMessage` with `TogglePaid` (mode `queue`, `group: ["expenseId"]`; the button is
  disabled while `h.isRunning(TogglePaid, { expenseId })`) (`SaveMonthNote` and the notes text box were replaced
  by the notes board in the notes phase, see "Notes as paper notes" below). Its view helpers are
  `MonthDef.fragment`s; add the close action (agent 3) the same way. Test ids used by e2e: `expense-row`
  (+ `data-expense-id`), `toggle-paid`, `split-left`, `split-paid-count`, `row-amount`, `row-plan`,
  `row-previous`, `row-note`, `row-extra`, `extra-*`, `real-rate-action`, `rate-planned`, `rate-actual`,
  `saved`, `closed-notice` (the "Mes cerrado" notice), `closed-month` (the "Mes cerrado por …" line).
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

`shotIn` freezes CSS animations (`animations: "disabled"`): the voice panel's moving bars used to differ on every run.

Notes have no animation. Found with `phase-8/04-done-note.png`: the notes' entrance (translate + scale, replayed
each time the board mounted within 30 s of a note's creation) and the "lista" stamp (scale 1.7, wider than its note)
were still running when the test tapped "Lista"; depending on how far they had got when the tap's re-render landed,
Chrome left a neighbouring edge rasterised slightly differently for good (the same 2 px column, up to 6 levels off),
so the picture depended on machine load (reproduced on the old build by waiting 0 / 200 / 600 / 1000 ms before the
tap: two different stable pictures). Opacity-only fades shrank that to 1 level in that test, but a full run still
produced a 3-level difference on the tilted tape / stamp of `16-wide-board.png`, so the fades were removed too
(and the stamp is no longer rotated). Rule: no keyframe animation on tilted elements that end up in screenshots.

### Phase 5 additions (finishing layer, real services)

**Playwright projects** (`playwright.config.ts`, all on the system Chrome; `e2e/run.sh` starts
Playwright under `xvfb-run` when there is no display):

| Project | Build / port | What |
| --- | --- | --- |
| `local` | `dist` :4173 | phase-1..5 on LocalBackend. This Chrome has `navigator.gpu` but **no adapter**: the shader's fallback path. |
| `webgpu` | `dist` :4173 | `phase-5-webgpu.spec.ts`. `--enable-unsafe-webgpu` + Vulkan on SwiftShader gives a software WebGPU adapter. Headless Chrome gets the adapter but never composites a WebGPU canvas into screenshots; a headed Chrome on the virtual display does, so this project is headed when `DISPLAY` is set. |
| `supabase` | `dist-e2e-supabase` :4174 | `phase-5-supabase.spec.ts`, `phase-11-supabase.spec.ts`: a build with `VITE_SUPABASE_URL=https://fake-project.supabase.test`; `e2e/fake-supabase.ts` answers every request with `page.route` (tiny GoTrue + PostgREST; rows from the real SQL views run on PGlite in Node, timestamps pinned). Realtime's websocket is refused there. |

**"Quedarían" shader** (`components/heroMood.ts`, `components/HeroShader.ts`, `components/heroShaderGpu.ts`):
- `heroMood(remaining, salaryCrc)` (both from `month_summary`) gives the tone (`plenty` ≥ 40 % left,
  `some`, `little` < 15 %, `negative`), three colours and the pace. The canvas adds an 8% tint over
  `public/cordillera.webp`. The WebGPU browser test checks the displayed balance and label against
  the combined background at a minimum contrast ratio of 4.5 to 1.
- `AnimateHero` is a `Mount.makeStream` on the card's `<canvas>` (the Effect UI way to hand an element
  to an imperative renderer, like the canvas examples): it lazy-imports `heroShaderGpu.ts` (the
  `shaders` package, a separate ~2.9 MB chunk not precached by the service worker), runs
  `createShader` with a `MeshGradient`, follows new moods through the mount's `changes`, pauses with
  an `IntersectionObserver` and `visibilitychange`, and reports `running` / `paused` / `unavailable`
  (`MonthPage` model `heroShader`, shown as `data-shader` on the card). `unavailable` (reduced
  motion, no `navigator.gpu`, no adapter, import failed, GPU gave up) removes the canvas and leaves
  the static landscape visible. `data-tone` carries the tone.
- Telemetry of the `shaders` package is off (`disableTelemetry: true`); the e2e test asserts that the
  page makes no request outside its origin.
- Closing effect: after "Sí, cerrar mes" succeeded, `CloseMonthPage` navigates to
  `#/mes/<id>?efecto=cierre`; `MonthPage` puts an overlay `<canvas>` with the one-shot
  `PlayCloseEffect` mount (Ripples, 1.5 s, at most 35 % opacity), then replaces the address without
  `efecto`. The close is already written before any of this. Reduced motion / no WebGPU: the mount
  ends at once.
- Test seam: `window.__presupuestoStillShaders = true` (set by the WebGPU e2e test) draws at speed 0
  and stops after a few frames, so committed screenshots do not depend on time.

**Live updates**: `ChangeNotice` has `changeId` and `changedBy`; `Backend.getChange(id)` reads one
`change_history` row. LocalBackend installs (not as a migration) an `AFTER INSERT` trigger on
`public.changes` that `pg_notify`s, and listens with `db.listen`: a change by someone other than the
signed-in user is a `remote` notice (refresh + "Actualizado"). Inspector: `callAs("Pau", method, ...)`
runs a Backend method as the other user without the app's own refresh (e2e helper `localCallAs`);
`sql(...)` writes stay quiet (`presupuesto.quiet`), as before. SupabaseBackend opens the Realtime
channel only while signed in (opened on `INITIAL_SESSION`/`SIGNED_IN` with a session, removed on
`SIGNED_OUT` and when the Layer closes), ignores its own inserts, and refreshes on every
`SUBSCRIBED` (rejoin after a dropped connection). `App` shows `UpdateNotice` (who changed what, from
`HistoryText.remoteChangeText`, with a link to the entry) until dismissed.

**Offline reading** (`backend/OfflineCache.ts`, Supabase mode only). Why IndexedDB at the Backend
layer and not the service worker: the Supabase reads are many authenticated PostgREST calls
(several per screen, some `POST /rpc`), which the Cache API cannot key well and which carry
per-user tokens; the app also needs to know *that* it is showing a copy and *from when* (the banner)
and to refuse writes, which only the Backend can do. So every successful read of the months list,
the Mes view, extras, comparison and history is saved per user (`<userId>:<name>`) with its time;
when a read fails for lack of network (or the browser is offline: then without waiting for
supabase-js's GET retries) the copy is served and `Backend.connection` turns `{ online: false,
cachedAt }`. Every write is refused first with `BackendError` "offline" (never queued). The user
remembered from the last online read lets a stored session open offline. Sign-out clears it all.
The service worker still provides the offline app shell. `App` shows the "Sin conexión · datos de
<hora>" banner; `MonthPage` disables its controls.

**Sign-in** (`pages/entrar/SignInPage.ts`): steps `email` → `code`; client checks for the address and
the 6 digits; `toAuthError` maps GoTrue errors to `rate_limited`, `expired`, `not_allowed`,
`network`. A refused address (`otp_disabled`) is treated as sent, so the screen never says whether
an address has access. A failed magic link (`error_code` in the address) becomes a notice
(`pwa/authRedirect.ts`, read and cleaned in `main.ts` before the router). Session restore: supabase-js
`persistSession` + `appProps` reading `currentUser`. Sign-out uses `scope: "local"`.

**Mes layout** starts with the month selector, balance, salary and payments. Unpaid items come
first inside each date. Completed dates fold automatically unless the user chose their visibility.
The pinned Agregar gasto action selects the first open date with unpaid expenses. Each date also
has its own shortcut. History, exchange rate, extras, notes and secondary links follow the payments.
The avatar opens Más. Row links repeat the visible text in their accessible name (WCAG 2.5.3).

**Test modes**: `?delay=<ms>` (local mode only) delays every `get*`/`list*`/`preview*` Backend read so
loading states can be asserted. (PGlite's relaxed durability still applies: with
`relaxedDurability` its `syncToFs()` does not wait for IndexedDB, so tests wait ~0.5 s before a
reload that must see a write.)

**Screenshots**: `shotIn` blurs the focused element, moves the mouse away and waits two frames, and
keeps the committed file when the new picture differs only by antialiasing noise (≤ 2 per channel
on ≤ 0.2 % of the pixels, of which at most 40 may differ by 3 to 8: the edges of tilted notes and small rounded marks), so a second run leaves `git status` clean.

**Accessibility checks**: `phase-5-a11y.spec.ts` runs axe-core (WCAG 2.1 A/AA tags) on every screen
and checks overflow and tap targets at 360 / 390 / 430 / 1280 px, plus the focus outline; the sign-in
and offline screens of Supabase mode are checked in `phase-5-supabase.spec.ts`.

### Phase 6 additions (moving around)

- **Bottom bar** (`App.ts` › `TabBar`, `routeTab`, `routeMonthId`): Mes, Historial, Gastos base, Meses on every
  signed-in screen. `App` keeps `monthId`, the month last looked at, so "Mes" and "Historial" return to it.
  Test ids `tab-bar`, `tab-month|history|base|months`.
- **Block totals** (`MonthPage.ts` › `SplitTotals`): Total / Pagado / Falta from `pay_period_summary`
  (`split-totals`, `split-totals-total|paid|left`).
- **Leaving a screen** (`pwa/back.ts`): the header's "Volver" / "Cancelar" (`.page-header__actions > a.text-link`,
  styled as a button above the title) goes back one history entry when the entry before is where the link
  points; forms leave with the `Leave` command after a save (back, or replace). So the phone's back gesture
  never returns to a saved form and the router restores the month's scroll position. `Nuevo mes` and
  `Cerrar mes` replace their entry. A new form page: use `Leave.make({ to: AppRoute.X.href(...) })` and
  provide `Leave.layer`.

### Phase 7 additions (sign-in)

- **Password first** (`pages/entrar/SignInPage.ts`): steps `password` (default) → `email` → `code`. A failed
  email link (`props.notice`) starts on `email`. Backend: `signInWithPassword`, `setPassword`
  (`updateUser({ password, data: { has_password: true } })`), `hasPassword` (reads that flag from the
  session's user metadata; true when signed out or in local mode).
- **Cuenta** (`pages/cuenta/AccountPage.ts`, route `Account` = `#/cuenta`, linked from the account bar):
  create or change the password. `App` shows the `password-offer` notice while `hasPassword` is false.
  The `HasPassword` query takes `{ userId }` only so it is asked again for each signed-in person.
- **Why not the link**: Supabase's PKCE link only completes in the browser that asked for it, and mail
  apps open links elsewhere (and scanners use them up). The 6-digit code needs `{{ .Token }}` in the Magic
  Link email template (`docs/SETUP.md` step 6).
- The session is supabase-js's (`persistSession`, refresh tokens); the backend also asks the browser to keep
  its storage (`navigator.storage.persist()`).

### "Súper": shopping lists (evidence `docs/evidence/phase-11/`, audit `docs/ux/super-audit.md`)

A list is made on purpose, there can be any number open, and it can belong to a pay split. **Nothing is created by
visiting a screen**; keep it that way. Rules and reads: `docs/data-model.md` › Groceries › Shopping lists.

- **Names in code**: `ShoppingList` (summary), `ShoppingLine`, `ShoppingListDetail` in `domain/Groceries.ts`; the usual list
  is `UsualList` / `UsualProduct`. The database keeps `grocery_trips` / `grocery_trip_items`; notes keep the scope
  `{ kind: "trip", tripId }`. On screen: "lista", "compra", "la lista de siempre", "Pago 30"; never "viaje".
- **Supermarkets** (evidence `docs/evidence/phase-13/`): each product has a supermarket or none (`ProductInput.storeId`:
  left out = keep, or on a list the one it is known by; null = none). `components/GroceryStores.ts` draws the row colour (`store--<color>` classes in
  `components.css`, keyed by `grocery_stores.color`), the tag with the name and the "Por supermercado" card; the
  drop-down is `SelectField` on `ProductPage` and on the form that writes products on a list (`ShoppingListPage`,
  `model.store`: null until one is chosen; meanwhile it shows the supermarket of the known product being written). `StoresPage` / `StorePage` (`#/super/supermercados`) add, rename, recolour
  and hide them; `listGroceryStores` returns hidden ones too, so callers filter `active`. `UsualList.stores` and `ShoppingListDetail.stores` come from the
  database's per-supermarket views; `applyPendingTicks` redoes them for ticks kept without signal. Finishing
  (`FinishListPage`: `receipts`, `paidByStore`) sends `FinishInput.paidByStore`; `Backend.listStoreSpending` reads
  what was paid per month and supermarket (today only the assistant's `get_supermarket_spending` uses it).
- **Screens** (`pages/super/`): `GroceriesPage` (`#/super`: open lists, last finished, the rest), `NewListPage`
  (`/nueva`; the button that says how to start creates the list), `ShoppingListPage` (`/:listId`, in its three states),
  `EditListPage` (`/:listId/editar`: name, split, delete), `FinishListPage` (`/:listId/terminar`), `ProductPage` (a line,
  or a usual product), `ListsPage` (`/terminadas`, `/eliminadas`), `UsualListPage` (`/lista`). Shared views: `pieces.ts`.
- **The bar** (`list-bar`): sticky at the top; the figures come from `grocery_lists`. Products without a price are not in the
  total and the bar says how many. `html:has(.list-bar)` sets the scroll padding so focus is not hidden under it.
- **Swipe to remove** (evidence `docs/evidence/phase-14/`): the rows of an open list and of the usual list are a `SwipeRow`
  (`components/SwipeRow.ts`) over a "Quitar" button. `pwa/swipe.ts` is the gesture, one set of listeners for all rows: a short
  swipe uncovers the button, one across most of the row presses it. It only moves the row (`--swipe`) and clicks the button, so the
  keyboard and screen readers use the same one. Nothing is asked: the page hides the row at once (`model.hidden`) and
  `UndoToast` offers "Deshacer" for 7 seconds (`UndoTime`) or until a product is added. Not offered without signal.
- **Adding**: the form empties on submit and keeps the focus (`HtmlCommand.focus`); `AddProduct` is a queued command; a
  refused product comes back with its reason. Suggestions are a query with `debounce`.
- **Mes** (`SplitLists` in `MonthPage`): the split's lists under its totals, from their own query: if it fails, the month
  still shows.
- **Finishing on an expense that is paid already** adds to it. The figures ("ya anotado", "con esta compra", over the plan) come
  from `grocery_finish_targets` for the amount typed, and the button waits until they are for that amount. The expense's
  screen (`EditExpensePage` › `Lists`, `expense-lists`) shows the lists behind its real amount and what was put by hand.
- **Offline** (SupabaseBackend): `setLineChecked` is the ONE write that is queued, by line id, for every list together
  (`grocery-pending-ticks`). Reading the overview keeps every open list with its lines on the device, so any of them opens
  without signal. `applyPendingTicks` redoes one list's figures while its ticks wait; `sendWaiting` runs before each read.
- **Local mode**: the grocery tables also NOTIFY (as Supabase publishes them), so `callAs("Pau", ...)` shows live.
- **Prices**: "Precio por unidad"; with a quantity that is just a number the line is quantity x price, worked out by the
  database (`price_crc`). `linePreview` shows it while typing, with the same rule as `grocery_quantity_units`.
- Test ids: `open-list`, `list-name|amount|progress|pay`, `new-list`, `start-usual|empty|copy`, `copy-choice`, `pay-choice`,
  `list-bar`, `list-total|in-cart|left|unpriced|pending`, `add-product`, `suggestion`, `shop-line`, `line-toggle|edit|price|detail|note`,
  `finish-list|target|targets|submit|hint|closed|missing`, `finished-*`, `last-finished`, `list-row`, `copy-list`, `restore-list`,
  `split-list`, `usual-*`. Helpers: `e2e/lists.ts`; a grocery API on a real database: `e2e/fake-groceries.ts`.

### The assistant ("Asistente", the finance agent; evidence `docs/evidence/phase-10/`)

From the owner: an agent in the app that knows everything the app knows, learns how the household manages its
money, gives useful help, can make the changes itself, and runs on his Anthropic API credits.

- **Where things run.** The agent's loop runs in the browser (`src/assistant/engine.ts`) and its tools are the
  `Backend` methods the screens use (`src/assistant/tools.ts`), so a change it makes follows the same rules as one
  made by hand: row level security, the history, "Deshacer", closed months. The Anthropic API key is never in the
  browser: requests go through the Edge Function `supabase/functions/assistant` (`docs/SETUP.md` step 15), which
  checks the session and the household, enforces the monthly limit, adds the key, forwards the request to the
  Claude Messages API and records what it cost (`assistant_usage`).
- **Model call**: `src/assistant/model.ts` (official `@anthropic-ai/sdk`, loaded on first use): Claude Opus 5.5,
  adaptive thinking, effort `medium`, streaming, prompt caching on the stable prefix (tools + system prompt), and
  server-side refusal fallbacks. The function forwards only that model (`meter.ts` › `ALLOWED_MODELS`).
- **Prompt**: `src/assistant/prompt.ts`. The system prompt never changes (cached); who is asking, today's date
  and the household's memory go in a `<contexto>` block in the first user message.
- **Approval**: reads and memory tools run at once. A write stops the run and shows "El asistente propone este
  cambio" with "Aprobar" / "Rechazar" (the text comes from the tool's `describe`, computed from the database
  before anything is written). Writing a new message instead rejects it. With "Aplicar cambios sin preguntar"
  (household setting) writes run at once.
- **Stored** (migration `20261216000100_assistant.sql`, `docs/data-model.md` › Assistant): the conversation
  (each person's own, the API messages as sent, saved after every step so a closed app resumes), the shared
  memory, the usage, the settings.
- **Screens** (`pages/asistente/`): `AssistantPage` (`#/asistente`, tab "Asistente") and `AssistantSettingsPage`
  (`#/asistente/ajustes`: spent this month vs. the limit, the switch, what it remembers with "Olvidar").
- **Navigation**: the bottom bar has four tabs (Mes, Súper, Asistente, Más). "Más" (`#/mas`, drawn in `App.ts`)
  lists Historial, Gastos base, Todos los meses, Ajustes del asistente and Cuenta; their screens mark "Más".
- **The answer as it is written**: `model.ts` reports the text so far (`onText`), `assistant/live.ts` passes it
  to the screen (`chat-live`), and the saved answer replaces it. Paragraphs, lists and bold are drawn by
  `assistant/richText.ts`; nothing else is interpreted.
- **Voice** (`assistant/voice.ts`): the microphone button starts a conversation by voice with the browser's own
  Web Speech API (no other service or key): listen (`SpeechRecognition`, es-CR) → send → read the answer aloud
  (`speechSynthesis`, amounts said as "25000 colones") → listen again. A short spoken "sí" / "no" answers a
  waiting proposal (`spokenDecision`). Two silent turns end it. Where the browser has no speech recognition the
  button explains so. The Pages header allows microphone requests from this origin only.
  Browser permission is still required. Test ids: `chat-voice`, `voice-panel` (`data-voice`), `voice-status|heard|interrupt|stop|note`.
- **Local mode** has no function: the screen says the assistant is not connected. The e2e tests set
  `window.__assistantEndpoint` to a scripted Messages API (`e2e/fake-assistant.ts`).
- Test ids: `tab-assistant`, `chat`, `chat-empty`, `chat-suggestion`, `chat-user|assistant|looked|change`
  (`data-outcome`), `chat-proposal`, `chat-approve|reject`, `chat-busy|error|retry`, `chat-input|send|new|settings`,
  `assistant-spend|spent|save-cap`, `assistant-memory`, `assistant-memory-row|empty`.

### Notes as paper notes (evidence `docs/evidence/phase-8/`)

From the owner: notes should not be a text box that just gets saved; each note should look like a note.

- **Database**: migration `20261208000100_notes.sql` (see `docs/data-model.md` › Notes): `notes` (one per note, on a
  month or a trip), audited, locked with its closed month / finished trip, undoable; reads `month_notes`,
  `trip_notes`, `note_board_info`, `note_list`, `note_history`. The old `months.note` / `grocery_trips.note`
  texts were turned into notes by the migration and are no longer written.
  Then `20261208000200_notes_quieter.sql`: `month_notes` / `trip_notes` return `note_board_list` rows (open first,
  "lista" last, `folded` past two "lista" notes) and `change_history.in_overview` (false for a colour-only note
  change). Order, folding and counts come from these reads; the board does not sort or count.
- **Domain / Backend**: `domain/Notes.ts` (`Note`, `NoteBoard`, `NoteScope` = `{ kind: "month", monthId }` |
  `{ kind: "trip", tripId }`, colours with their Spanish names, the 500-character check), `backend/noteRows.ts`,
  `queries/NoteQueries.ts` (`GetNoteBoard`, `GetNote`, `GetNoteHistory`), the `notes` block of `Backend.ts`.
  Supabase mode: boards, notes and note histories are kept for offline reading; **note writes are refused
  offline** (BackendError `offline`), like every write on the Mes screen; ticks on shopping lists stay the only queued write.
- **One board for both places**: `components/NotesBoard.ts` (props `scope`, `title`) is used by `MonthPage`
  ("Notas del mes", where the text box was) and `ShoppingListPage` ("Notas de esta lista"; there a done note is "hecha", because "lista" is the shopping list: `doneWords`).
  Header row: the title, "n pendientes · n listas" and, with at least one note, a small "+ Nueva nota" pill
  (`note-new`). With no notes the board is one short dashed line ("Nueva nota" / "Todavía no hay notas este mes.",
  `notes-empty`). Each note is an `<article>` whose link (`note-open`, stretched over the card) opens the editor and
  whose round button (`note-done`, `aria-pressed`, "Lista: …") marks it done (`ToggleNoteDone`, queued per note).
  "Lista" notes come after the open ones; the ones the database marks `folded` (more than two "lista" notes) sit
  behind "Ver listas (n)" (`notes-folded-toggle`, a button with `aria-expanded` / `aria-controls`, closed at first).
  Locked (closed month, finished trip) or offline: no "Nueva nota", no "Lista" buttons, a notice (`notes-locked`);
  the fold still opens.
- **Editor**: `pages/notas/NotePage.ts`, routes `MonthNoteNew` (`#/mes/:monthId/notas/nueva`), `MonthNote`
  (`#/mes/:monthId/notas/:noteId`), `GroceryNoteNew` (`#/super/:listId/notas/nueva`), `GroceryNote`
  (`#/super/notas/:noteId`). Saving / deleting leave with `Leave` (back gesture as on the other forms). Read only:
  the text as a paragraph (`note-read`), no swatches or buttons. "Cambios de esta nota" is folded behind
  "Ver cambios (n)" (`note-changes-toggle`, `aria-expanded`); open, each entry says what happened once
  (`HistoryText.noteChangeText`: "Marcada como lista" / "David · hoy 3:41 p. m.", no "Nota lista" under it), with
  Deshacer on text / colour / lista changes, Restaurar on a delete, and nothing on the note's creation (deleting the
  note removes it). A month note links to the Historial's "Notas" filter.
- **Look** (`styles/notes.css`, colours in `tokens.css` › `--note-*`): the notes sit on the page ground like any
  other section (no board panel). Slightly muted paper colours, a kraft tape strip, a hairline plus a soft shadow (as
  light as the app's cards), small paper corners with the bottom-right one at `--radius-sm` (curled), a barely-there
  static tilt per note (at most 0.5°, `tilt-<sort_order % 4>`, so a note keeps its angle when others are added; the
  editor is straight); "lista" = flat, colour drained to 35 %, a small "Lista · <who>" stamp, regular weight (never
  strikethrough). Two CSS columns inside the page column at every width (same left edge and width as the other
  sections). Long notes (> 160 characters or > 6 lines) are clamped to 8 lines with "ver más"; the editor shows the
  whole text. No motion on notes (see "Deterministic e2e runs"); under `prefers-reduced-motion` no tilt either.
  `components/notesPalette.test.ts` checks every colour at 4.5:1.
- **History text**: `HistoryText` kinds `Nota agregada`, `Nota cambiada`, `Nota lista`, `Nota reabierta`,
  `Nota eliminada`, `Nota restaurada`; text changes show old → new cut to 80 characters. Historial chips: Todo,
  Agregados, Cambios, Eliminados (these list only `inOverview` entries: a colour-only note change is left out) and
  Notas (every change of the month's notes; `?filtro=notas`). "Historial del mes" counts `inOverview` entries. The
  "Actualizado" notice for a note is two lines (`update-notice--brief`): "Pau cambió la nota" (or "agregó la nota",
  "cambió el color de", "marcó como lista", …) with "Ver" and ×, then the note's first 40 characters
  (`change_history.row_name`, `update-notice-excerpt`); no old → new text and no time ("Actualizado" is read out
  to screen readers, not shown). "Ver" opens the note.
- **Eliminados (n)** on Mes counts deleted expenses, extras and notes ("Un gasto, extra o nota que se puede
  restaurar."); Historial › Eliminados lists a deleted note with Restaurar like any deleted row.
- **Test mode** `?antes=<migration prefix>` (local mode only, `select.ts`): open the local database with only the
  migrations before it, to test a migration on an existing database (the next open without it applies the rest).
- Test ids: `notes-board` (+ `data-scope`), `notes-count`, `notes-empty`, `notes-locked`, `note-new`, `note-card`
  (+ `data-note-id`, `data-color`, `data-done`), `note-open`, `note-body`, `note-more`, `note-author`, `note-stamp`,
  `note-done`, `note-editor`, `note-paper`, `note-text`, `note-read`, `note-count`, `note-colors`,
  `note-color-<key>`, `note-save`, `note-toggle-done`, `note-restore`, `note-deleted`, `note-changes`,
  `note-changes-toggle`, `note-no-changes`, `notes-folded-toggle`, `update-notice-link`, `update-notice-excerpt`.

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
- `<input type="month">`/`type="date"` render in the browser's UI locale (English in this Chrome; Spanish
  on a phone set to Spanish). `lang="es-CR"` on `<html>` does not change Chrome's date format.
- A `Mount`'s body runs once per element; anything time-dependent inside a Backend Effect built once
  (like the offline cache's checks) must be inside `Effect.suspend`, or it is decided at construction.
- supabase-js retries a failed GET up to 3 times (1 s, 2 s, 4 s): check `navigator.onLine` first when
  serving offline copies.
- `getByLabel("X")` in Playwright also matches a `<main>`/`<form>` with `aria-label="X"`; when a field label
  equals the page title use `getByRole("textbox", { name })`.
- `page.goto` to a URL that differs only in the hash does not reload the app (hash navigation).
