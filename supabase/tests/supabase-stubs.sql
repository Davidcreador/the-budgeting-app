-- Minimal stand-in for what Supabase provides before user migrations run:
-- the anon/authenticated roles, auth.users and auth.uid() reading the JWT subject.
-- Used by the PGlite database tests (harness.mjs) and by the app's LocalBackend.
-- Never part of the real migrations.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb
);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
