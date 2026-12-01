-- Access control.
--
-- IMPORTANT (Supabase dashboard, not expressible in SQL): sign-ups must be restricted
-- to David's and Pau's emails. In Authentication settings disable "Allow new users to
-- sign up" and invite the two users (invite-only). Every auth user gets a profile row
-- (trigger below) and every profile is a household member, so an open sign-up would
-- give a stranger full access to the budget.

-- ---------------------------------------------------------------------------
-- Profile row on first sign-in (the auth.users row is created at the first magic link).
-- ---------------------------------------------------------------------------
create function public.handle_new_auth_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, name)
  values (
    new.id,
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'Usuario'))
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ---------------------------------------------------------------------------
-- Household membership = having a profile row.
-- SECURITY DEFINER so policies on profiles itself do not recurse.
-- ---------------------------------------------------------------------------
create function public.is_household_member() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

-- ---------------------------------------------------------------------------
-- Privileges. Supabase grants ALL on new public tables to anon/authenticated by
-- default, so revoke first and grant only what the app needs. No role gets DELETE:
-- expenses/extra_income are soft-deleted, base_expenses are deactivated.
-- ---------------------------------------------------------------------------
revoke all on public.profiles, public.months, public.pay_periods, public.base_expenses,
              public.expenses, public.extra_income, public.changes
  from public, anon, authenticated;

grant select on public.profiles to authenticated;
grant update (name) on public.profiles to authenticated;   -- id is not editable

grant select, insert, update on public.months, public.pay_periods, public.base_expenses,
                                public.expenses, public.extra_income
  to authenticated;

-- History is read-only for the app; rows are written by the SECURITY DEFINER audit trigger.
grant select on public.changes to authenticated;

-- Functions are executable by PUBLIC by default; trigger and helper functions should not be.
revoke execute on function public.tg_stamp(), public.tg_audit(), public.tg_changes_append_only(),
  public.tg_months_guard(), public.tg_guard_closed_month(), public.tg_no_hard_delete(),
  public.tg_expenses_fill_month(), public.handle_new_auth_user(), public.is_household_member()
  from public, anon, authenticated;
grant execute on function public.is_household_member() to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security: on for every table. Members can read and write the shared
-- budget; anyone without a profile row (or anon) gets nothing.
-- ---------------------------------------------------------------------------
alter table public.profiles      enable row level security;
alter table public.months        enable row level security;
alter table public.pay_periods   enable row level security;
alter table public.base_expenses enable row level security;
alter table public.expenses      enable row level security;
alter table public.extra_income  enable row level security;
alter table public.changes       enable row level security;

create policy profiles_select on public.profiles
  for select to authenticated using (public.is_household_member());
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy months_select on public.months
  for select to authenticated using (public.is_household_member());
create policy months_insert on public.months
  for insert to authenticated with check (public.is_household_member());
create policy months_update on public.months
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy pay_periods_select on public.pay_periods
  for select to authenticated using (public.is_household_member());
create policy pay_periods_insert on public.pay_periods
  for insert to authenticated with check (public.is_household_member());
create policy pay_periods_update on public.pay_periods
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy base_expenses_select on public.base_expenses
  for select to authenticated using (public.is_household_member());
create policy base_expenses_insert on public.base_expenses
  for insert to authenticated with check (public.is_household_member());
create policy base_expenses_update on public.base_expenses
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy expenses_select on public.expenses
  for select to authenticated using (public.is_household_member());
create policy expenses_insert on public.expenses
  for insert to authenticated with check (public.is_household_member());
create policy expenses_update on public.expenses
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy extra_income_select on public.extra_income
  for select to authenticated using (public.is_household_member());
create policy extra_income_insert on public.extra_income
  for insert to authenticated with check (public.is_household_member());
create policy extra_income_update on public.extra_income
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

-- changes: select only. No insert/update/delete policy exists, so even with a
-- privilege mistake app roles could not write to it directly.
create policy changes_select on public.changes
  for select to authenticated using (public.is_household_member());
