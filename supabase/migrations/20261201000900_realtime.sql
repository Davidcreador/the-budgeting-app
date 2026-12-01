-- Live updates: the app listens to inserts into public.changes through Supabase Realtime
-- (postgres_changes, which applies the caller's RLS: members only). Every write to the
-- budget lands in `changes`, so this one table is enough to refresh the other device.
-- The publication exists only on Supabase; elsewhere (PGlite tests, LocalBackend) this
-- is a no-op. Idempotent.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'changes') then
    alter publication supabase_realtime add table public.changes;
  end if;
end;
$$;
