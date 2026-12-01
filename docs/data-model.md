# Data model

Supabase Postgres. Migrations in `supabase/migrations/`, seed in `supabase/seed.sql`,
tests in `supabase/tests/` (`npm test`, runs on PGlite, no Docker needed).
Colones are whole numbers (`bigint`); USD and rates are `numeric`. Ids are `gen_random_uuid()`.

## Tables

- `profiles`: one row per household member (id = `auth.users.id`, name). Created by a trigger
  on `auth.users` at first sign-in; name from `raw_user_meta_data.name`/`full_name`, else the email local part.
- `months`: a budget month. `period_start` is the first day of the month (unique). Salary in USD,
  planned BAC compra rate, optional actual rate, informational `subs_usd`, close stamp.
- `pay_periods`: the two expense splits of a month, `slot` 30 or 15, one each per month.
- `base_expenses`: the template copied into new months. Deactivate with `active = false`.
- `expenses`: a month's expenses in a split. Planned `amount_crc`; real `actual_amount_crc` when
  paid (never overwrites planned); `funded_by` salary or extra; optional link to a base expense; soft delete.
- `extra_income`: income outside the salary for a month; soft delete.
- `changes`: append-only history of every insert/update/delete on the five budgeting tables.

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
- **Access (RLS on every table)**: an authenticated user with a `profiles` row can select, insert
  and update all budgeting tables (shared household budget). Everyone else (no profile, anon) gets
  nothing. Profiles: members read all, each updates only their own `name`.
- **Sign-up must be invite-only** (Supabase Auth settings, not SQL): every auth user gets a profile
  and therefore full access. Disable public sign-ups and invite only David's and Pau's emails.

## Calculations (views/functions, security invoker, nothing stored)

- `month_summary`: `salary_crc_planned = round(salary_usd * exchange_rate)`;
  `salary_crc_actual = round(salary_usd * actual_rate)` (null until set);
  `total_expenses_salary` = planned amounts of non-deleted salary-funded expenses;
  `remaining` ("Quedarían") = planned salary − that total. Extra income and extra-funded expenses never enter it.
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
- `apply_base_expense_change(base_id, p_from default null)` + trigger `t80_propagate`: editing a base
  expense's name or default amount updates linked, non-deleted expenses in open months with
  `period_start >= p_from` (default: first day of today's month in America/Costa_Rica).
  Never touches past or closed months, `actual_amount_crc` or `paid_at`. The propagated updates
  are audited under the editing user.
  *Why a trigger*: the rule must always hold, so it should not depend on the frontend remembering
  to call a function; it runs in the same transaction as the base edit. The function stays callable
  for a manual re-sync (e.g. with the trigger disabled for an admin backfill).

## Deviations from the spec

- Added `created_by`, `created_at`, `updated_at` to `pay_periods` (consistency, audit).
- `apply_base_expense_change` has an extra optional `p_from date` (testability, backfills).
- `base_expenses` FK from expenses is `on delete restrict` (history keeps its link).
- `changes.month_id` has no FK to `months`, on purpose: history must outlive the rows.
- A closed month rejects *every* update except reopening, including no-op updates.
- Test stub `auth.uid()` uses `nullif(..., '')` because an unset GUC reads as `''` after a
  transaction, which would not cast to uuid. Supabase's real `auth.uid()` does the same.

## Open questions for the product owner

1. "Current month" for base-expense propagation is the calendar month in Costa Rica. Diciembre's
   first payment is on 30 Nov, so on 30 Nov a still-open Noviembre also counts as current, and on
   31 Dec an open Diciembre still gets updated. Should "current" be the earliest open month instead?
2. Propagation overwrites a month's planned amount even if it was edited by hand in that month,
   and also for already-paid expenses (actual amount kept). Should hand-edited or paid ones be skipped?
3. Deactivating a base expense or changing its slot is not propagated to existing months.
4. Extra income is attributed by `month_id`, not by `received_on`. `used` counts planned extra-funded
   expenses even before they are paid. OK?
5. `remaining` uses the planned rate; `salary_crc_actual` is shown separately. Should `remaining`
   switch to the actual rate once it is known?
6. `actual_amount_crc` is allowed without `paid_at`. Enforce "actual only when paid"?
7. `month_comparison` does not match a base-linked expense with an ad-hoc one of the same name,
   and does not report name-only changes. With no previous month everything is `added`.
8. The README promises undo. Soft delete/restore exists, and `changes.before` holds what is needed
   for a general undo, but there is no undo function yet.
9. Hardening option: an allowlist table of emails checked in the profile trigger, as a second line
   behind invite-only sign-up.

## Test coverage and limits

Tests run the real migrations on PGlite (Postgres in WASM) with stubs for `auth.users`, `auth.uid()`
and the `anon`/`authenticated` roles. PGlite supports `SET ROLE`, so RLS and privileges are tested
for real. Not verified here: Supabase's own default grants, the real `auth` schema, and running the
migrations with the Supabase CLI (no Docker or Supabase login in this environment). Run
`supabase db reset` locally once before the first deploy.
