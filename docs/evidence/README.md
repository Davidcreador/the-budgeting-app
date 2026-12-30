# Evidence

Every row was produced by the named automated test in this repository, and every screenshot was
taken by that test (phone viewport 390×844 unless noted) against the production build served with
`vite preview`. Unless a row says otherwise the app runs on LocalBackend: the real migration SQL on
PGlite in the browser.

## Cordillera

The redesign keeps Mes, Súper, Asistente and Más in the bottom bar. Every screenshot was taken again on this look on 22 Dec 2026 (they were from before the redesign); the words of the older phase reports may still describe the earlier interface.

| Behavior | Playwright test in `app/e2e` | Evidence |
| --- | --- | --- |
| Installed shell opens offline. The test decodes the bird and landscape with the network off. | `phase-1.spec.ts` · PWA: manifest, icons and service worker are served | [Offline first month](phase-1/08-offline-shell.png) |
| Marking an expense updates progress, keeps the other date folded and selects the open date for quick entry. | `phase-6.spec.ts` · payment groups collapse independently and the quick action uses the open date | [Checklist](phase-6/04-payment-checklist.png) |
| A finished date shows the amount actually paid. Expanding it allows a payment to be unchecked. | `phase-6.spec.ts` · a completed period folds with the real amount paid and can be reopened to undo a check | [Completed payments](phase-6/05-completed-payment.png) |

To reproduce these screens, run the following from `app/` with Chrome installed or set `CHROME_PATH` to the Chromium executable.

```sh
npm run build
npm run build:e2e-supabase
sh e2e/run.sh --project local --grep 'PWA: manifest|payment groups collapse|completed period folds'
```

The voice flow uses simulated browser speech in testing. Live microphone input depends on browser support and user permission. The remote authentication and assistant services were simulated in this design review.

## Summary (final run on branch `month-dates`, 25 Dec 2026)

| Command (from the repo root) | Result |
| --- | --- |
| `npm test` (database tests, PGlite) | 84 passed, 0 failed |
| `npm run test:app` (Vitest: backends, the assistant, sign-in state machine, shader mood, note colours and wording, grocery units) | 108 passed, 0 failed (13 files) |
| `npm run test:e2e` (Playwright, 3 projects: `local`, `webgpu`, `supabase`) | 94 passed, 0 failed |
| `npm run build` (type-check + production build) | succeeds |

Two consecutive `npm run test:e2e` runs leave `git status` clean (see `app/README.md` › Deterministic e2e runs
and › Phase 5 additions › Screenshots).

Reproduce: `npm run setup` once, then the command in the row. `npm run test:e2e` runs Playwright
under `xvfb-run` when it is installed (needed only by the `webgpu` project, see below).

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
| Live updates: change notices + Reactivity invalidation; Layer | `app/src/backend/LocalBackend.test.ts` › LocalBackend live updates › each write publishes a change notice and invalidates the budget reactivity keys; is a valid Layer that needs only Reactivity | – | `npm run test:app` |

## Phase 1: app foundation (Part B, e2e in `app/e2e/phase-1.spec.ts`, command `npm run test:e2e`)

| Feature | Test name | Screenshot |
| --- | --- | --- |
| App boots; local sign-in with David/Pau | app boots and shows the local sign-in with David and Pau | `phase-1/01-sign-in-local.png` |
| Sign in as David; empty state → Nuevo mes | local sign-in as David shows the empty state leading to Nuevo mes | `phase-1/02-empty-state.png` |
| Nuevo mes (preview from `salary_crc`, default pay dates, base checklist); Mes shows ₡1.733.100 and totals equal to the SQL views | Nuevo mes creates Diciembre 2026 (3975 × 436) and the Mes screen shows the SQL totals | `phase-1/03-new-month-form.png`, `phase-1/04-month-diciembre-2026.png` |
| Excluding a base expense | Nuevo mes: excluding a base expense leaves it out of the month | – |
| Form validation | Nuevo mes validates salary and rate before creating | `phase-1/05-new-month-validation.png` |
| Switch to Pau; authorship in history; sign out | switching to Pau keeps the data and records who did what | `phase-1/06-switched-to-pau.png` |
| Not-found page (the phase-1 placeholders were replaced by real screens in phase 3) | an unknown address shows a labelled not-found page | – |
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
| 5 | Notas del mes (since phase 8 a board of notes, see "Phase 8: notes as paper notes"): written in the editor, saved only with "Guardar", one `notes` row, recorded in history by David, still there after a reload | Notas del mes: a note is written in the editor, saved explicitly with Guardar, recorded, and still there after a reload | `phase-2/11-month-note-saved.png` |
| 6 | Tipo de cambio real: entry with date and salary preview (`salary_crc`), hero shows plan and real rate with salary at each, Quedarían follows the real rate (`remaining_rate_source = actual`), change, clear | Tipo de cambio real: enter it, Quedarían follows it, then change and clear it | `phase-2/12-real-rate-form.png`, `phase-2/13-month-with-real-rate.png` |
| 6 | Editar mes: salary USD, planned rate, pay dates, subs (informational) saved together | Editar mes: salary, planned rate, pay dates and subs saved together | `phase-2/14-edit-month.png` |
| 7 | Closed month (closed through the Backend): notice; paid toggles, add links, Agregar extra, "Nueva nota" (the notes board says "Mes cerrado: las notas se pueden leer, pero no cambiar."), real-rate and Editar mes actions disabled or hidden; every editing screen shows the notice with disabled fields and no save/delete | a closed month disables every control of these screens, with a notice | `phase-2/15-closed-month.png`, `phase-2/16-closed-edit-expense.png` |
| 8 | Refused writes (month closed behind the screen): reason in Spanish next to the action; paid toggle stays off; Editar gasto keeps the typed values and nothing is saved (DB unchanged); a new note keeps its text on the note editor, nothing saved | a write the database refuses shows the reason in Spanish and keeps the screen as it was | `phase-2/17-refused-paid-toggle.png`, `phase-2/18-refused-save.png` |

## Phase 3: traceability made visible

Database and Backend additions:

| Feature | Test file › test name | Screenshot | Command |
| --- | --- | --- | --- |
| `changes.tx_id` groups one operation; `month_history` works with the new view columns | `supabase/tests/phase-3-4.test.mjs` › changes.tx_id groups one operation; month_history keeps working with the new columns | – | `npm test` |
| LocalBackend inspector never exists with the Supabase backend; cannot be re-added afterwards | `app/src/backend/inspector.test.ts` › local inspector (3 tests) | – | `npm run test:app` |
| New Backend methods (saveBaseExpense, impact, makeExpenseRepeat, previewMonthComparison, listMonths with Quedarían) | `app/src/backend/LocalBackend.test.ts` › LocalBackend phase 3/4 additions | – | `npm run test:app` |

Screens (e2e in `app/e2e/phase-3.spec.ts`, command `npm run test:e2e`; fresh local database per test, screen
checked against `change_history` / the views through the LocalBackend inspector):

| # | Feature | Test name | Screenshot |
| --- | --- | --- | --- |
| 1, 2 | Historial: day heading "Hoy, 30 de noviembre", kind · who · time, old crossed out → new, "Mes creado" folds the 12 copied base expenses (no undo button), filter chips with `aria-pressed`, empty Eliminados state; David's change undone by Pau: "Deshecho" in place, undo entry by Pau linked both ways (`undo_of` / `undone_by`), value back in the database and on Mes | Historial: a change by David, undone by Pau, shows both entries with their authors and the value is back | `phase-3/01-history-undo-by-pau.png`, `phase-3/02-history-undo-linked.png` |
| 2 | Undo refused after a newer change (Spanish reason, nothing written) and on a month closed behind the screen | Deshacer is refused after a later change, and on a month closed behind the screen, with the reason in Spanish | `phase-3/03-undo-refused-newer-change.png` |
| 2, 3 | Delete → "Eliminados (1)" on Mes → Historial filtered to Eliminados ("Carne · ₡40.000", "Pago del 30 de noviembre") → Restaurar → "Restaurado", row and Quedarían back, link gone; history `restored` with `undo_of` | delete → Eliminados (1) on Mes → Historial filtered to Eliminados → Restaurar → the row is back on Mes | `phase-3/04-month-deleted-link.png`, `phase-3/05-history-eliminados-restored.png` |
| 2 | Editar gasto: Deshacer in "Cambios de este gasto" (form reloads the restored value); Restaurar on a deleted expense's page | Editar gasto: Deshacer from "Cambios de este gasto", and Restaurar on a deleted expense's page | `phase-3/06-edit-expense-undo.png` |
| 4 | Cerrar mes: in-page confirmation, what closing does, unpaid warning per split (n de m pagados, Falta por pagar = `pay_period_summary`, unpaid names) not blocking; "Mes cerrado por David · 30 de noviembre de 2026"; every edit path disabled (Mes, Editar gasto, Historial without undo) and refused by the database (undo, update, make repeat); Pau reopens with its own confirmation; edits work; Historial shows "Mes cerrado · David" and "Mes reabierto · Pau" | close month (unpaid warning) → every edit path refused or disabled → Pau reopens → edits work → history shows both | `phase-3/07-close-confirm.png`, `phase-3/08-month-closed.png`, `phase-3/09-reopen-confirm.png`, `phase-3/10-history-closed-reopened.png` |
| – | Inspector present in local mode | LocalBackend inspector is there in local mode (the Supabase case is in src/backend/inspector.test.ts) | – |

