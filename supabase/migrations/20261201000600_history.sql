-- History as the "Historial" screen reads it.
--
-- change_history: one row per `changes` row, with
--   row_name  display name of the row AT THE TIME of the change (name / label / "Pago 30"),
--             taken from the recorded JSON so it survives later renames and deletes
--   fields    only the fields that changed, as [{"field", "before", "after"}, ...]
--             (jsonb values; for 'created' every non-null field with before = null).
--             Bookkeeping columns are left out: id, month_id, created_at, created_by,
--             updated_at, base_synced.
--   changed_by_name  the author's profile name
--   undo_of          the change this one undid, if it was a "Deshacer"/"Restaurar"
--   undone_by        the latest later change that undid this one, if any
-- security_invoker: the caller's RLS on changes and profiles applies.
--
-- month_history(p_month_id): the same rows for one month, newest first.

create view public.change_history with (security_invoker = true) as
select
  c.id,
  c.month_id,
  c.table_name,
  c.action,
  c.row_id,
  coalesce(
    r ->> 'name',
    r ->> 'label',
    case when c.table_name = 'pay_periods' then 'Pago ' || (r ->> 'slot') end
  )                                      as row_name,
  coalesce((
    select jsonb_agg(jsonb_build_object(
             'field', k,
             'before', c.before -> k,
             'after', c.after -> k) order by k)
    from (
      select k from jsonb_object_keys(coalesce(c.after, c.before)) k
    ) keys
    where k not in ('id', 'month_id', 'created_at', 'created_by', 'updated_at', 'base_synced')
      and (c.before -> k) is distinct from (c.after -> k)
      and not (c.before is null and jsonb_typeof(c.after -> k) = 'null')
  ), '[]'::jsonb)                        as fields,
  c.changed_by,
  p.name                                 as changed_by_name,
  c.changed_at,
  c.undo_of,
  (select max(u.id) from public.changes u where u.undo_of = c.id) as undone_by
from public.changes c
cross join lateral (select coalesce(c.after, c.before) as r) rr
left join public.profiles p on p.id = c.changed_by;

revoke all on public.change_history from public, anon, authenticated;
grant select on public.change_history to authenticated;

create function public.month_history(p_month_id uuid)
returns setof public.change_history
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.change_history
  where month_id = p_month_id
  order by changed_at desc, id desc;
$$;

revoke execute on function public.month_history(uuid) from public, anon, authenticated;
grant execute on function public.month_history(uuid) to authenticated;
