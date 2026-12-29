# Data model

Supabase Postgres. Migrations in `supabase/migrations/`, seed in `supabase/seed.sql`,
tests in `supabase/tests/` (`npm test`, runs on PGlite, no Docker needed).
Colones are whole numbers (`bigint`); USD and rates are `numeric`. Ids are `gen_random_uuid()`.

## Tables

- `profiles`: one row per household member (id = `auth.users.id`, name). Created by a trigger
  on `auth.users` at first sign-in, **only if the email is in `allowed_emails`** (case-insensitive);
  name from `allowed_emails.name`, else `raw_user_meta_data.name`/`full_name`, else the email local part.
- `months`: a budget month. `period_start` is the first day of the month (unique). Salary in USD,
  planned BAC compra rate, optional actual rate, informational `subs_usd`, close stamp.
  `months.note` is **deprecated** (see "Notes" below): kept for the record, no longer written by the app.
- `pay_periods`: the two expense splits of a month, `slot` 30 or 15, one each per month.
- `base_expenses`: the template copied into new months. Deactivate with `active = false`.
- `expenses`: a month's expenses in a split. Planned `amount_crc`; real `actual_amount_crc` only
  while paid (never overwrites planned); `funded_by` salary or extra; optional link to a base expense;
  `base_synced` (trigger-maintained, see propagation); soft delete.
- `extra_income`: income outside the salary for a month; soft delete.
- `changes`: append-only history of every insert/update/delete on the five budgeting tables and on `notes`.
  `undo_of` links a change made by `undo_change` to the change it undid.
- `allowed_emails`: the email allowlist (second lock behind invite-only sign-up). Not reachable
  through the API at all.

All tables also have `created_at`/`updated_at` and, where it makes sense, `created_by`.

## Rules enforced in the database

- **Audit**: trigger `t90_audit` on months, pay_periods, expenses, extra_income, base_expenses (and notes) writes
  one `changes` row per change with full `before`/`after` rows and `changed_by = auth.uid()`.
  On soft-deletable tables `deleted_at` null→value is `deleted`, value→null is `restored`.
  No-op updates (nothing but `updated_at` changed) write nothing. `changes.month_id` is the row's
  month (the row itself for `months`), null for `base_expenses`.
- **Append-only history**: app roles have only SELECT on `changes` (no insert/update/delete
  privilege, no write policy). The audit function is `SECURITY DEFINER` with `search_path = ''`,
  so it is the only writer. A trigger also rejects UPDATE/DELETE/TRUNCATE for everyone, owner included.
