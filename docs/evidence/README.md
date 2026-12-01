# Evidence

Every row was produced by the named automated test in this repository. Screenshots are taken by the
e2e tests themselves (phone viewport 390×844 unless noted) against the production build served with
`vite preview`, using LocalBackend (the real migration SQL on PGlite in the browser).

Reproduce: `npm run setup` once, then the command in the row (from the repo root).

## Phase 1: database follow-ups (Part A)

| Feature | Test file › test name | Screenshot | Command |
| --- | --- | --- | --- |
| "Quedarían" uses the real rate once set; `remaining_rate_source` / `remaining_rate` / `salary_crc` columns | `supabase/tests/calculations.test.mjs` › month_summary for the seeded December example | – | `npm test` |
| `month_summary` carries the month header (rate dates, note, closed by) | `supabase/tests/app-reads.test.mjs` › month_summary carries the month header: rate dates, note and who closed it | – | `npm test` |
| Base propagation skips paid expenses | `supabase/tests/base-expenses.test.mjs` › changing a base expense updates the current and later open months only | – | `npm test` |
| Base propagation skips hand-edited expenses (`base_synced`, client cannot spoof it) | `supabase/tests/base-expenses.test.mjs` › propagation skips expenses edited by hand in that month (base_synced) and paid ones | – | `npm test` |
| Real amount only on paid expenses | `supabase/tests/actual-when-paid.test.mjs` › the real amount is rejected on an expense that is not paid | – | `npm test` |
| Unmarking paid clears the real amount, recorded in history | `supabase/tests/actual-when-paid.test.mjs` › unmarking paid clears the real amount, and history keeps it | – | `npm test` |
| Email allowlist gates profile creation (case-insensitive) | `supabase/tests/allowlist.test.mjs` › allowlist: a profile is created only for allowlisted emails, case-insensitively | – | `npm test` |
| Allowlist name wins; one entry per address | `supabase/tests/allowlist.test.mjs` › allowlist: the name from the allowlist wins over auth metadata | – | `npm test` |
| Allowlist unreachable through API roles | `supabase/tests/allowlist.test.mjs` › allowlist: no API role can read or write it | – | `npm test` |
| Allowlist ships empty | `supabase/tests/allowlist.test.mjs` › allowlist: seed.sql leaves the table empty (real emails are added by the owner) | – | `npm test` |
| Undo of an update (recorded, `undo_of`, redo) | `supabase/tests/undo.test.mjs` › undo of an update writes the before values back, and is itself recorded | – | `npm test` |
| Undo touches only that change's fields; refuses on conflict | `supabase/tests/undo.test.mjs` › undo applies only the fields of that change and refuses when they changed again since | – | `npm test` |
| Undo of paid / unpaid | `supabase/tests/undo.test.mjs` › undo of paid with a real amount, and of unmarking paid | – | `npm test` |
| Restore / delete again / undo create | `supabase/tests/undo.test.mjs` › undo of delete restores, of restore deletes again, of create soft-deletes | – | `npm test` |
| Undo on base expenses | `supabase/tests/undo.test.mjs` › undo on base expenses: an update propagates back; a created one is deactivated | – | `npm test` |
| Undo respects closed months, RLS, privileges; unsupported cases | `supabase/tests/undo.test.mjs` › undo respects closed months, unsupported cases, RLS and privileges | – | `npm test` |
| History view: newest first, display name, changed fields only, author, undo links | `supabase/tests/history.test.mjs` › month_history: newest first, display name, changed fields only, author name, undo links | – | `npm test` |
| History view follows RLS | `supabase/tests/history.test.mjs` › change_history follows RLS; anon has no access | – | `npm test` |
| `salary_crc()` = the month_summary rule (Nuevo mes preview) | `supabase/tests/app-reads.test.mjs` › salary_crc is the same rounding rule month_summary uses | – | `npm test` |
| `month_expenses` with previous planned amount | `supabase/tests/app-reads.test.mjs` › month_expenses: slot, pay date and the previous planned amount | – | `npm test` |
| `add_expense` with "Repetir cada mes" (atomic) | `supabase/tests/app-reads.test.mjs` › add_expense with repeat creates and links a base expense atomically | – | `npm test` |
| Realtime publication for `changes` | `supabase/tests/realtime.test.mjs` › realtime: changes is added to supabase_realtime when that publication exists (idempotent) | – | `npm test` |

## Phase 1: Backend service (Part B.3)