## Phase 4: months, comparison, base expenses

Database:

| Feature | Test file › test name | Screenshot | Command |
| --- | --- | --- | --- |
| `update_base_expense` count per month; `base_expense_impact`; `base_change_id` only for propagated changes | `supabase/tests/phase-3-4.test.mjs` › update_base_expense reports per month how many expenses it updated; history links them to the base change | – | `npm test` |
| `make_expense_repeat`: once, atomic, not in a closed month, privileges | `supabase/tests/phase-3-4.test.mjs` › make_expense_repeat turns a one-off expense into a base expense, once, and not in a closed month | – | `npm test` |
| `month_comparison_preview` equals `month_comparison` of the month then created | `supabase/tests/phase-3-4.test.mjs` › month_comparison_preview matches month_comparison of the month created with the same choices | – | `npm test` |

Screens (e2e in `app/e2e/phase-4.spec.ts`, command `npm run test:e2e`):

| # | Feature | Test name | Screenshot |
| --- | --- | --- | --- |
| 5 | First month says there is no previous month; Nuevo mes previews the comparison for the chosen base expenses (= `month_comparison_preview`); Enero 2027 with Agua changed, Regalos added, Casa deleted, Feria 15 excluded: card on Mes and "Contra el mes anterior" show exactly the `month_comparison` rows (old, new, difference) and both months' salary / Total pagos / Quedarían from `month_summary` | two months: Nuevo mes previews the comparison; after changes in January the comparison shows exactly month_comparison | `phase-4/01-new-month-compare-preview.png`, `phase-4/02-compare-january.png` |
| 6 | Previous / next links, "Todos los meses" with Abierto / Cerrado and Quedarían (= `month_summary`), home opens the latest open month | month navigation: previous / next, the list of all months with state and Quedarían, and home opens the latest open month | `phase-4/03-months-list.png` |
| 7 | Gastos base list per split; edit shows the sentence and per-month impact (paid / hand-edited / closed / follows); saving updates Enero and Abril but not the paid (Dic), hand-edited (Feb) or closed (Mar) ones, reports "Se actualizaron 2 gastos: Enero 2027 (1), Abril 2027 (1)."; database amounts and `base_change_id` agree; Historial shows "Por un cambio en Gastos base" | editing a base expense updates the current and later open months, skips paid, hand-edited and closed, and reports the count | `phase-4/04-base-expenses-list.png`, `phase-4/05-base-expense-saved.png`, `phase-4/06-history-base-driven.png` |
| 7 | Add a base expense (validation), deactivate (Desactivados, not copied into a new month), reactivate | Gastos base: add one, deactivate it (moves to Desactivados, not copied to new months) and reactivate it | `phase-4/07-base-expenses-deactivated.png` |
| 8 | "Repetir cada mes" on an existing expense: base created by David and linked (synced), "Se repite cada mes" with link to the base expense, history "Ahora se repite cada mes", next month gets it | Editar gasto: "Repetir cada mes" turns a one-off expense into a base expense and links to it | `phase-4/08-edit-expense-repeat.png` |
| – | Extra left in December (₡100.000 received − ₡30.000 used) shows as "Del mes anterior ₡70.000" in January (= `extra_balance.carried_in`) | extra income left in December is carried into January's Extra card (extra_balance.carried_in) | `phase-4/09-extra-carried-into-january.png` |

## Phase 5: finishing layer and the real services

Unit tests (`npm run test:app`):

| Feature | Test file › test name | Screenshot | Command |
| --- | --- | --- | --- |
| "Quedarían" mood from `remaining` / `salary_crc`: tones, warmer and livelier as the share shrinks, distinct negative state | `app/src/components/heroMood.test.ts` › heroMood › maps the share of the salary that is left to a tone; is calm and green with plenty left, warmer and livelier as it shrinks | – | `npm run test:app` |
| Every shader colour keeps white and the muted text at ≥ 4.5:1 | `app/src/components/heroMood.test.ts` › heroMood › keeps white and the muted text at 4.5:1 or more over every colour it can produce | – | `npm run test:app` |
| Local realtime path: a write by the other person (NOTIFY on `changes`) is a `remote` notice with change id and author, refreshes once; own and quiet writes are not repeated; `getChange` | `app/src/backend/LocalBackend.test.ts` › LocalBackend live updates › a change written by the other person reaches this session through the local realtime path (NOTIFY) | – | `npm run test:app` |
| Supabase session restore; no session; account without profile refused | `app/src/backend/SupabaseBackend.test.ts` › SupabaseBackend auth (fake supabase-js client) › restores a stored session on start…; no stored session: signed out; an account without a household profile is refused (not_allowed) | – | `npm run test:app` |
| Magic link: refused address looks like a sent email (nothing revealed); rate limit; offline | `app/src/backend/SupabaseBackend.test.ts` › … › magic link: a refused address looks exactly like a sent email; rate limits and offline are told apart | – | `npm run test:app` |
| 6-digit code: expired / wrong → `expired`; right code signs in and refreshes; GoTrue error mapping; sign-out local scope | `app/src/backend/SupabaseBackend.test.ts` › … › 6-digit code…; toAuthError maps GoTrue errors; sign-out removes the session on this device only (works offline too) | – | `npm run test:app` |
| Realtime channel: one `postgres_changes` INSERT on `public.changes` while signed in, removed on sign-out, reopened on sign-in, kept on token refresh; remote notice with change id, own inserts ignored; refresh on every (re)SUBSCRIBED; cleanup when the Layer closes | `app/src/backend/SupabaseBackend.test.ts` › SupabaseBackend realtime (fake supabase-js client) (5 tests) | – | `npm run test:app` |
| Offline cache: last loaded month served read-only, `connection` offline with time, writes refused with "offline" and never sent, a month never loaded is not invented, remembered user, back online; app reopened offline serves at once; sign-out forgets | `app/src/backend/SupabaseBackend.test.ts` › SupabaseBackend offline reading (fake supabase-js client, network failure simulated) (3 tests) | – | `npm run test:app` |
| Sign-in state machine (Effect UI Story): email → Enviar enlace → code → Entrar; client checks; errors keep the step; Usar otro correo; failed-link notice from the address | `app/src/pages/entrar/SignInPage.test.ts` › Sign-in state machine (Supabase mode) (5 tests) | – | `npm run test:app` |

Shader with a real WebGPU adapter (`app/e2e/phase-5-webgpu.spec.ts`, project `webgpu`: Chrome with
`--enable-unsafe-webgpu` and Vulkan on **SwiftShader, a software GPU**, headed on a virtual display;
`__presupuestoStillShaders` draws at speed 0 and stops after a few frames so the pictures are stable):

| Feature | Test name | Screenshot |
| --- | --- | --- |
| The "Quedarían" card draws the WebGPU shader (canvas not blank: a gradient, not a flat fill) in three states from `month_summary`: plenty (green), little (warm), negative (red-plum); white amount and muted rate line measured at ≥ 4.5:1 over every sampled background pixel (lowest measured: 7.9 white / 5.7 muted, in the "plenty" state); no request outside the origin (telemetry off); no page errors | Quedarían card: the WebGPU shader follows the month (plenty, little, negative) and the text stays at 4.5:1 | `phase-5/01-hero-shader-plenty.png`, `phase-5/02-hero-shader-little.png`, `phase-5/03-hero-shader-negative.png` |
| Pauses when the card is scrolled off-screen and when the tab is hidden (`visibilitychange`), resumes after | Quedarían shader pauses when the card is off-screen or the tab is hidden | – |
| Closing effect: the close is written first (database checked while the effect canvas is on screen), the effect canvas goes after ~1.5 s and `efecto=cierre` leaves the address | closing effect: plays once over the card after the close is saved, then goes away | – (the effect animates; not committed as a picture) |

