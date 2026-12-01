-- Email allowlist: a second lock behind invite-only sign-up.
--
-- A profile (= household membership = access to the budget) is created for a new
-- auth user only when their email is in allowed_emails (compared case-insensitively).
-- Any other auth user can exist in auth.users but sees and changes nothing (RLS).
--
-- Nobody can read or write this table through the API roles: no privileges for
-- anon/authenticated, RLS on with no policies. Only the owner (SQL editor / migrations)
-- manages it. The table ships EMPTY; see supabase/seed.sql and docs/data-model.md for
-- the one statement the owner runs with the two real emails.

create table public.allowed_emails (
  email text primary key check (email like '%_@_%'),
  name  text        -- optional display name for the profile; wins over auth metadata
);
-- One entry per address whatever its case.
create unique index allowed_emails_lower_idx on public.allowed_emails (lower(btrim(email)));

revoke all on public.allowed_emails from public, anon, authenticated;
alter table public.allowed_emails enable row level security;

create or replace function public.handle_new_auth_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed public.allowed_emails;
begin
  select * into v_allowed
  from public.allowed_emails a
  where lower(btrim(a.email)) = lower(btrim(coalesce(new.email, '')));

  if not found then
    return new;          -- not on the allowlist: no profile, so no access
  end if;

  insert into public.profiles (id, name)
  values (
    new.id,
    coalesce(
      nullif(btrim(v_allowed.name), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'Usuario'))
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function public.handle_new_auth_user() from public, anon, authenticated;