| Feature | Test file › test name | Screenshot | Command |
| --- | --- | --- | --- |
| Local auth: users, sign in/out, auth changes, key store | `app/src/backend/LocalBackend.test.ts` › LocalBackend auth (3 tests) | – | `npm run test:app` |
| Months: create from base, Mes view = SQL views, exclusions, duplicate, preview, update/real rate/note/pay date, close/reopen | `app/src/backend/LocalBackend.test.ts` › LocalBackend months (4 tests) | – | `npm run test:app` |
| Expenses: add (+repeat), edit, paid, real amount, delete/restore, move split | `app/src/backend/LocalBackend.test.ts` › LocalBackend expenses | – | `npm run test:app` |
| Extra income CRUD and balance | `app/src/backend/LocalBackend.test.ts` › LocalBackend extra income | – | `npm run test:app` |
| Base expenses: add, propagate, deactivate, base history | `app/src/backend/LocalBackend.test.ts` › LocalBackend base expenses | – | `npm run test:app` |
| History, undo/restore, comparison | `app/src/backend/LocalBackend.test.ts` › LocalBackend history, undo and comparison (2 tests) | – | `npm run test:app` |
| Live updates: change notices + Reactivity invalidation; Layer | `app/src/backend/LocalBackend.test.ts` › LocalBackend live updates (2 tests) | – | `npm run test:app` |

## Phase 1: app foundation (Part B, e2e in `app/e2e/phase-1.spec.ts`, command `npm run test:e2e`)

| Feature | Test name | Screenshot |
| --- | --- | --- |
| App boots; local sign-in with David/Pau | app boots and shows the local sign-in with David and Pau | `phase-1/01-sign-in-local.png` |
| Sign in as David; empty state → Nuevo mes | local sign-in as David shows the empty state leading to Nuevo mes | `phase-1/02-empty-state.png` |
| Nuevo mes (preview from `salary_crc`, default pay dates, base checklist); Mes shows ₡1.733.100 and totals equal to the SQL views | Nuevo mes creates Diciembre 2026 (3975 × 436) and the Mes screen shows the SQL totals | `phase-1/03-new-month-form.png`, `phase-1/04-month-diciembre-2026.png` |
| Excluding a base expense | Nuevo mes: excluding a base expense leaves it out of the month | – |
| Form validation | Nuevo mes validates salary and rate before creating | `phase-1/05-new-month-validation.png` |
| Switch to Pau; authorship in history; sign out | switching to Pau keeps the data and records who did what | `phase-1/06-switched-to-pau.png` |
| Placeholder screens for unbuilt buttons; not found | buttons for screens not built yet lead to labelled placeholders | `phase-1/07-placeholder-historial.png` |
| PWA manifest, icons, service worker; offline shell | PWA: manifest, icons and service worker are served; the shell opens offline | `phase-1/08-offline-shell.png` |
| Instalar card fallback instructions | Instalar card: shows the browser prompt path or short instructions | – |
| Desktop width | desktop width keeps one readable column | `phase-1/09-desktop-month.png` (1280×900) |

## Phase 2: the month, day to day

Database and Backend additions:

| Feature | Test file › test name | Screenshot | Command |
| --- | --- | --- | --- |
| `update_month_details`: header + both pay dates in one transaction, only real changes recorded | `supabase/tests/month-details.test.mjs` › update_month_details saves the header and both pay dates in one go, recording only real changes | – | `npm test` |
| `update_month_details` is atomic; refused on a closed month, unknown month, anon | `supabase/tests/month-details.test.mjs` › update_month_details is atomic and respects closed months, RLS and privileges | – | `npm test` |
| `saveExpense`: fields + paid + real amount in one write, only changed fields, all or nothing | `app/src/backend/LocalBackend.test.ts` › saveExpense writes fields, paid and real amount in one change, only what changed | – | `npm run test:app` |
| `updateMonthDetails` through the Backend; refused when closed | `app/src/backend/LocalBackend.test.ts` › updateMonthDetails saves header and pay dates together; refused on a closed month | – | `npm run test:app` |

Screens (e2e in `app/e2e/phase-2.spec.ts`, command `npm run test:e2e`; each test starts from a fresh local
database and checks the screen against the SQL views / change history read through the LocalBackend
inspector):