Shader fallback, live updates and coverage gaps (`app/e2e/phase-5.spec.ts`, project `local`: Chrome
with `navigator.gpu` but no adapter):

| Feature | Test name | Screenshot |
| --- | --- | --- |
| Live updates: Pau's change made outside the screen (inspector `callAs`, announced only by the local NOTIFY path) refreshes David's Mes and Historial without a reload (a `window` marker survives); Quedarían = `month_summary`; "Actualizado · Pau cambió Agua (₡48.800 → ₡60.000) · hoy 4:05 p. m." with a link to the entry; Pau's new expense appears in the open Historial; dismiss; David's own change raises no notice | live updates: a change Pau makes elsewhere refreshes David's open Mes and Historial without a reload, with an 'Actualizado' notice | `phase-5/04-live-update-mes.png`, `phase-5/05-live-update-historial.png` |
| No WebGPU adapter: the plain green card (`rgb(14, 107, 80)`) is on screen while the shader chunk is held back 3 s (lazy, does not delay first paint); then `data-shader="unavailable"`, no canvas, no scrim, no layout shift, no errors | Quedarían card without WebGPU: the plain green card is painted first and stays; nothing animated, no errors | `phase-5/06-hero-fallback.png` |
| `prefers-reduced-motion`: the shader code is never requested; closing a month plays nothing and completes | reduced motion: the shader code is never loaded, and closing a month plays nothing (the close just completes) | – |
| Close without WebGPU: completes at once, address cleaned | closing without WebGPU: the close completes at once and the address is cleaned (nothing replays on reload) | – |
| Loading states with a slow backend (`?delay=`): Mes "Cargando…" (no card yet), Historial "Cargando historial…", Contra el mes anterior, Editar gasto, Todos los meses | loading states: with a slow backend (?delay=1500) every screen says 'Cargando…' first | `phase-5/07-loading-mes.png` |
| Empty split: "Sin gastos en este pago.", ₡0, "0 de 0 pagados", Agregar gasto still there | empty split: a pay date with no expenses says 'Sin gastos en este pago.' | `phase-5/08-empty-split.png` |
| Redo: "Deshacer" on an undo entry re-applies the change; `undo_of` chain 50.000 → 48.800 → 50.000 in `change_history`; Mes shows ₡50.000 | redo: 'Deshacer' on an undo entry brings the change back, and is recorded | `phase-5/09-history-redo.png` |

Accessibility and layout (`app/e2e/phase-5-a11y.spec.ts`, project `local`):

| Feature | Test name | Screenshot |
| --- | --- | --- |
| axe-core (WCAG 2.0/2.1 A and AA tags) finds no violations on 23 screens (Entrar, Sin meses, Mes (with a notes board: five notes, three "lista" folded, one long), Nuevo mes, Agregar gasto, Editar gasto, Agregar extra, Editar extra, Tipo de cambio real, Editar mes, Historial, Cerrar mes, Contra el mes anterior, Todos los meses, Gastos base, Editar / Nuevo gasto base, Súper (with a trip note; added in the notes phase), Nueva nota and Nota for a month and for a trip, No encontrada); at 360, 390, 430 and 1280 px: no horizontal overflow, no clipped text, no tap target under 44 px (inline links in text excepted) | every screen: axe-core finds no WCAG 2.1 A/AA violations; no overflow or small tap targets at 360, 390, 430 and 1280 px | – |
| Keyboard focus: the same 3 px blue outline on links, buttons and fields (date inputs included) | keyboard focus is visible everywhere: the same 3 px outline on links, buttons, toggles and fields | – |

Supabase mode against a **fake** Supabase API (`app/e2e/phase-5-supabase.spec.ts`, project
`supabase`: the production build configured with `VITE_SUPABASE_URL=https://fake-project.supabase.test`;
`app/e2e/fake-supabase.ts` answers GoTrue and PostgREST requests with `page.route`, rows taken from
the real SQL views on PGlite in Node; Realtime is not available there):

| Feature | Test name | Screenshot |
| --- | --- | --- |
| Sign-in: email step ("Enviar enlace"); invalid address said next to the field, nothing sent; rate limit (429) message; a refused address (`otp_disabled`) gets exactly the same "Si … tiene acceso" text as an allowed one; code step; 5 digits refused locally; wrong / expired code message; right code → the month with the SQL's numbers; reload restores the session; Salir → signed out (logout request sent), stays so after reload; axe clean on both steps | sign-in (fake Supabase API): email, neutral 'sent' screen, 6-digit code, errors, session restore on reload, sign-out | `phase-5/10-sign-in-email.png`, `phase-5/11-sign-in-rate-limited.png`, `phase-5/12-sign-in-code.png`, `phase-5/13-sign-in-expired-code.png`, `phase-5/14-supabase-month-after-reload.png` |
| Expired magic link (`#error=…&error_code=otp_expired`): Spanish notice, address cleaned to `#/` | an expired magic link opens the sign-in screen with a clear notice and a clean address | `phase-5/15-sign-in-expired-link.png` |
| Offline: after one online load, browser offline + every request to the project refused, reload (service worker shell) → "Sin conexión · datos de 3:41 p. m." banner, the month from IndexedDB, signed in as David; paid circles, add links, real-rate and close disabled or hidden; the month's note (from the real `month_notes` / `note_board_info`) readable from the saved copy, no "Nueva nota", no buttons, "Sin conexión: las notas se pueden leer, pero no cambiar."; Agregar gasto reached by address refuses the save with the Spanish "Sin conexión…" reason and **no write request is made**; back online the banner goes; axe clean | offline (network failure simulated): the last loaded month opens read-only with 'Sin conexión · datos de …' and writes are refused, never queued | `phase-5/16-offline-month.png`, `phase-5/17-offline-write-refused.png` |

Deployment and owner setup (documents and config, not executed here): `docs/SETUP.md`,
`app/public/_headers`, `app/.nvmrc`. The build copies `_headers` into `dist/`
(checked by `npm run build`); nothing was deployed.

## Phase 6: moving around (navigation, block totals)

From the first feedback of real use ("going back and forth feels hidden"; totals wanted on each pay block).
Tests: `app/e2e/phase-6.spec.ts` (production build, LocalBackend). Reproduce: `npm run test:e2e`.

| Feature | Test | Screenshot |
| --- | --- | --- |
| Bottom bar on every screen: Mes, Historial, Gastos base, Meses; the current place marked (`aria-current`); Mes and Historial open the month last looked at; "Volver" / "Cancelar" is a button above the title | bottom bar: the four places on every screen, the current one marked, Mes and Historial keep the month | `phase-6/01-month-with-tab-bar.png`, `phase-6/02-edit-with-back-button.png` |
| Total / Pagado / Falta under each pay block, equal to `pay_period_summary` (`total_planned`, `total_paid`, `left_to_pay`) before and after marking an expense paid | totals under each pay block come from pay_period_summary and follow a paid toggle | `phase-6/03-block-totals.png` |
| The phone's back gesture (browser history): "Cancelar" and a successful save go back one entry instead of adding one, the month reappears at the same scroll position, history never keeps a saved form; back / forward walk the tabs in the order opened; a screen opened by its address still leads to the month | back gesture: Cancelar and Guardar return to the month at the same place, and history holds no saved form | (behaviour, no picture) |

Not proven here: the edge-swipe gesture itself on an iPhone or Android phone (the test drives browser
history back / forward, which is what the gesture triggers).

## Phase 7: sign-in with a password, session kept

From real use on 1 Dec 2026: the email link was "annoying every time". What the live project showed: the
sign-in email carried only a link (the default template has no 6-digit code), and a link opened in a
different browser than the one that asked for it is verified by Supabase but never completes in the app
(PKCE: `/verify` logged, no `/token` exchange). So email + password is now the everyday way in; the email
link stays for the first time and for a forgotten password.

| Feature | Test | Screenshot |
| --- | --- | --- |
| Email + password on the first screen (`autocomplete` username / current-password, so the phone can fill both); nothing sent until both are filled; a wrong password and an address without access read the same; signed in with no email request; the session survives a reload and a new visit | `e2e/phase-5-supabase.spec.ts` › password sign-in (fake Supabase API): wrong password, right one, session kept on reload, no email needed | `phase-5/18-sign-in-password.png` |
| Signed in by email with no password yet: "Cree una contraseña" offer → Cuenta (`#/cuenta`): too short is refused before sending, saving sets it (`PUT /auth/v1/user`), the offer goes away, and the new password signs in | `e2e/phase-5-supabase.spec.ts` › signed in by email without a password: the app offers to create one, and it then works for sign-in | `phase-5/19-account-create-password.png` |
| Backend: `signInWithPassword` (wrong password / unknown address = `auth`, offline = `network`), `setPassword` (weak = `invalid`, refused offline without sending), `hasPassword` | `src/backend/SupabaseBackend.test.ts` › password…, hasPassword and setPassword… | |
| Sign-in state machine with the password step first | `src/pages/entrar/SignInPage.test.ts` | |

