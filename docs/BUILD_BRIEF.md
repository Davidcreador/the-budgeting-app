# Build brief (shared context for every build agent)

Read this whole file before doing anything. It is the standing contract for the build.

## Product

A two-person household budgeting web app (David and Pau, Costa Rica) that replaces a paper notebook.
UI language: Spanish (Costa Rica). Code, comments, commits and docs: English.

- One salary payment a month in USD, converted to colones (CRC) at the BAC San José compra rate typed in by the user.
- A month's expenses are split in two groups: paid on the 30th ("Pago 30") and on the 15th ("Pago 15"). Since 25 Dec 2026 a new month suggests the 1st and the 15th of that month as the two dates.
- "Quedarían" = salary in colones minus the non-deleted expenses funded by salary. It uses the planned exchange rate until the real rate is entered, then the real rate.
- Extra income is separate: never in "Quedarían", never in a month's base. It is a running balance that rolls into later months. An expense marked `funded_by = 'extra'` consumes it (planned amount counts as used even before it is paid).
- Each expense: planned amount, optional real amount (only allowed once it is marked paid), paid check, note, "repetir cada mes" (creates a base expense).
- Base expenses are the template for new months. Changing one updates the current and later open months, but skips expenses that were edited by hand in that month or are already paid.
- Month notes. Closing a month locks it; reopening is allowed; both are recorded.
- Traceability is a hard requirement: every add, change, delete, restore, close and reopen is recorded by the database with who and when; history is append-only; the UI shows the old value crossed out next to the new one, a "Historial" screen with filters, and "Deshacer" (undo a change) / "Restaurar" (bring back a deleted row), which are themselves recorded.
- "Contra el mes anterior": what was added, removed or changed in amount versus the previous month.
- Number format: colones as `₡1.733.100` (dot thousands, no decimals), dollars as `$3.975`.

## Repository layout

- `supabase/migrations/*.sql` the database (already built and tested, see `docs/data-model.md`). Change the schema only by ADDING new migration files; never edit an existing one.
- `supabase/tests/` database tests on PGlite (`npm test` at the repo root). They must keep passing.
- `app/` the web app.
- `vendor/effect-ui-0.0.0.tgz`, `vendor/effect-ui-kit-0.0.0.tgz`: Effect UI and its headless kit, built from source at github.com/Effect-TS/ui commit 9a74c82 (MIT). They are not on npm. Install them in `app/` as `file:../vendor/...` dependencies (use a package-manager override so the kit resolves `@effect/ui` to the vendored file).
- `design-reference/*.dc.html` the approved screen designs (static HTML mockups: Main = "Mes", Add, Edit, History, Income = "Agregar extra", NewMonth). Match their layout, Spanish copy, colours (ground #F4F5F2, ink #16211C, muted #5C6862, accent #0E6B50, danger #A32A1B, blue #1D4E89) and fonts (Inter, Space Grotesk). `[MONTO]` in them is a placeholder for a calculated value. The files reference `./support.js`, which does not exist here: read them as markup, do not try to run them.
- `docs/evidence/` evidence (see below).

## Stack (decided by the product owner, do not substitute)

- Effect UI (`@effect/ui`, `@effect/ui-kit`) with `effect` v4, Vite, TypeScript. NOT React. Learn the API from the source checkout at `/home/claude/effect-ts/ui`: `README.md`, `LLMS.md`, `ai-docs/`, `examples/` (especially `examples/launch`, `examples/auth`, `examples/routing`, `examples/counters`), `packages/ui/src`, `packages/ui-kit/src`. That checkout is read-only reference: never modify it.
- Own CSS (plain CSS files or CSS modules; no Tailwind, no component library other than `@effect/ui-kit`).
- `shaders` npm package (WebGPU) for the "Quedarían" card background and a short effect on closing a month. Always over a plain coloured fallback; honour `prefers-reduced-motion`; never block rendering when WebGPU is missing.
- Supabase (`@supabase/supabase-js`): Postgres, email magic-link auth, realtime.
- `vite-plugin-pwa` for install + offline read of the last loaded month.
- Hosting target: Cloudflare Pages (static build of `app/`).

## Backends (important)

This build machine cannot reach Supabase. So the app has ONE `Backend` service interface (an Effect service) with two implementations:

1. `SupabaseBackend`: used when `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are set. Uses supabase-js against the tables, views and RPC functions in `supabase/migrations`. Magic-link login. It cannot be exercised here: keep it thin, typed, and mirror the local backend call for call; mark it clearly as "not yet run against the live project".
2. `LocalBackend`: used otherwise (and when the URL has `?local=1`). Runs the REAL migration SQL files in the browser with `@electric-sql/pglite` (persisted in IndexedDB), with the same auth stubs the database tests use, two local users (David, Pau) and a visible user switcher. Seeds the base expenses from `supabase/seed.sql`. This is what tests, screenshots and the demo use, so behaviour shown in evidence comes from the real SQL rules.

No totals are calculated in the frontend: read them from the views/functions.

## Network limits on this machine

Only the npm registry and GitHub are reachable. No Supabase, no pkg.pr.new, no Google Fonts, no CDN, no Playwright browser download.
- Fonts: install via npm (`@fontsource/inter`, `@fontsource/space-grotesk`) and bundle them.
- Browser for tests and screenshots: Playwright from npm with the system Chrome at `/usr/bin/google-chrome` (`executablePath` or `channel: 'chrome'`, `--no-sandbox`). Do not run `playwright install`.

## Evidence (required for every feature)

"Done" means proven. For each feature you build:
- An automated test that exercises it: database rule → `supabase/tests`; UI flow → Playwright test in `app/e2e/` against the built app with `LocalBackend`.
- A screenshot of the real running app (phone viewport 390×844, full page where useful) saved under `docs/evidence/<phase>/<nn>-<slug>.png`, taken by the e2e test itself, not staged by hand.
- A row in `docs/evidence/README.md`: feature, test file + test name, screenshot path, and the command to reproduce. Never list evidence you did not produce. If something could not be proven here (for example the live Supabase path, WebGPU rendering, real phone install), list it under "Not proven here" with the reason.
Look at your screenshots (read the PNG files) before claiming they show the feature.

## Working rules

- Work only in `/home/claude/the-budgeting-app` on the branch that is already checked out. Do not push. Do not switch branches. Do not touch `main`.
- Commit in small logical commits. End every commit message with:

      Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
      Claude-Session: https://claude.ai/code/session_01NVo5akYGL3KEnwfNb8nTVL

- No secrets in the repo. Env values go in `app/.env.local` (gitignored); commit only `app/.env.example` with empty values.
- Do not weaken a rule or delete a test to get green. Fix the code.
- Accessibility: real `<button>`, `<a>`, `<input>` with `<label>`; touch targets at least 44px; visible focus.
- If an Effect UI API does not behave as its docs say, find the answer in its source or examples; do not fall back to another framework or to hand-rolled DOM manipulation outside Effect UI's model.
- Leave the tree clean: all tests passing, `npm run build` in `app/` succeeding, nothing uncommitted.
- Final report: what was built, exact commands run with their final pass/fail counts, the evidence rows added, deviations, anything not proven, `git log --oneline` of your commits. Plain facts; say clearly what does not work.
