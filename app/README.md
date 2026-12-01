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
  domain/            Schemas and pure functions (Budget.ts types/errors, Format.ts ₡/$ formatting, Errors.ts Spanish messages)
  backend/           Backend service, LocalBackend, SupabaseBackend, rows.ts, sql.ts, select.ts (+ LocalBackend.test.ts)
  queries/           Query.Service definitions over the Backend (BudgetQueries.ts)
  components/        shared view functions (Ui.ts) and small components (InstallCard.ts)
  pages/             one file per route, folders mirror the URL: HomePage.ts (#/), mes/MonthPage.ts,
                     nuevo-mes/NewMonthPage.ts, entrar/SignInPage.ts, PlaceholderPage.ts
  pwa/               install prompt service, service worker registration
  styles/            tokens.css (design tokens), base.css (layout), components.css (shared classes), fonts.css
e2e/                 Playwright tests + fixtures (screenshots -> docs/evidence/phase-1/)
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

`MonthPage` currently has no messages (`message: Schema.Never`); the paid toggle, notes editing and close
action add a `MonthPageMessage` enum and Commands there. The paid indicator in each row is a `span` today;
make it the `<button aria-pressed>` from the design when adding the toggle.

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