| # | Feature | Test name | Screenshot |
| --- | --- | --- | --- |
| 1 | Agregar gasto: split preselected from "Agregar gasto" of that split, real split dates, Spanish validation next to fields, ₡ typed with dot thousands, saves and returns to Mes with the row; Quedarían = `month_summary`; history `created` by David | Agregar gasto: preselected split, Spanish validation, typed thousands, saves and shows the row | `phase-2/01-add-expense-validation.png`, `phase-2/02-add-expense-filled.png`, `phase-2/03-month-after-add.png` |
| 1 | "Repetir cada mes" creates and links the base expense (created by Pau) | Agregar gasto with "Repetir cada mes" also creates the base expense, recorded under Pau | – |
| 1, 3 | Paid with Extra: Quedarían unchanged, Extra "Usado" up by the amount (`extra_balance`), "Extra" tag on the row | an expense paid with Extra leaves Quedarían unchanged and raises Extra Usado | `phase-2/04-extra-funded-row.png` |
| 3 | Paid circle = `<button aria-pressed>` (≥44px), toggles in place; "Falta por pagar" and "n de m pagados" equal `pay_period_summary`; both changes in history; the row link is separate | Mes: the paid circle toggles paid in place and the split totals follow the SQL view | `phase-2/05-month-paid-toggle.png` |
| 2, 3 | Editar gasto prefilled; Pagado + Monto real (disabled until paid); one save = one history entry; Mes row shows real prominent + "plan"; note indicator; "Cambios de este gasto" with old value crossed out, who, when; "Ver todo" → history route; unmarking paid clears the real amount (form and DB); crossed-out previous planned amount on the row | Editar gasto: prefilled, paid with a real amount, history list, and the Mes row shows plan and real | `phase-2/06-month-row-plan-and-real.png`, `phase-2/07-edit-expense-with-history.png` |
| 2 | Move to the other split, switch to Extra (Quedarían and Usado follow the views) | Editar gasto: moving to the other split and switching to Extra | – |
| 2 | Eliminar gasto: in-page confirmation (no browser dialog), cancel keeps it, confirm soft-deletes (`deleted_at`, history `deleted`), totals follow; a deleted expense's URL says so | Eliminar gasto asks in the page first, then soft-deletes (kept in history) | `phase-2/08-delete-confirmation.png` |
| 4 | Agregar extra (date defaults to today in Costa Rica), Extra card (carried in, received, used, available = `extra_balance`), list with empty state, edit and soft-delete of an entry; never in Quedarían | Agregar extra: defaults to today, updates the Extra card from extra_balance; edit and delete an entry | `phase-2/09-add-extra.png`, `phase-2/10-extra-card.png` |
| 5 | Notas del mes: explicit "Guardar nota", visible "Nota guardada", saved in `months.note`, recorded in history, survives reload | Notas del mes: explicit Guardar nota with a visible confirmation, saved and recorded | `phase-2/11-month-note-saved.png` |
| 6 | Tipo de cambio real: entry with date and salary preview (`salary_crc`), hero shows plan and real rate with salary at each, Quedarían follows the real rate (`remaining_rate_source = actual`), change, clear | Tipo de cambio real: enter it, Quedarían follows it, then change and clear it | `phase-2/12-real-rate-form.png`, `phase-2/13-month-with-real-rate.png` |
| 6 | Editar mes: salary USD, planned rate, pay dates, subs (informational) saved together | Editar mes: salary, planned rate, pay dates and subs saved together | `phase-2/14-edit-month.png` |
| 7 | Closed month (closed through the Backend): notice; paid toggles, add links, Agregar extra, notes, real-rate and Editar mes actions disabled or hidden; every editing screen shows the notice with disabled fields and no save/delete | a closed month disables every control of these screens, with a notice | `phase-2/15-closed-month.png`, `phase-2/16-closed-edit-expense.png` |
| 8 | Refused writes (month closed behind the screen): reason in Spanish next to the action; paid toggle stays off; Editar gasto keeps the typed values and nothing is saved (DB unchanged); the note stays in the box, not marked saved | a write the database refuses shows the reason in Spanish and keeps the screen as it was | `phase-2/17-refused-paid-toggle.png`, `phase-2/18-refused-save.png` |

## Not proven here

- **SupabaseBackend against the live project** (magic link, 6-digit code, RLS through PostgREST,
  realtime): this machine cannot reach Supabase. The code is type-checked and mirrors LocalBackend call
  for call; the SQL it calls is covered by the database tests.
- **Migrations under the Supabase CLI** (`supabase db reset`): no Docker/Supabase here; tested on PGlite.
- **The `beforeinstallprompt` path** of the Instalar card: headless Chrome on localhost does not fire it;
  only the instructions fallback is tested. **Install on a real phone** (Android/iPhone) not tested.
- **Offline read of the last loaded month in Supabase mode**: only the offline app shell (with
  LocalBackend data in IndexedDB) is proven.
- **Phase 2 screens in Supabase mode**: `saveExpense` / `updateMonthDetails` / the `update_month_details` RPC
  through supabase-js are type-checked only; the SQL function is covered by the database tests.
- **Loading states** ("Cargando…" for the month, the extras list and "Cambios de este gasto") exist in the
  code but are not asserted: on LocalBackend the data arrives too fast to catch them reliably.
- **Empty split** ("Sin gastos en este pago.") is in the code but not exercised by a test.
- **A real two-device conflict**: the refused-write tests simulate "closed elsewhere" with a direct SQL write
  in the same browser; realtime delivery between devices is not tested here.
