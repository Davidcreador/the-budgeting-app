-- Notes, quieter (follows 20261208000100_notes.sql; a design review of the paper notes).
--
-- 1. The board: open notes first (newest first, as before), then the "lista" (done) notes, the
--    most recently done first. When a board has more than two done notes they are folded
--    behind "Ver listas (n)" on the screen. Both the order and which notes fold are decided
--    here, not by the app: the new view note_board_list adds `board_position` (1, 2, … in the
--    board's order) and `folded` to note_list, and month_notes / trip_notes return it, ordered
--    by board_position. (Their return type changes, so they are dropped and created again.)
-- 2. The Historial: a change that only repaints a note (its colour, nothing else) is kept like
--    every change, but it is not news. change_history gains `in_overview` (false for those),
--    so the Historial's default "Todo" view can leave them out while the "Notas" filter and
--    the note's own history still show them. Every other change has in_overview = true.
--    CREATE OR REPLACE VIEW keeps every existing column in place and adds this one at the end;
--    month_history and note_history (setof change_history) carry it with no change.

-- ---------------------------------------------------------------------------
-- 1. Board order and folding.
-- ---------------------------------------------------------------------------

create view public.note_board_list with (security_invoker = true) as
select
  b.*,
  -- A done note on a board with more than two done notes: behind "Ver listas (n)".
  (b.done_at is not null and b.board_done_count > 2) as folded
from (
  select
    l.*,
    row_number() over (
      partition by l.month_id, l.grocery_trip_id
      order by (l.done_at is not null),                                   -- open first
               case when l.done_at is null then l.sort_order end desc,    -- open: newest first
               l.done_at desc,                                            -- done: last done first
               l.sort_order desc, l.created_at desc, l.id
    )::integer                                                            as board_position,
    count(*) filter (where l.done_at is not null)
      over (partition by l.month_id, l.grocery_trip_id)                   as board_done_count
  from public.note_list l
  where l.deleted_at is null
) b;

drop function public.month_notes(uuid);
drop function public.trip_notes(uuid);

-- The board of a month / of a trip: notes not deleted, open first, then done; see above.
create function public.month_notes(p_month_id uuid)
returns setof public.note_board_list
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.note_board_list
  where month_id = p_month_id
  order by board_position;
$$;

create function public.trip_notes(p_trip_id uuid)
returns setof public.note_board_list
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.note_board_list
  where grocery_trip_id = p_trip_id
  order by board_position;
$$;

revoke all on public.note_board_list from public, anon, authenticated;
grant select on public.note_board_list to authenticated;
revoke execute on function public.month_notes(uuid), public.trip_notes(uuid) from public, anon, authenticated;
grant execute on function public.month_notes(uuid), public.trip_notes(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. change_history.in_overview.
-- ---------------------------------------------------------------------------

-- As in 20261208000100_notes.sql, plus in_overview at the end.
create or replace view public.change_history with (security_invoker = true) as
select
  c.id,
  c.month_id,
  c.table_name,
  c.action,
  c.row_id,
  coalesce(
    r ->> 'name',
    r ->> 'label',
    case when c.table_name = 'pay_periods' then 'Pago ' || (r ->> 'slot') end,
    case when c.table_name = 'notes' then public.note_excerpt(r ->> 'body') end
  )                                      as row_name,
  coalesce((
    select jsonb_agg(jsonb_build_object(
             'field', k,
             'before', c.before -> k,
             'after', c.after -> k) order by k)
    from (
      select k from jsonb_object_keys(coalesce(c.after, c.before)) k
    ) keys
    where k not in ('id', 'month_id', 'created_at', 'created_by', 'updated_at', 'base_synced',
                    'updated_by', 'grocery_trip_id', 'imported_from')
      and (c.before -> k) is distinct from (c.after -> k)
      and not (c.before is null and jsonb_typeof(c.after -> k) = 'null')
  ), '[]'::jsonb)                        as fields,
  c.changed_by,
  p.name                                 as changed_by_name,
  c.changed_at,
  c.undo_of,
  (select max(u.id) from public.changes u where u.undo_of = c.id) as undone_by,
  c.tx_id,
  case when c.table_name = 'expenses' and c.action = 'updated' and c.tx_id is not null then (
    select min(b.id) from public.changes b
    where b.tx_id = c.tx_id and b.table_name = 'base_expenses' and b.action = 'updated'
      and b.row_id = coalesce((c.after ->> 'base_expense_id')::uuid, (c.before ->> 'base_expense_id')::uuid)
  ) end                                  as base_change_id,
  (r ->> 'amount_crc')::bigint           as row_amount_crc,
  (r ->> 'pay_period_id')::uuid          as row_pay_period_id,
  -- false only for a note whose colour, and nothing else, changed (an undo of one included).
  not (
    c.table_name = 'notes' and c.action = 'updated'
    and (c.before -> 'color') is distinct from (c.after -> 'color')
    and not exists (
      select 1 from jsonb_object_keys(c.after) k
      where k not in ('color', 'updated_at', 'updated_by')
        and (c.before -> k) is distinct from (c.after -> k)
    )
  )                                      as in_overview
from public.changes c
cross join lateral (select coalesce(c.after, c.before) as r) rr
left join public.profiles p on p.id = c.changed_by;

revoke all on public.change_history from public, anon, authenticated;
grant select on public.change_history to authenticated;
