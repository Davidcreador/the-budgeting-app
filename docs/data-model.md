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
- `pay_periods`: the two expense splits of a month, `slot` 30 or 15, one each per month.
- `base_expenses`: the template copied into new months. Deactivate with `active = false`.
- `expenses`: a month's expenses in a split. Planned `amount_crc`; real `actual_amount_crc` only
  while paid (never overwrites planned); `funded_by` salary or extra; optional link to a base expense;
  `base_synced` (trigger-maintained, see propagation); soft delete.
- `extra_income`: income outside the salary for a month; soft delete.
- `changes`: append-only history of every insert/update/delete on the five budgeting tables.
  `undo_of` links a change made by `undo_change` to the change it undid.
- `allowed_emails`: the email allowlist (second lock behind invite-only sign-up). Not reachable
  through the API at all.

All tables also have `created_at`/`updated_at` and, where it makes sense, `created_by`.

## Rules enforced in the database

- **Audit**: trigger `t90_audit` on months, pay_periods, expenses, extra_income, base_expenses writes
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

- `grocery_items`: the usual list. `price_crc` is an estimate for the whole line; `active = false` removes.
- `grocery_trips`: a shopping trip; a partial unique index allows one open trip. `paid_crc` and `expense_id`
  are set when it is finished and noted. A finished trip and its lines cannot change.
- `grocery_trip_items`: the checklist, copied from the active usual list by `grocery_current_trip()` when the
  trip starts (or when an open trip is still empty). `checked_by` is stamped by trigger from `auth.uid()`.
  `item_id` null = added for this trip only. `removed_at` takes a line off the trip.
- Totals: `grocery_trip_summary` (count, in cart, estimated total, left) and `grocery_list_summary`.
- `grocery_finish_trip(trip, paid, expense)`: with an expense, sets `paid_at` (if not paid) and
  `actual_amount_crc = paid` on it, an ordinary audited write refused in a closed month; then closes the trip.
- Notes (migration `20261205000100_grocery_notes.sql`): `note` on a product (copied into the trip with the
  quantity and price, then changeable for that trip only) and on a trip (each trip its own; frozen with it).
- Access: household members only (RLS), no deletes. Not written to `changes`, on purpose.

## Deviations from the spec

- Added `created_by`, `created_at`, `updated_at` to `pay_periods` (consistency, audit).
- `apply_base_expense_change` has an extra optional `p_from date` (testability, backfills).
- `base_expenses` FK from expenses is `on delete restrict` (history keeps its link).
- `changes.month_id` has no FK to `months`, on purpose: history must outlive the rows.
- A closed month rejects *every* update except reopening, including no-op updates.
- Added `expenses.base_synced` and `changes.undo_of` (migrations `20261201000200`, `20261201000500`).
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