Not proven here: password sign-in against the live project, the phone's password manager / Face ID
filling the fields, and how long a phone keeps the session in practice (the code asks the browser to keep
its storage with `navigator.storage.persist()`; Supabase sessions have no time limit by default).

## Phase 8: "Súper", the supermarket list

First built for one purchase at a time that opened by itself; since phase 11 a purchase is a list. These rows describe
the tests as they are now. Folder `phase-7/`. Decisions that stay (owner, 1 Dec 2026): tick in the store; noting on an
expense is optional; ticks work without signal; grocery changes stay out of the month's history.

| Feature | Test | Screenshot |
| --- | --- | --- |
| The usual list: first product through the form, count and total equal `grocery_lists_summary`, change a product, remove one with an in-page confirmation (kept, `active = false`); writing it makes no shopping list | `e2e/phase-7.spec.ts` › the usual list: … | `phase-7/01-usual-list-empty.png`, `phase-7/02-add-to-usual-list.png`, `phase-7/03-usual-list.png` |
| A list from the usual one: ticking moves a line to "En el carrito" with who; figures equal `grocery_lists`; a product for this list only and one kept in the usual list; a line taken off; finished on "Comida" of its split: paid with the real amount, plan unchanged, one row in the history, none for the grocery tables; no other list opens | `e2e/phase-7.spec.ts` › a list from the usual one: … | `phase-7/04-add-on-the-list.png`, `phase-7/05-in-the-store.png`, `phase-7/06-finish.png` |
| Notes: a product's note goes from the usual list to the list and changes there only; each list has its own board, kept when finished, empty on the next | `e2e/phase-7.spec.ts` › notes: … | `phase-7/07-notes.png` |
| The previous app's functions, unchanged tests: one trip for both people, forged `checked_by` ignored, frozen when finished, closed month refused, strangers get nothing | `supabase/tests/groceries.test.mjs` (9) | |

## Phase 10: "Asistente", the finance agent

From the owner: an agent in the app with all of the app's context that helps with the money and can make the
changes itself, on his Anthropic API credits. In these tests the Claude API is a scripted server; the tools, the
database and the screens are real.