- **Closed months** (`closed_at` not null): any insert/update/delete on that month's pay_periods,
  expenses and extra_income is rejected (rows can't be moved in or out either). The month row
  itself only accepts the reopening update (`closed_at = null`; `closed_by` is cleared with it;
  no other column may change in the same update). Closing stamps `closed_by = auth.uid()`.
  Both are audited as `updated`. A closed month cannot be deleted.
- **Soft delete only**: DELETE on expenses and extra_income raises, even for the table owner.
  App roles have no DELETE privilege on any table.
- **Consistency**: `expenses (pay_period_id, month_id)` is a composite FK to `pay_periods (id, month_id)`.
  If `month_id` is omitted on insert it is filled from the pay period.
- **Timestamps/authorship**: `updated_at` moves only when something changed; `created_by` is set
  from `auth.uid()` on insert (client values ignored when signed in) and never changes;
  `created_at` never changes.
- **Real amount only when paid**: `actual_amount_crc` on an unpaid expense is rejected (trigger
  `t25_actual_when_paid` with a clear message, plus CHECK `expenses_actual_only_when_paid`).
  Unmarking paid (`paid_at` → null) clears `actual_amount_crc` in the same update, so the audit row
  of that update holds the old real amount in `before` and "Deshacer" brings both back. Unmarking
  while also sending a *different* real amount is rejected as contradictory.
- **Access (RLS on every table)**: an authenticated user with a `profiles` row can select, insert
  and update all budgeting tables (shared household budget). Everyone else (no profile, anon) gets
  nothing. Profiles: members read all, each updates only their own `name`.
- **Sign-up must be invite-only** (Supabase Auth settings, not SQL). Disable public sign-ups and
  invite only David's and Pau's emails.
- **Email allowlist (second lock)**: `handle_new_auth_user` creates a profile only for an email in
  `allowed_emails` (compared lower-cased and trimmed; a unique index on `lower(btrim(email))` keeps one
  entry per address). Without a profile, RLS gives an auth user nothing. The table has no privileges
  for `anon`/`authenticated` and RLS with no policies, so nobody can read or write it through the API.
  It ships **empty**. The owner runs this once in the SQL editor, before inviting the users:

  ```sql
  insert into public.allowed_emails (email, name) values ('<david-email>', 'David'), ('<pau-email>', 'Pau');
  ```

  If a user was invited before their email was allowlisted, they have no profile; create it with
  `insert into public.profiles (id, name) select id, '<Name>' from auth.users where lower(email) = lower('<email>');`

## Calculations (views/functions, security invoker, nothing stored)

- `month_summary`: `salary_crc_planned = round(salary_usd * exchange_rate)`;
  `salary_crc_actual = round(salary_usd * actual_rate)` (null until set);
  `total_expenses_salary` = planned amounts of non-deleted salary-funded expenses;
  `salary_crc = round(salary_usd * coalesce(actual_rate, exchange_rate))`;
  `remaining` ("Quedarían") = `salary_crc` − that total, i.e. it uses the **real rate once it is set**,
  the planned rate until then; `remaining_rate_source` says which (`'actual'`/`'planned'`) and
  `remaining_rate` is the rate used. Extra income and extra-funded expenses never enter it.
  It also carries the month's header columns (`rate_date`, `actual_rate_date`, `note`, `closed_by`,
  `closed_by_name`) so one select reads the whole "Mes" header; all salary figures use `salary_crc()`.
- `pay_period_summary` per split: `total_planned` (all non-deleted), `total_planned_salary`,
  `total_paid` = Σ coalesce(actual, planned) of paid rows, `left_to_pay` = Σ planned of unpaid rows.
- `extra_balance` per month, ordered by `period_start`: `received` (extra income), `used`
  (Σ coalesce(actual, planned) of non-deleted extra-funded expenses), `carried_in` = Σ(received − used)
  of all earlier months, `available = carried_in + received − used`.
- `create_month_from_base(...)`: creates the month, the 30 and 15 splits, and copies active base
  expenses (minus `p_exclude_base_ids`) into the matching split. One call = one transaction.
- `month_comparison(month_id)`: vs the previous month by `period_start`, lists `added`, `removed`
  and `changed` (planned amount differs) expenses. Matched by `base_expense_id`, else by
  lower-cased trimmed name + slot; rows with the same key are summed.
- `salary_crc(usd, rate)`: `round(usd * rate)::bigint`, the rounding rule for salary in colones; the
  "Nuevo mes" preview calls it so it cannot disagree with `month_summary`.
- `update_month_details(…, p_period_start default null)`: "Editar mes" in one transaction, including which month it is
  (any day of it; null leaves it). Two budgets for one month are refused by the unique `period_start`. The label is only a
  name: changing it does not move the month, and the screen says so when the two disagree.
- `month_expenses` (view): a month's expenses with their split's `slot` and `pay_date`, and
  `previous_amount_crc` = planned amount before the latest change of `amount_crc` (shown crossed out
  next to the current amount), null if never changed.
- `add_expense(pay_period_id, name, amount_crc, funded_by, note, repeat)`: adds an expense; with
  `repeat` ("Repetir cada mes") it also creates the base expense in the same split and links it, in one
  transaction.