| What is shown | Test | Evidence |
| --- | --- | --- |
| The tab "Asistente" with three suggested questions; without the function it says it is not connected and keeps the question | `e2e/phase-10.spec.ts` › without the assistant function … | `phase-10/01-empty.png` |
| A question: the model asks for the overview, receives the real one (the month's id and label), and its answer is shown with "Consultó: …"; a change is proposed in Spanish and nothing is written until "Aprobar"; then the expense is in the database, on the month screen and in the history; "Rechazar" writes nothing and the model is told | `e2e/phase-10.spec.ts` › a question is answered … | `phase-10/02-answer.png`, `phase-10/03-proposal.png`, `phase-10/04-done.png` |
| Ajustes: a fact the model saved is listed and is in the next request; the limit refuses 900 and saves 20; with "Aplicar cambios sin preguntar" a change is made at once; "Olvidar"; "Nueva" starts an empty conversation | `e2e/phase-10.spec.ts` › Ajustes: … | `phase-10/05-settings.png` |
| Voice (the browser's speech replaced by stand-ins): the microphone starts listening; what is heard is sent, the answer is on screen and read aloud without marks ("120000 colones"); it listens again when the reading ends; a change is proposed aloud and a spoken "Sí, dale" approves it; "Interrumpir"; two silent turns end it with a note; "Terminar" | `e2e/phase-10.spec.ts` › voice: …; `src/assistant/voice.test.ts` | `phase-10/06-voice-listening.png`, `phase-10/07-voice-answering.png` |
| Four tabs and "Más" for the rest; back and forward walk through "Más" | `e2e/phase-6.spec.ts` | `phase-6/01-month-with-tab-bar.png` |
| The loop: tool results go back in order; a run interrupted mid-way resumes; a new message rejects what was waiting; invalid input, unknown tools and closed months come back as errors the model can read; refusals and cut-off answers end cleanly; a step limit | `src/assistant/engine.test.ts` | |
| The database: a conversation is its owner's only; memory and settings are the household's; usage cannot be changed or deleted; strangers and signed-out clients get nothing; the month's spend in `assistant_status` | `supabase/tests/assistant.test.mjs` | |
| Cost metering from a streamed and a plain response, the price table, the allowed model | `src/assistant/meter.test.ts` | |
| Both screens: no axe violations, no overflow or small targets at 360 to 1280 px | `e2e/phase-5-a11y.spec.ts` | |

Not proven here: the Edge Function itself (`supabase/functions/assistant/index.ts`) has not run against Supabase
or the real Claude API, so the session check, the limit refusal and the recorded cost are untested end to end;
neither is the quality of the real model's answers. Voice was tested with stand-ins for the
browser's speech recognition and synthesis: no real microphone, voice or phone was used.

## Phase 9: "Súper", quantity x unit price

From the owner: to buy 4 of a product, the app should multiply by the price of one instead of the person doing it.

| What is shown | Test | Evidence |
| --- | --- | --- |
| The form asks "Precio por unidad (₡)" and shows "Total estimado ₡4.000 (4 × ₡1.000)" while typing; "3 l" is one thing (total = price); the list shows "4 × ₡1.000" and ₡4.000, total ₡7.500; the database has unit 1000 / line 4000; editing brings the unit price back and a new quantity redoes the line; a list takes the lines, its totals follow a quantity changed there | `e2e/phase-9.spec.ts` › quantity x unit price: …; `supabase/tests/groceries.test.mjs` › unit price: …; `src/domain/Groceries.test.ts` | `phase-9/01-form-total.png`, `phase-9/02-list.png`, `phase-9/03-shopping-list.png` |
| "Terminadas": empty state; a finished list (2 of 3, paid ₡6.900) is there with its name, date and amount; opened, it shows Pagado / Estimado / Quedó, what was bought (with who ticked it) and what was not, and nothing to press but copying; an address that is not a list, or one of the previous version, says so | `e2e/phase-9.spec.ts` › Terminadas: …; `supabase/tests/groceries.test.mjs` › history: … | `phase-9/04-finished-lists.png`, `phase-9/05-finished-list.png` |

## Phase 8: notes as paper notes

From the owner: notes were a text box whose content just got saved; he wants to see each note on its own, looking
like a note. Both text boxes ("Notas del mes", "Notas de esta compra") are now boards of paper notes, one shared
implementation (`components/NotesBoard.ts`, `pages/notas/NotePage.ts`). Reproduce: `npm test`, `npm run test:app`,
`npm run test:e2e`. Screenshots: phone 390×844 unless noted.

A design review then asked for the notes to sit calmly in the app (approved fixes, same branch): no board panel,
muted paper, a barely-there tilt, a light shadow; "Nueva nota" as a small header button and a short empty state;
"lista" notes last and folded past two; the note's history folded, each change said once, no Deshacer on its
creation; a "Notas" chip in Historial with colour-only changes out of "Todo"; a two-line notice; the board in the
page column; and a fix for a screenshot that changed between runs. The rows below describe the result. Before /
after of the board (the old `03` from commit `c9c6ff1` next to the new one, put side by side from the two
committed pictures, not taken by a test): `phase-8/before-after-board.png`.

Database (`supabase/tests/notes.test.mjs`, migration `20261208000100_notes.sql`):

| Feature | Test | Screenshot |
| --- | --- | --- |
| Add (trimmed, the author's default colour, top of its board), edit, colour, lista (time stamped by the database) / reabrir, soft delete / restore; created_by kept and updated_by stamped (forged values ignored); a no-op records nothing; every step in `changes` with who; history names the note by an excerpt and lists only real fields | notes: add, edit, colour, lista / reabrir, delete and restore, each recorded with who and when | – |
| Exactly one scope; not blank, at most 500 characters; fixed colours; a note cannot move; no physical delete (privilege and trigger) | notes: one scope, a sensible text, a known colour; they never move and are never physically deleted | – |
| Closed month locks its notes (insert, text, colour, lista, delete), reopening unlocks; a finished trip freezes its notes and keeps them; the next trip starts with none; trip notes recorded but not in a month's history | notes: a closed month locks its notes; a finished trip freezes its notes | – |
| `undo_change` on notes: an edit's fields only, lista, a newer edit blocks an older undo, delete → restore, undo of create; refused in a closed month; the excerpt | notes: undo and restore through undo_change; refused in a closed month and on a newer edit | – |
| Reads: board order, counts (open / lista / deleted), locked, default colour per person, who marked "lista"; non-members, signed-out clients and app roles calling the import get nothing / are refused | notes: the board reads (order, counts, locked, default colour) and history follow RLS | – |

Database, second notes migration (`supabase/tests/notes-quieter.test.mjs`, migration `20261208000200_notes_quieter.sql`):

| Feature | Test | Screenshot |
| --- | --- | --- |
| `month_notes`: open notes first (newest first), then "lista" ones (last done first), `board_position` 1…n; `folded` only for "lista" notes and only when there are more than two; a deleted note neither shows nor counts; reopening one unfolds the rest; every `note_list` column still there | board: open notes first (newest first), then the lista ones (last done first); more than two lista ones fold | – |
| A trip board orders and folds on its own, apart from the month; `note_board_list` / `month_notes` refused to anon, empty for a non-member | board: a trip board orders and folds on its own, apart from the month; RLS still applies | – |
| `change_history.in_overview`: false only for a colour-only note change (and its undo); text, text + colour, lista, delete, restore, creation and every non-note change are true; carried by `month_history` and `note_history` | history: a change of colour only is recorded but not in the overview; every other change is | – |
| The migration on a database that already has notes (built with every earlier migration, notes added, one "lista"): runs right after `20261208000100`, writes nothing to `changes`, boards keep their notes in the new order, every existing change is `in_overview` | migration: on a database that already has notes (the first notes migration live), the boards keep their notes and nothing is written | – |
| **Data migration** on a database built with every earlier migration and old-style notes written through the old paths: one note per non-empty month / trip text (blank ones skipped), author = whoever last wrote it (Pau, from `changes`) or the trip's starter, time = that write, the author's colour; a closed month's note and a finished trip's note too (locked); a 640-character text becomes two notes cut at a space with nothing lost; **no `changes` rows** and the triggers back on; running it again adds nothing; a text typed afterwards in the old box is picked up once; a deleted imported note is not brought back; afterwards the notes are audited and guarded like any other | data migration: every old month note and trip note becomes a note, with its author and time, without history noise, once | – |

Backends and units (`npm run test:app`):

| Feature | Test | Screenshot |
| --- | --- | --- |
| LocalBackend: a month's board (default colour per person, newest first, counts), edit only what changed, lista twice is fine, reabrir, delete (off the board, counted in Eliminados, readable by id), restore, undo, the month's Historial has the note changes; blank / 501 characters / closed month refused, nothing written | `src/backend/LocalBackend.test.ts` › notes › a month's board: … | – |
| LocalBackend: a board comes in the database's order (open first, lista last), `folded` past two lista notes (never on a note read alone); a colour-only change is `inOverview: false` in the note's and the month's history and not counted by "Historial del mes" | `src/backend/LocalBackend.test.ts` › notes › a board in the database's order: … | – |
| LocalBackend: a trip's board apart from the month's, not in the month's history; a note written by Pau elsewhere arrives as a remote change notice (local NOTIFY) with its history row; base history is base expenses only | `src/backend/LocalBackend.test.ts` › notes › a trip's board, separate from the month; … | – |
| SupabaseBackend (fake supabase-js): reads through `month_notes` / `trip_notes` / `note_board_info` / `note_list` / `note_history` with the right parameters and mapping (`folded` from the board rows); writes (insert with scope, only changed columns, lista / reabrir, guarded delete / restore), each refreshing the screens; **offline: the last loaded board and note are served, every note write is refused with "offline" and nothing is sent (not queued)**; a note by the other person arrives through the `changes` channel | `src/backend/SupabaseBackend.test.ts` › SupabaseBackend notes (4 tests); › groceries › notes: sent with the product; a note on the trip is refused offline like any other write | – |
| Every paper colour (muted in this review) keeps the note text, the footer, a "lista" note's text and its stamp at 4.5:1 or more (read from `tokens.css`) | `src/components/notesPalette.test.ts` (6 tests) | – |
| Checks before sending (empty, 500), "ver más" threshold, Spanish wording: Nota agregada / cambiada / lista / reabierta / eliminada / restaurada, old → new text cut to 80 characters, colour names, filters; the brief notice ("Pau cambió la nota" / "cambió el color de" / "marcó como lista" + excerpt, no old → new); "Cambios de esta nota" says each thing once ("Marcada como lista", "David · …", never "Nota lista" under it) | `src/domain/Notes.test.ts` (4 tests) | – |

Screens (`app/e2e/phase-8.spec.ts`, production build, LocalBackend, fresh database per test, screen and database
checked; deterministic: two consecutive full runs leave `git status` clean):

| Feature | Test | Screenshot |
| --- | --- | --- |
| The text box is gone; no board panel (the board's background is transparent); the empty state is one short dashed line (≤ 88 px) "Nueva nota · Todavía no hay notas este mes." and the only "Nueva nota" (no header button); the editor is the note itself (ruled paper, counter, five named swatch buttons), David's starts yellow, empty is refused next to the note; two notes by David (one green) and two by Pau (blue by default, one pink): newest first, colour, tape, a tilt of at most 0.6° (the third leans 0.5°), shadow, author and friendly time; with notes, "+ Nueva nota" is a pill in the header row next to "4 pendientes" (header ≤ 52 px tall); database rows and history by author; `months.note` untouched | Mes: an empty board invites the first note; David and Pau add notes in their own colours; each one is a paper note with who and when | `phase-8/01-month-empty-board.png`, `phase-8/02-editor-new-note.png`, `phase-8/03-month-board-two-authors.png` |
| Open a note: "Ver cambios (1)" closed (`aria-expanded`), open shows "Agregada · Amarillo / David · hoy 3:41 p. m." with no button; change text and colour; "Lista" from the board (`aria-pressed`): the note moves after the open one, lies flat, drains, "Lista · David" stamp, text not crossed out; "1 pendiente · 1 lista", no fold with one; editor: Reabrir, "Ver cambios (3)": "Marcada como lista" (no "Nota lista" under it) with Deshacer, the text / colour change (old → new, no "Nota cambiada") with Deshacer, the creation without; axe clean; Deshacer brings text and colour back; delete with the in-page confirmation, "Eliminados (1)" with "Un gasto, extra o nota que se puede restaurar."; the deleted note's page: its history offers Restaurar on "Eliminada", and "Restaurar nota" works; the full `changes` sequence | a note: edit text and colour, Lista from the board, Reabrir in the editor, delete (in-page confirmation), restore, Deshacer | `phase-8/04-done-note.png`, `phase-8/06-editor-note-changes-open.png` (390×1500) |
| Five notes, two marked "lista" from the board: they go to the end, last done first, still shown; a third (Pau, on her phone): all three fold behind "Ver listas (3)" (`aria-expanded="false"`), "2 pendientes · 3 listas", only the open ones on screen; order and folding equal `month_notes`; open: the three after the open ones, in the region named by `aria-controls`, "Lista · Pau"; axe clean; reopening one leaves two and the fold goes | done notes: open ones first, the lista ones last; past two they fold behind 'Ver listas (n)', which opens them | `phase-8/05-done-notes-folded.png` |
| A long note is clamped on the board with "ver más" (clamped, not cut sideways) and opens in full (the text area is as tall as the text); 501 characters: red counter, refused, nothing written | a long note is clamped on the board with 'ver más' and opens in full; more than 500 characters is refused | `phase-8/07-long-note-open.png` |
| Closed month (by Pau, live): the board's header keeps "Notas del mes" and "1 pendiente", no "Nueva nota", no buttons, "Mes cerrado: las notas se pueden leer, pero no cambiar."; the editor shows the text read only, no swatches, save, lista, delete or Deshacer; a new note by its address is read only too; the database refuses lista and add | closed month: the notes are readable, every note action is gone, the editor is read-only, the database refuses | `phase-8/08-closed-month-board.png`, `phase-8/09-closed-month-note.png` |
| Súper: the product notes unchanged; the list's board (David yellow, Pau peach) with "+ Nueva nota" pointing at `#/super/<list>/notas/nueva`; a done note there is "hecha" ("1 pendiente · 1 hecha", "Hecha · Pau"); a save on a list finished on the other phone and not heard of yet is refused with "Esta compra ya se terminó: ya no se puede cambiar." and the text stays; the next list's board is the short empty line; the finished one keeps both notes, read only | Súper: each list's own board; … | `phase-8/10-super-board.png` |
| Historial: a colour-only change by Pau is recorded (`in_overview = false`) and absent from "Todo"; "Nota eliminada", "Nota agregada", "Nota lista", "Nota cambiada" (Texto: old → new, Color: Amarillo → Celeste, "Nota del mes"); "Notas" lists the six note changes including "Color: Amarillo → Rosado", nothing else; axe clean; Agregados / Eliminados; Restaurar and Deshacer change the database | Historial: note changes read 'Nota agregada', 'Nota cambiada', 'Nota lista', 'Nota eliminada'; a colour-only change is only under 'Notas'; the filters and Deshacer / Restaurar work | `phase-8/11-historial-notes.png` (390×1560), `phase-8/12-historial-notes-filter.png` (390×1300) |
| Live: a note Pau adds on her phone (local NOTIFY path) appears on David's open board without a reload (a `window` marker survives); the notice is two lines: "Pau agregó la nota" with Ver and ×, then "“Hoy cenamos donde mi mamá”"; her edit to a long text: "Pau cambió la nota" / "“Hoy cenamos donde mi mamá a las 7: llev…”" (the database's 40-character excerpt), no "→"; at 360 px, for a text change, a colour change, "marcó como lista" and "deshizo un cambio en", the first line is one line and the excerpt one line shown whole; "Ver" opens the note | live: a note Pau adds and edits on her phone appears on David's open board without a reload, with a short 'Actualizado' notice | `phase-8/13-live-note-on-the-board.png`, `phase-8/14-live-note-notice.png` |
| **Data migration in the app**: the app opened on a database without the notes migrations (`?antes=20261208000100`), old-style notes written (month by Pau, audited; trip), then the new app opens the same IndexedDB database: both migrations run on open, the boards show the old texts as notes with their authors and colours, no `changes` rows, the editor says the note came from the old notes | data migration: the old 'Notas del mes' and 'Notas de esta compra' text become notes, with their author, and the boards show them | `phase-8/15-migrated-month-note.png` |
| `prefers-reduced-motion`: no tilt, no animation, no transition on notes, tape or stamp; without it the same notes tilt (notes never animate) | reduced motion: notes lie flat and nothing animates (a new note, a note marked lista) | – |
| Wide screen (1280 px): the board has the same left edge and width as "Más de este mes", two columns | wide screen: the board stays in the page column, like every other section | `phase-8/16-wide-board.png` (1280×900) |
| Signed in as Pau from the start: her notes blue, David's yellow | signed in as Pau from the start: her default colour is blue, David's notes stay yellow | – |

Determinism (`04-done-note.png` changed between two runs before this review): the cause and the fix are in
`app/README.md` › Deterministic e2e runs (the notes' entrance and the stamp animated transforms; whether the "Lista"
tap landed mid-animation left a neighbouring edge rasterised differently, up to 6 levels on a 2 px column).
Opacity-only fades reduced it to ≤ 1 level when tapping after 0 to 1000 ms, but one full run still changed
`16-wide-board.png` by 3 levels around the stamp and tape, so notes now have no animation at all. The screenshot
comparison (`shotIn`) was not changed.

Also covered elsewhere: the a11y sweep (axe, 360 / 390 / 430 / 1280 px, 44 px targets) now includes Mes with notes
(five, three "lista" folded behind "Ver listas (3)", one long), Súper, and the note editor for a month and a trip
(`phase-5-a11y.spec.ts`), and the Historial with the five chips; the Supabase-mode offline month shows the
notes read only (`phase-5-supabase.spec.ts`).

Not proven here (this machine cannot reach the live Supabase project):

| Not proven | Why | How the owner proves it |
| --- | --- | --- |
| The migration on the **live** database and its import of the real old notes | Not reachable from here; proven on PGlite with every earlier migration and old-style data (database test) and in the browser on an IndexedDB database (e2e) | `docs/SETUP.md` › 14 (steps and checklist) |
| Notes through PostgREST with RLS and the real `auth.uid()` (insert with the column default colour, updates, undo) | No live project; the SupabaseBackend calls are tested against a fake client and a fake HTTP API | SETUP.md › 14 › Verification checklist |
| Notes arriving between two phones through Supabase Realtime | No Realtime here; the local NOTIFY path (e2e) and the channel handling (unit) are proven | SETUP.md › 14 |
| The look on real phones (Safari's handling of `rotate`, `color-mix`, `field-sizing`, line clamp, the two-line notice grid) | Only Chrome here. Without `field-sizing` the editor still sizes itself from the text (`rows`) | Look at Mes and a long note on both phones |
| Offline notes on a real phone | Simulated with the fake Supabase API (phase 5 offline test) | SETUP.md › 14 (offline item) |

## Live Supabase project

Run on 1 Dec 2026 against the real project (`vtvidtokmmpvktvzcnvx`, Postgres 17.12, `us-east-1`).
Nothing here is a screenshot: these are checks against the database and its public API.

| Check | How | Result |
| --- | --- | --- |
| Migrations applied as written | each file sent whole through the Supabase connector; then `md5` and length of the recorded statement in `supabase_migrations.schema_migrations` compared with the file | 15 of 15 identical; recorded versions set to the file names, so `supabase db push` sees them as applied |
| Seed | `select count(*), sum(default_amount_crc) from base_expenses` | 12 rows, ₡1.056.800; 12 `changes` rows (author null: written by the owner) |
| Member path with the real `auth` schema | one transaction, rolled back at the end: allowlisted email + `auth.users` row, then as role `authenticated` with that JWT subject | profile created by the trigger; `create_month_from_base` (3975 USD at 436) gives salary ₡1.733.100, total ₡1.056.800, "Quedarían" ₡676.300, splits 9 / ₡861.800 and 3 / ₡195.000; amount edit shows `previous_amount_crc`; `undo_change` restores it and is recorded; month creation is one `tx_id`; every change carries the member as author |
| Rules | same transaction | write in a closed month refused ("month … is closed"); `delete from changes` refused (permission denied) |
| Non-member (auth user without a profile) | same transaction, other JWT subject | sees 0 months, expenses, base expenses, changes, profiles; insert refused by RLS; `allowed_emails` permission denied |
| Signed-out client | `curl` with the publishable key on `month_summary`, `base_expenses`, `changes`, `allowed_emails`, `profiles`, `rpc/salary_crc` | all `401` / `42501 permission denied` |
| Realtime publication | `pg_publication_tables` | `public.changes` is in `supabase_realtime` |
| RLS | `pg_tables` | on for every table in `public` |
| Supabase security checks | project issues (security) | two notices, both by design: `is_household_member()` is `SECURITY DEFINER` and callable by signed-in users (it only answers "am I a member"; the policies need it); `allowed_emails` has RLS and no policy (nobody reads it through the API) |
| Production build with the real settings | `app/.env.local` + `npm run build`, opened in Chromium | sign-in screen, no errors, no request leaves the origin before signing in, no local inspector |

### Live site, sign-in and email (1 Dec 2026)

| Check | How | Result |
| --- | --- | --- |
| Production deployment | Cloudflare Pages API (deployment of `main`), then `curl` and Chromium on `https://theboringbudget.app` | build and deploy succeeded; the page is the email sign-in screen, the bundle carries the project URL, manifest and service worker registered, no local inspector |
| Build variables | first production build ran in local mode: with `app/wrangler.toml` present Pages ignored the project's variables ("Build environment variables: (none found)" in its log) | file removed; the next build's bundle is identical to a local build with the Supabase settings |
| Unknown address | "Enviar enlace" on the live site with an address that has no account | Supabase answers `otp_disabled` and the screen shows the same neutral "Si … tiene acceso" text; no email |
| Real sign-in by link | both household addresses on the live site (16:32 and 16:41 UTC); Supabase auth log and Resend's delivery record | `POST /otp` 200 at 16:32:57 UTC, email from `entrar@theboringbudget.app` delivered by Resend, `/verify` and a PKCE `/token` login eight seconds later; the profile "David" exists |
| Email rate limit | the same request before custom SMTP was saved | refused with `over_email_send_rate_limit` (the built-in mailer's hourly limit, used up by the two invites); the app showed its "Se pidieron demasiados correos seguidos" text |
| Invite link | the owner opened the Supabase invite: it returns `#access_token=…&type=invite` (implicit flow) | **bug found**: supabase-js refuses that under PKCE and the app showed "Página no encontrada". Fixed (`src/pwa/authRedirect.ts` › `authRedirectSession`, `SupabaseBackend` `linkSession`); tests: `src/pwa/authRedirect.test.ts` and `e2e/phase-5-supabase.spec.ts` › "invite link (fake Supabase API): …". On the live site an invalid token of that shape lands on the sign-in screen at `#/`. After the fix was deployed the second person's real invite was opened there (auth log 16:39:35 UTC: `/verify`, implicit login) and that session was then signed out from inside the app (`POST /logout` 16:41:25), i.e. the app was signed in from the invite link |
| Sending domain | Resend API | `theboringbudget.app` verified (DKIM, SPF MX + TXT, return-path CNAME); a DMARC record with `p=none` added |

## Not proven here

Each item: why it could not be proven on this machine, and the `docs/SETUP.md` step that proves it.

| Not proven | Why | How the owner proves it |
| --- | --- | --- |
| SupabaseBackend against the **live** project beyond sign-in: the 6-digit code, the data screens and RPCs through supabase-js with a real session | Only the email-link sign-in was done on the live site (see "Live site, sign-in and email"); no month has been created there yet. The SQL behind every call is proven on the project as a member | SETUP.md › 12 Verification checklist › Sign-in, Data through PostgREST and RLS |
| Running the migrations with the Supabase **CLI** (`supabase db push`) | They were applied through the Supabase connector instead (see "Live Supabase project": the real `auth` schema, grants and `txid_current()` are proven there). The CLI itself was not run; the recorded versions match the file names, so it should report nothing to apply | SETUP.md › 3 (run `supabase migration list` once after linking) |
| Realtime delivery between two devices (Supabase Realtime, RLS on the channel, reconnect) | No Supabase Realtime here. Proven instead: the local realtime path end to end in the browser (NOTIFY, e2e), and the channel lifecycle / reconnect refresh with a fake client (unit) | SETUP.md › 12 › Realtime between the two phones |
| Offline reading with the **real** Supabase project and a real phone in airplane mode | Simulated: fake Supabase API + Playwright offline + refused requests; IndexedDB and the service worker are real (Chrome) | SETUP.md › 12 › Offline |
| Shader rendering on a **real GPU / phone** (Safari, Android Chrome) and its look in motion | Rendered here only on SwiftShader (software WebGPU) in headed Chrome under a virtual display, at speed 0 for stable pictures; motion was checked only as running/paused states | SETUP.md › 12 › Install and shader |
| The closing effect as seen on a device | It ran here (WebGPU test: canvas present, then gone, close already saved) but is not committed as a picture (it animates) | SETUP.md › 12 › Install and shader |
| Install on a real phone (iPhone "Agregar a inicio", Android prompt); the `beforeinstallprompt` path | Headless / virtual-display Chrome on localhost does not fire it; only the instructions fallback is tested (phase 1) | SETUP.md › 10, 12 › Install and shader |
| Builds starting by themselves on a push to `main` | The Pages project is connected to the GitHub repository, but both merges so far triggered nothing; every deployment was started through the Cloudflare API. `_headers` is applied in production (`sw.js` is served with `Cache-Control: no-cache`) | Push to `main` and watch Workers & Pages › `theboringbudget-app` › Deployments; if nothing starts, reconnect the repository under Settings › Builds |
| `<input type="date">` / `type="month"` in Spanish | The browser draws them in its own UI language (English in this Chrome, "11/30/2026"); a phone set to Spanish shows Spanish | SETUP.md › 12 (look at Nuevo mes on the phone) |
| A two-device **conflict** (refused undo / write because the other person changed it) | Simulated in one browser (newer change by the same screen, month closed by direct SQL that is deliberately not announced) | SETUP.md › 12 › Realtime between the two phones |
| Phase 2-4 screens in Supabase mode beyond the Mes screen and sign-in (Editar gasto, Historial, Gastos base… writes through PostgREST) | Same as the first row: the writes were only shown to be **refused** offline against the fake API | SETUP.md › 12 › Data through PostgREST and RLS |

## Phase 11: "Súper" as shopping lists

From the owner: the tab was confusing because there was always a pending purchase; he wants to create lists, as many as he
wants, and attach them to a part of the month; to see the total of the list he is shopping from at all times; and to use
"la lista de siempre" as a template. The audit of the version before, with its pictures and the taps before and after:
`docs/ux/super-audit.md`. Database: migration `20261222000100_grocery_lists.sql`.

Reproduce: `npm test`, `npm run test:app`, `npm run test:e2e`. Browser tests: `app/e2e/phase-11.spec.ts` (LocalBackend, a
fresh database each, screen and database checked) and `app/e2e/phase-11-supabase.spec.ts`.

| Feature | Test | Screenshot |
| --- | --- | --- |
| Visiting creates nothing; empty state with one action; first list started empty and written by hand: three products in 7 taps, the field empties and keeps the focus, Enter adds too; the back gesture goes to the lists | nothing opens by itself; … | `phase-11/01-empty.png`, `phase-11/02-written-by-hand.png` |
| **"Usar la lista de siempre"** first, "Empezar vacía" second; the list is ready in 3 taps from the month. **The total stays in view**: scrolled, the bar is at the top and on top, and Total / En el carrito / Falta / "+ 2 productos sin precio" equal `grocery_lists` after ticking (touching the name), and after Pau puts a price, changes a quantity and ticks on her phone; with every price known the note goes | the usual list as the template, … | `phase-11/03-new-list.png`, `phase-11/04-total-while-scrolling.png`; wide: `phase-11/19-wide.png` |
| Two lists open at once, one by David and one by Pau, each with its own progress, total and split; David's tick and a new product arrive live on Pau's overview and open list, without a reload or a notice | several lists at once, … | `phase-11/05-several-lists.png` |
| Attach to "Pago 30", change to "Pago 15", leave; the month shows the list in that split with a link; "Quedarían" and the split totals do not move; a closed month is not offered, and a list in it says so and can be moved out | a list in a part of the month: … | `phase-11/06-attach.png`, `phase-11/07-month-with-list.png` |
| Suggestions from the usual list and earlier lists, one tap each; a known product brings its price; "Guardar también en la lista de siempre"; a repeated product is refused and comes back | adding: … | `phase-11/08-suggestions.png` |
| **Several lists on one expense**: with "Comida" already paid, a second list offers it with "plan ₡130.000 · ya anotado ₡53.850 · con esta compra ₡133.850" and warns "se pasa del plan por ₡3.850"; noting adds, one audited change 53.850 → 133.850 by David; the month shows both lists under the split and the expense lists them with their amounts; an amount typed by hand shows as "Puesto a mano"; undoing the second note brings the first total back and that list says so; an expense paid by hand is added to as well | finishing: … | `phase-11/22-finish-second-list.png`, `phase-11/23-month-lists-behind-comida.png`, `phase-11/24-expense-with-its-lists.png` |
| Finishing: "Comida" of its split chosen (3 taps), a new expense in the split ("Quedarían" goes down by it), another expense, and without noting (nothing written) | finishing: … | `phase-11/09-finish.png`, `phase-11/10-finished.png`, `phase-11/11-finish-new-expense.png` |
| Closed month: said, and finished without noting; closed while finishing: refused, nothing written, the list stays open | finishing with a closed month: … | `phase-11/12-finish-closed-month.png` |
| Finished = read only; copied from itself and from "Nueva lista"; "Última compra" in two taps | a finished list is read only and can be copied, … | `phase-11/13-no-open-lists.png`, `phase-11/14-copy-another.png` |
| Rename; delete with an in-page confirmation; "Eliminadas"; restored as it was, ticks and split included | rename, delete … | `phase-11/15-delete-list.png`, `phase-11/16-deleted-list.png` |
| **Data migration in the app**: a database used the previous way (one finished trip, one open and half done, with a note) opened by the new app: two lists with names, everything in them, nothing in the history; the previous app's calls still find, fill and finish the same trip | data migration: … | `phase-11/17-after-the-migration.png` |
| The assistant: reports there are no open lists without making one; proposes a list from the usual one for the 15th, adds a product, renames and moves it; its prompt and tools do not mention trips | the assistant: … | `phase-11/18-assistant-list.png` |
| **Without signal**, two lists: ticks kept on the phone, shown on each list and on the overview, after a restart too, on a list that had only been seen on the overview; adding and finishing not offered; back online each tick is written once, in order. The requests are answered from a real database with the migrations | `phase-11-supabase.spec.ts` › without signal: … | `phase-11/20-offline-list.png`, `phase-11/21-offline-overview.png` |
| Accessibility and layout: axe clean, no overflow, 44 px targets at 360 / 390 / 430 / 1280 px on the 13 Súper screens and states and on an expense with lists | `phase-5-a11y.spec.ts` › every screen: … | – |
| Database: several lists, names, copy, splits, finishing in every way, several lists on one expense (sums, over the plan, hand edits, undo and redo, closed month), adding and suggestions, delete / restore, strangers refused, the previous app's calls, and the migration (nothing lost, no history, run twice) | `supabase/tests/grocery-lists.test.mjs` (11) | – |
| Both backends, same contract; queued ticks per list; the functions called and their parameters | `src/backend/LocalBackend.test.ts` › groceries (Súper): shopping lists (6); `src/backend/SupabaseBackend.test.ts` › SupabaseBackend groceries (7) | – |

**The previous app on the new database** (done once by hand on 22 Dec 2026, not a committed test): the app of commit `e937d32`
was built with this migration added to it, and its own browser tests for the month, navigation, notes and Súper (phases 2, 6,
7, 8 and 9, unchanged) were run: 35 passed. This is what the phones run between the migration and the deploy.

Not proven here: the migration and the new functions on the live Supabase project (PostgREST, its default grants, Realtime
between two phones); the real assistant choosing these tools well (its model is scripted in the test); the sticky bar and
the keyboard on a real iPhone or Android phone; a real store without signal. Checklist: `docs/SETUP.md` section 16.

**Screenshots not yet stable between runs** (the tests pass either way; the committed picture is kept):

- `phase-11/11-finish-new-expense.png`: the "con esta compra ₡…" part of the Comida option arrives a moment after the amount
  is typed (the query waits for the typing to stop) and the test does not wait for it before the picture. The committed
  picture is from before it arrives; with it, the page is 20 px taller. Fix: wait for that text before the shot.
- `phase-8/02-editor-new-note.png`: changed once in a full run and not again in later ones; cause not found (probably
  antialiasing on the note's edge).

## Phase 12: the month itself

The first real month was created as "Enero 2027" and renamed "Diciembre 2026"; renaming did not move it, so January was
refused as a duplicate. The data was corrected by hand on 25 Dec 2026; this makes it possible, and less likely, in the app.

| Feature | Test | Screenshot |
| --- | --- | --- |
| "Nuevo mes" suggests the 1st and the 15th of that month | `app/e2e/phase-12.spec.ts` › a month created as the wrong one …; `src/domain/Format.test.ts` › a new month's pay dates … | `phase-12/03-new-month-first-and-fifteenth.png` |
| "Editar mes" corrects which month it is; amounts do not move; the right month can then be created | same e2e test; `src/backend/LocalBackend.test.ts` › updateMonthDetails moves a month … | – |
| Changing only the name says that the month is still another one | same e2e test | `phase-12/01-name-of-another-month.png` |
| The Historial names the months, with who | same e2e test; `Format.test.ts` › the Historial names the months … | `phase-12/02-history.png` |
| Choosing another month renames it, a name of one's own stays; an existing month is refused and nothing is saved | `phase-12.spec.ts` › Editar mes: choosing another month … | `phase-12/04-month-already-exists.png` |
| Database: recorded, whole or nothing, refused when taken (undo too) or closed; the previous app's call leaves the month as it is | `supabase/tests/month-details.test.mjs` › update_month_details corrects which month it is … | – |

The other e2e tests set the first date to the 30th of the month before (`e2e/fixtures.ts` › `createMonth`), as when they
were written. Not proven here: "Editar mes" on the live project, and the month picker on a real phone.

## Phase 14: swipe to take a product off a list

Asked by the owner on 30 Dec 2026: taking a product off a list needed the edit screen and a confirmation; use the phone's
usual swipe to the left.

| Feature | Test | Screenshot |
| --- | --- | --- |
| Open list: a short swipe uncovers "Quitar", a tap on the open row only closes it, one row open at a time | `app/e2e/phase-14.spec.ts` › an open list … (real touch events) | `phase-14/01-swipe-uncovers-quitar.png` |
| "Quitar" takes it off at once, totals follow; "Deshacer" brings it back as it was, in the cart if it was there; the notice leaves after 7 seconds or when a product is added | same test; `src/backend/LocalBackend.test.ts` (`restoreShoppingLine`) | `phase-14/02-removed-undo.png` |
| A long swipe removes when the finger lifts (the red darkens when that is what will happen) | same test | `phase-14/03-long-swipe.png` |
| Scrolling and ticking as before; a small sideways move does nothing | same test | – |
| The usual list: the same; the end of a swipe does not open the product; lists already made are not touched | `phase-14.spec.ts` › the usual list … | `phase-14/04-usual-list.png` |
| Keyboard: Tab reaches "Quitar", which uncovers it | same test | – |

Not proven here: how it feels on a real iPhone (Safari); the tests use Chrome with touch.

## Phase 13: the supermarket of each product

Asked by the owner on 29 Dec 2026: choose where each product is bought (PriceSmart, Maxi Palí, Más x Menos), see it by
colour on the list, keep it on the usual list so every new list brings it, and see the estimate per supermarket.

| Feature | Test | Screenshot |
| --- | --- | --- |
| A drop-down "Supermercado" on the product (none, then the three); saved on the usual list | `app/e2e/phase-13.spec.ts` › a product's supermarket … | `phase-13/01-product-supermarket.png` |
| The usual list: each line in its supermarket's colour with the name written; "Por supermercado" adds up to the list's estimate; nothing shown until one product has a supermarket | same e2e test; `supabase/tests/grocery-stores.test.mjs` › on the usual list, brought by a new list … | `phase-13/02-usual-list.png` |
| A new list from the usual one brings the supermarkets; per supermarket: in the cart, left to buy; a tick moves them | same tests; `src/backend/SupabaseBackend.test.ts` › applyPendingTicks … (ticks kept without signal) | `phase-13/03-open-list.png` |
| A line moved to another supermarket on one list: that list only; a change on the usual list reaches open lists, except lines moved by hand, never finished or deleted lists | same e2e test; `grocery-stores.test.mjs` › adding by name brings the known one … | – |
| A finished list: what was bought in each supermarket (estimate) | same e2e test | `phase-13/04-finished-list.png` |
| **Paid per supermarket**: with two or more supermarkets in the cart "Terminar compra" asks one amount per receipt, the total is their sum (and what the expense gets); with one supermarket the amount is its own; the finished list shows "Pagado" per supermarket, "Sin anotar" where none was written | `phase-13.spec.ts` › finishing with two supermarkets in the cart … | `phase-13/05-finish-per-supermarket.png`, `phase-13/06-finished-paid-per-supermarket.png` |
| Database: amounts must add up, belong to a supermarket of the list, are written once; spending per month and supermarket | `grocery-stores.test.mjs` › paid per supermarket … | – |
| **Supermarkets in the app**: add one with a name and one of five colours (preview of a line), a repeated name is refused, rename and recolour reach its products, hide (asked first; kept by what has it, offered only there as "oculto") and show again | `phase-13.spec.ts` › supermarkets are theirs to keep … ; `grocery-stores.test.mjs` › household only … | `phase-13/07-new-supermarket.png`, `phase-13/08-supermarkets.png` |
| **Chosen while writing a product on a list**: the drop-down is in the form, with quantity and price; a known product shows its own and keeps it with another quantity or as a suggestion; "Sin supermercado" can be chosen; what was chosen comes back if the product is refused | `phase-13.spec.ts` › writing a product on a list … ; `grocery-stores.test.mjs` › adding with a quantity … | `phase-13/09-add-with-supermarket.png` |
| Database: household only, no delete, colours from the palette; a copy brings the copied list's supermarkets; the previous app's calls still work | `grocery-stores.test.mjs` (5 tests) | – |
| Colour contrast and names on the Súper screens with supermarkets | `app/e2e/phase-5-a11y.spec.ts` | – |

Not proven here: the live project after the migration with the previous app still open on a phone, and the assistant
naming supermarkets against the real model (its tools are typed and unit-run, not exercised end to end).

### Extra del mes, smaller (25 Dec 2026)

The owner found that the card took too much room. It now has the amount, one line saying where it comes from (only the parts
that are not zero) and "Agregar"; the month's entries show only when there are some. How to use it is told on "Agregar extra".

| Feature | Test | Screenshot |
| --- | --- | --- |
| Carried from the month before: under 140 px tall (it was about 390) | `app/e2e/phase-4.spec.ts` › extra income left in December … | `phase-4/09-extra-carried-into-january.png` |
| Carried, received and used together, each with its amount from `extra_balance` | same test | `phase-4/10-extra-with-every-part.png` |
| Empty, one entry, edited, deleted | `app/e2e/phase-2.spec.ts` › Agregar extra: … | `phase-2/10-extra-card.png` |