- `apply_base_expense_change(base_id, p_from default null)` + trigger `t80_propagate`: editing a base
  expense's name or default amount updates linked, non-deleted expenses in open months with
  `period_start >= p_from` (default: first day of today's month in America/Costa_Rica).
  Never touches past or closed months, `actual_amount_crc` or `paid_at`. The propagated updates
  are audited under the editing user. **Skips, in each month, expenses that are already paid
  (`paid_at` not null) or were edited by hand** (`base_synced = false`).
  *How "edited by hand" is known*: `expenses.base_synced` is maintained by the BEFORE trigger
  `t15_base_synced` (security definer, so it always sees the base row; client values are ignored).
  On insert and whenever `name`, `amount_crc` or `base_expense_id` change, it is set to
  "name and planned amount equal the base expense's current name and default amount". Copies made by
  `create_month_from_base` start synced; a propagated update copies the already-updated base so it
  stays synced; a hand edit that makes either field differ clears it; editing back to exactly the base
  values sets it again. Ad-hoc expenses (no base) are never synced.
  *Why a stored flag rather than comparing with the previous base values inside the propagation
  trigger*: the stateless comparison only knows the base value just before *this* edit, so a month
  that missed an earlier propagation (closed or paid at the time) would later look hand-edited, and a
  manual `apply_base_expense_change` call has no previous values at all. The flag records the fact at
  the moment of the hand edit, is visible to the UI (e.g. to mark "editado a mano"), and is cheap to
  query. It is not affected by notes, paid or other columns.
  *Why a trigger*: the rule must always hold, so it should not depend on the frontend remembering
  to call a function; it runs in the same transaction as the base edit. The function stays callable
  for a manual re-sync (e.g. with the trigger disabled for an admin backfill).

## Live updates

Migration `20261201000900_realtime.sql` adds `public.changes` to the `supabase_realtime` publication
when that publication exists (Supabase), and is a no-op elsewhere. Every write lands in `changes`, so
the app subscribes to inserts there (RLS applies to realtime) and refetches.

## Undo (`undo_change`) and history (`change_history`, `month_history`)

- `undo_change(p_change_id bigint) returns bigint` (security invoker: RLS, privileges and the
  closed-month guards apply; undoing anything in a closed month is rejected until it is reopened).
  The revert is a normal write, so the audit trigger records it, with `changes.undo_of = p_change_id`
  (passed through the transaction-local setting `budget.undo_of`, cleared before returning). Returns
  the id of that new `changes` row.
  - `updated`: writes back the `before` values of **only the fields that change modified**, and
    **refuses** (`serialization_failure`, message names the fields) when any of those fields has been
    changed again since (current value ≠ that change's `after`), because that would clobber a newer
    edit. Fields changed by other changes are kept. Bookkeeping/derived columns are never written
    back: `id`, `created_at`, `created_by`, `updated_at`, `closed_by` (stamped by the close guard),
    `base_synced` (trigger). Undoing a close reopens; undoing a reopen closes again.
    Values are compared after re-serialising the recorded JSON in the current session, so timestamps
    compare equal whatever the session time zone.
  - `deleted` → restores (`deleted_at = null`); `restored` → soft-deletes again; `created` →
    soft-deletes (`expenses`, `extra_income`) or deactivates (`base_expenses`, `active = false`).
    Each refuses if the row is already in the target state, so the same delete is not undone twice.
  - Not supported (raises `feature_not_supported`): `created`/`deleted` of `months` and `pay_periods`
    (a month is not removed by undo; they cannot be deleted through the API anyway).
  - Undo of an undo is a redo.
- `change_history` (view, security invoker): one row per change with `row_name` (name / label /
  "Pago 30", from the recorded JSON so it survives renames and deletes), `fields` = only the changed
  fields as `[{field, before, after}]` (jsonb values; bookkeeping columns left out; for `created`,
  every non-null field with `before = null`), `changed_by_name`, `changed_at`, `undo_of`, `undone_by`.
- `month_history(p_month_id)`: those rows for one month, newest first (`changed_at desc, id desc`).
  Base expense edits have `month_id = null` and appear only in `change_history`; the expense updates
  they propagate appear in each affected month.

## Phase 3/4 additions (migration `20261203000100_history_tx_and_base_tools.sql`)

- `changes.tx_id` (default `txid_current()`; null for rows recorded before): everything one operation
  writes shares it. `change_history` adds `tx_id`, `base_change_id` (for an expense `updated` in the same
  transaction as an `updated` of its base expense: that base change's id), `row_amount_crc` and
  `row_pay_period_id` (from the recorded row, so a deleted row still shows its amount and split).
- `update_base_expense(id, name, default_amount_crc, period_slot, note)`: one update (the propagation
  trigger runs as always) and returns `(month_id, label, period_start, updated_count)` for the expenses
  that transaction updated.
- `base_expense_impact(base_id, p_from default null)`: linked non-deleted expenses in the current and later
  months with `status` = `follows` | `paid` | `hand_edited` | `closed` (same rules as the propagation).
- `make_expense_repeat(expense_id)`: "Repetir cada mes" on an existing expense: creates the base expense
  (name, planned amount, split) and links the expense, in one transaction. Refused when the month is
  closed, the expense is deleted, or it already has a base expense.
- `month_comparison_preview(period_start, exclude_base_ids)`: `month_comparison` for a month that does
  not exist yet (active base expenses minus exclusions vs the month before `period_start`).

## Groceries ("Súper", migration `20261204000100_groceries.sql`)

- `grocery_items`: the usual list. `unit_price_crc` is the estimated price of one unit; `price_crc` is the
  whole line, derived (see "Unit price" below); `active = false` removes.
- `grocery_trips`: a shopping list (called a trip until `20261222000100`; see "Shopping lists" below). `paid_crc` and
  `expense_id` are set when it is finished and noted. A finished one and its lines cannot change.
- `grocery_trip_items`: the lines of a list. `checked_by` is stamped by trigger from `auth.uid()`.
  `item_id` null = added for this trip only. `removed_at` takes a line off the trip.
- Totals: `grocery_trip_summary` and `grocery_list_summary` (previous app; now `grocery_lists`, `grocery_lists_summary`).
- `grocery_finish_trip(trip, paid, expense)` (previous app; now `grocery_finish_list`): with an expense, sets `paid_at` (if not paid) and
  `actual_amount_crc = paid` on it, an ordinary audited write refused in a closed month; then closes the trip.
- Notes (migration `20261205000100_grocery_notes.sql`): `note` on a product (copied into the trip with the
  quantity and price, then changeable for that trip only) and on a trip (each trip its own; frozen with it).
  The trip's `note` is **deprecated** since `20261208000100_notes.sql`: a trip's notes are rows of `notes`
  (product notes are unchanged).
- Unit price (migration `20261214000100_grocery_unit_price.sql`): `unit_price_crc` on `grocery_items` and
  `grocery_trip_items`. `grocery_quantity_units(quantity)` says how many units a quantity means: a quantity
  that is just a number ("4", "1,5") is that many; anything else ("3l", "2 kg", nothing) is 1. The trigger
  `t10_price` sets `price_crc = round(units x unit_price_crc)` when a row is inserted or its quantity or unit
  price changes, so the totals (which sum `price_crc`) need no change. A write that only gives `price_crc`
  keeps it and works the unit price back; rows from before the migration were converted that way (same line
  price). The app writes only the unit price. `grocery_add_to_trip` takes `p_unit_price_crc`.
- History (migration `20261214000200_grocery_history.sql`): `grocery_trip_history`, one row per finished trip
  (totals, who finished it, what was paid, the expense it was noted on). The lines of a past trip are read
  from `grocery_trip_list`.
- Access: household members only (RLS), no deletes. Not written to `changes`, on purpose.

### Shopping lists (migration `20261222000100_grocery_lists.sql`)

A list **is** the existing `grocery_trips` row; the audit gave no reason to replace the table, and keeping it keeps
every line, note, amount and link to an expense in place (and the previous app working). The code and the database still
say "trip" where they did; the screens never do.

- New columns: `name` (trimmed, 1 to 60 characters; without one a trigger names it "Compra del 22 dic", the day in
  Costa Rica, with " (2)" when taken), `pay_period_id` (nullable), `started_from` (`empty`, `usual`, `copy`, or `visit` =
  made by the previous app when opened), `deleted_at` / `deleted_by`. The one-open-trip index is gone.
- **Rules** (triggers): finished = frozen, as before. Deleted = only restoring is accepted; its lines and notes are frozen
  too; a finished list cannot be deleted; no physical delete. Attaching (or changing) is refused unless the split's month
  is open.
- **Decisions about the month**: only existing splits of **open** months can be chosen (`grocery_pay_period_choices`); a
  month that does not exist yet cannot, and the list waits as "Sin asignar". When the month of a list is closed the list
  stays attached, readable and usable, can be moved out, and can be finished **without noting**; noting there is refused.
- **Money**: a list's estimate is in no total of the month. It enters the budget only when it is finished and noted on
  an expense, an ordinary audited write.
- Reads: `grocery_lists` (one row per list: state, split, month, progress, totals, `unpriced_count` = lines without a
  price, which the totals leave out, noted expense, `list_position`), `grocery_lists_summary` (counts, and the usual list
  at a glance), `month_grocery_lists(month)`, `grocery_known_products` / `grocery_suggestions(list, text)` (usual products
  and those of earlier lists, accents and capitals ignored, without what is already on the list),
  `grocery_finish_targets(list, paid)` (below), `expense_grocery_lists(expense)`, `expense_grocery_notes`.
- `grocery_create_list(name, split, from, copy_of)`; `grocery_add_to_list(list, name, ...)`: only a name brings the
  quantity, price and note it is known by; a product already on the list is refused.
- `grocery_finish_list(list, paid, expense | new name + split)`, one transaction. Unpaid expense: paid, real amount = paid.
  Expense already paid, by other lists or by hand: the amount is **added** to its real amount (to the plan, when it was
  paid without typing one). Nothing is ever replaced. New expense: created paid, plan = real = paid, so "Quedarían" goes down by it.
- **Several lists on one expense.** `grocery_finish_targets` offers every expense of the list's own split, paid or not
  (elsewhere, the ones not paid yet or that carry lists), with `noted_crc` (what it carries), `result_crc` (with this list)
  and `over_crc` (over the plan: a warning, never a refusal).
  - *The link*: a finished list keeps `expense_id`, its contribution `paid_crc`, and `expense_change_id`, the history row of
    the change that noted it (stamped by the trigger, also when the previous app finishes; filled in for trips noted before).
  - *Undo*: noting is an ordinary change of the expense, so "Deshacer" works under the usual rules (the newest first).
    `change_is_undone(id)` then says the note no longer stands: the list is no longer behind that expense and says so
    (`note_undone`); undoing the undo brings it back. The same when the expense is deleted / restored.
  - *Hand edits*: always `real = sum of its lists + the rest` (`expense_grocery_notes`: `lists_crc`, `hand_crc`). A real amount
    typed by hand is respected as it is and the lists are not touched: the difference shows as "Puesto a mano", or "Ajuste
    a mano" when it is negative. The next list adds on top of the amount typed. An unpaid expense has no real amount,
    so there is nothing to split; paid again without an amount, it counts as the plan and the rest absorbs the difference.
- **Existing data**: every trip gets a name from the day it finished (or started, while open) and nothing else changes:
  not `updated_at`, not a line, not a row in `changes`. The file can be run twice.
- **What the previous app sees after the migration** (rollout: migration first): the same trip on its screen, and the
  same ticking, adding, finishing, history and notes. `grocery_current_trip()` returns the open list that has been open the
  **longest** (so lists made in the new app do not take its place) and, with none open, still starts one from the usual
  list. It fills only a list it started itself: one started empty stays empty. It does not see the other lists, names or
  splits. A phone that has not taken the new version yet can still open a list by itself; it appears in the new app as
  an ordinary open list.

Tests: `supabase/tests/grocery-lists.test.mjs` (11); `groceries.test.mjs`, unchanged, is the previous app's calls.

### Supermarkets (migration `20261229000100_grocery_stores.sql`)

Where each product is bought, so a list can be read (and added up) one supermarket at a time.

- `grocery_stores`: `name` (unique, case and spaces ignored), `color` (a key of the app's palette: blue, amber, rose,
  green, violet), `active`, `sort_order`. Seeded with PriceSmart (blue), Maxi Palí (amber) and Más x Menos (rose). The
  household can read, add and change them in the app (Súper › La lista de siempre › Supermercados); nobody deletes one
  (`active = false` hides it from the drop-down; products and lists that have it keep it).
- `grocery_items.store_id` (the usual list: where it is bought "from now on") and `grocery_trip_items.store_id` (a line
  of a list). Both optional; no supermarket is a valid answer.
- A list takes the supermarkets when it is made: `grocery_create_list` copies them from the usual list or from the list
  it copies. `grocery_add_to_list(…, p_store_id, p_use_known_store)` takes one; without it the product comes with the
  supermarket it is known by (`grocery_known_products.store_id`), whatever quantity or price was given;
  `p_use_known_store = false` makes `p_store_id` the answer, null included (migration
  `20261229000300_grocery_known_store.sql`). `grocery_suggestions` says each product's `store_id`, and `is_exact` for the
  one written, first.
- Changing a usual product's supermarket reaches the lines of **open** lists that still had the old one (trigger
  `grocery_items_store_follow`). A line moved by hand on one list stays; finished and deleted lists never change.
- Read: `grocery_list_items` (usual products with `store_name`, `store_color`), `grocery_trip_list` (the same three
  columns added at the end), `grocery_list_by_store` and `grocery_trip_by_store` (per supermarket: lines, in the cart,
  estimate, estimate of the cart, left to buy; `store_id` null = lines without a supermarket). Their sums equal
  `grocery_lists_summary.usual_total` and the totals of `grocery_lists`.
- **Paid per supermarket** (migration `20261229000200_grocery_store_payments.sql`): `grocery_trip_store_payments`
  (list, supermarket or null, `paid_crc`), written only by `grocery_finish_list(…, p_paid_by_store)`, a JSON array of
  `{"store_id", "paid_crc"}`. The list's `paid_crc` is their sum (a total given as well must agree); a supermarket must
  have products on the list; rows are never changed or deleted, and a finished list takes no more.
  `grocery_trip_by_store.paid_crc` (null = not written) and `grocery_store_spending` (calendar month in Costa Rica,
  supermarket: lists, paid, estimate of what was bought) read it. A list finished with one total and several
  supermarkets is in neither.
- The previous app keeps working: `grocery_add_to_list` with its six arguments and `grocery_finish_list` with its five
  resolve to the new functions, and the
  columns it reads are unchanged.

## Notes (migration `20261208000100_notes.sql`)

Each note is its own row, shown as a paper note on the Mes board or the Súper board.

- `notes`: `month_id` **or** `grocery_trip_id` (CHECK `notes_one_scope`: exactly one), `body` (trimmed of spaces
  and line breaks by trigger; CHECK `notes_body_length`: not blank, at most 500 characters), `color`
  (CHECK: `yellow`, `blue`, `green`, `pink`, `peach`; the app names them Amarillo, Celeste, Verde, Rosado,
  Durazno), `done_at` ("lista"), `sort_order` (set on insert: the top of its board), `deleted_at` (soft
  delete only), `imported_from` (only on notes made from the old text boxes), `created_by` / `updated_by`
  (stamped from `auth.uid()`; client values ignored; `updated_by` moves only when something else changed),
  `created_at` / `updated_at`.
- **Default colour per person**: the column default is `note_default_color()`: the household members ranked by
  `profiles.created_at`, then name, take yellow, blue, … So the first member (David) writes yellow and the second
  (Pau) blue unless they pick another colour.
- **Rules** (triggers `t10_fill`, `t20_guard`, `t30_no_hard_delete`, `t40_stamp`, `t90_audit`):
  - a note cannot move to another month or trip;
  - `done_at` is stamped by the database (`now()`), a client time is ignored; marking an already "lista" note keeps
    its time;
  - month notes follow the **closed-month lock** (insert / update / delete refused while the month is closed,
    including undo); trip notes follow the **finished-trip freeze** (the rule `grocery_trips` and
    `grocery_trip_items` follow): refused once the trip is finished;
  - physical DELETE is refused (no privilege for app roles; the trigger stops the owner too);
  - RLS: household members select / insert / update, like the budget tables; nobody else sees anything.
- **History**: every create / edit / lista / reabrir / delete / restore is a `changes` row with who and when.
  Month notes have `changes.month_id` = their month, so they appear in that month's Historial. Trip notes have
  `changes.month_id` = null (like base expenses): they are recorded and undoable, shown in each note's own
  history, but not in a month's Historial (grocery changes stay out of the budget's history, as decided for Súper).
  `change_history.row_name` for a note is `note_excerpt(body)` (first 40 characters on one line, "…");
  `updated_by`, `grocery_trip_id` and `imported_from` are bookkeeping and never listed in `fields`.
- **Undo**: `undo_change` (redefined here, same behaviour otherwise) supports notes: an update writes back its
  fields (`updated_by` is never written back nor compared), `created` soft-deletes, `deleted` ⇄ `restored`.
- **Reads** (security invoker): `note_list` (every note, deleted ones too, with `created_by_name`,
  `updated_by_name`, `done_by_name` = who last marked it "lista", from its history, and `locked` = month closed or
  trip finished); `month_notes(month)` / `trip_notes(trip)` (the board; since `20261208000200`, see below);
  `note_board_info(month, trip)` (`open_count`, `done_count`, `deleted_count`, `locked`, `default_color` for the
  signed-in person); `note_history(note)`. Month `Eliminados (n)` counts deleted notes too.
- **Realtime**: nothing new; note changes land in `changes`, which is already published.

### The old text boxes (`months.note`, `grocery_trips.note`): deprecated

Both columns stay (nothing is dropped) but the app no longer writes them (column comments say so).
`import_legacy_notes()` (owner only; run once by the migration, safe to run again) makes one note from every
non-empty old text, or several for a text over 500 characters (cut at a space after the 300th character, in
order). Decisions:

- **Author**: for a month, whoever made the **last recorded change of `months.note`** (from `changes`), else the
  month's creator. For a trip, the trip's creator (whoever started it): trips are not in `changes`, so nothing
  more precise exists. The note's colour is that author's default colour.
- **Time** (`created_at` = `updated_at`): the time of that last recorded change of the note when there is one (more
  precise than the month's `updated_at`, which also moves when the month is closed or its rate changes), else the
  parent's `updated_at` (months and trips alike).
- **No history noise**: the import switches the `notes` triggers off for its own insert (same transaction; they are
  on again before it ends), so no "Nota agregada" by nobody appears in the Historial, and notes of closed months
  and finished trips are brought over too. A migrated note's own history is empty; the editor says it came from
  the old notes.
- **Idempotent**: a piece is skipped when a note imported from the same box of the same month / trip with the same
  text already exists (deleted or not). Running it again after the new app is live picks up a text typed in the old
  app in the meantime as one more note, and never brings back an imported note that was deleted.

Tests: `supabase/tests/notes.test.mjs` (6), including the import on a database built with every earlier migration.

### Board order and a quieter history (migration `20261208000200_notes_quieter.sql`)

Added after a design review; the first notes migration is left as it was (history stays linear). Writes no data.

- **`note_board_list`** (view, security invoker): every note not deleted, as `note_list`, plus `board_position`
  (1, 2, … per board: open notes first, newest first by `sort_order`; then the "lista" notes, the most recently
  done first), `board_done_count` and `folded` (a "lista" note on a board with **more than two** "lista" notes: the
  app shows it behind "Ver listas (n)", n = `note_board_info.done_count`). `month_notes(month)` /
  `trip_notes(trip)` now return these rows ordered by `board_position` (dropped and created again: their return
  type changed; same names, same parameters, same grants). The app neither sorts nor counts notes.
- **`change_history.in_overview`** (new last column; `month_history` and `note_history` return it too): `false`
  only for a note change whose only changed field is `color` (an undo of one included). The Historial's "Todo"
  (and Agregados / Cambios / Eliminados) list `in_overview` entries; "Notas" lists every note change; the note's
  own history lists everything. "Historial del mes" (n cambios, último …) counts `in_overview` entries.

Tests: `supabase/tests/notes-quieter.test.mjs` (4), including the migration applied on a database that already has
notes.

## Assistant (migration `20261216000100_assistant.sql`)

- `assistant_conversations`: one row per conversation, owned by one person (`owner_id`, forced to the caller).
  `messages` is the Claude API message list exactly as sent (append-only in practice), `descriptions` the Spanish
  text of each proposed change by tool-call id. `assistant_current_conversation()` returns the caller's open one
  (creating it), `assistant_new_conversation()` closes it and starts another. RLS: the owner only.
- `assistant_memory`: facts the assistant saved about how the household manages money (1 to 500 characters),
  shared by the household; forgetting sets `deleted_at`.
- `assistant_usage`: one row per model request (model, tokens, estimated `cost_usd`), inserted by the Edge
  Function as the caller. Select and insert only.
- `assistant_settings`: a single row: `monthly_cap_usd` (default 15, 0 to 500) and `auto_apply` (default false).
- `assistant_status` (view): the settings plus `spent_usd`, the sum of this month's usage (America/Costa_Rica).
  The function refuses a request once `spent_usd >= monthly_cap_usd`.
- None of these are audited into `changes`: what the assistant changes in the budget is audited as the person
  who approved it, through the same tables as a change made by hand.
- The limit is enforced by the function, not by the database: a household member could insert no usage rows or
  raise the limit in the app. It protects against a runaway bill, not against the two owners.

## Deviations from the spec

- Added `created_by`, `created_at`, `updated_at` to `pay_periods` (consistency, audit).
- `apply_base_expense_change` has an extra optional `p_from date` (testability, backfills).
- `base_expenses` FK from expenses is `on delete restrict` (history keeps its link).
- `changes.month_id` has no FK to `months`, on purpose: history must outlive the rows.
- A closed month rejects *every* update except reopening, including no-op updates.
- Added `expenses.base_synced` and `changes.undo_of` (migrations `20261201000200`, `20261201000500`).
- `notes.imported_from` (not in the notes request): marks the notes made from the old text boxes, so the import
  is idempotent and the editor can say where the note came from. `note_list.done_by_name` (derived from history)
  so a "lista" note names who marked it.
- The test harness allowlists its two test emails before creating the test users (test data only).
- Test stub `auth.uid()` uses `nullif(..., '')` because an unset GUC reads as `''` after a
  transaction, which would not cast to uuid. Supabase's real `auth.uid()` does the same.

## Open questions for the product owner

1. "Current month" for base-expense propagation is the calendar month in Costa Rica. Diciembre's
   first payment is on 30 Nov, so on 30 Nov a still-open Noviembre also counts as current, and on
   31 Dec an open Diciembre still gets updated. Should "current" be the earliest open month instead?
2. ~~Should hand-edited or paid ones be skipped?~~ Decided: skipped (see propagation).
3. Deactivating a base expense or changing its slot is not propagated to existing months.
4. Extra income is attributed by `month_id`, not by `received_on`. `used` counts planned extra-funded
   expenses even before they are paid. OK?
5. ~~Should `remaining` switch to the actual rate?~~ Decided: yes, once `actual_rate` is set.
6. ~~Enforce "actual only when paid"?~~ Decided: enforced; unmarking paid clears it (recorded).
7. `month_comparison` does not match a base-linked expense with an ad-hoc one of the same name,
   and does not report name-only changes. With no previous month everything is `added`.
8. ~~No undo function yet.~~ Done: `undo_change`.
9. ~~Allowlist?~~ Done: `allowed_emails` (empty until the owner adds the two emails).

## Test coverage and limits

Tests run the real migrations on PGlite (Postgres in WASM) with stubs for `auth.users`, `auth.uid()`
and the `anon`/`authenticated` roles. PGlite supports `SET ROLE`, so RLS and privileges are tested
for real. Not verified here: Supabase's own default grants, the real `auth` schema, and running the
migrations with the Supabase CLI (no Docker or Supabase login in this environment). Run
`supabase db reset` locally once before the first deploy.
