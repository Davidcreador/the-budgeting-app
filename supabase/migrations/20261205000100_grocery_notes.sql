-- Notes in "Súper".
--
-- * grocery_trips.note: a free-text note for the trip ("pasar por la farmacia"). Each trip has
--   its own: a new trip starts with none, a finished trip keeps what was written.
-- * grocery_items.note and grocery_trip_items.note: a short note on a product ("la de tapa
--   azul"). The trip's copy is taken from the usual list when the trip starts, like the
--   quantity and the price, and can then be changed for that trip only.
--
-- Views gain the column at the end (CREATE OR REPLACE VIEW keeps the existing ones in place).
-- grocery_add_to_trip gains p_note: the old 4-argument function is dropped so that a call
-- without p_note has exactly one match (the new one, through its default).

alter table public.grocery_items      add column note text;
alter table public.grocery_trip_items add column note text;
alter table public.grocery_trips      add column note text;

create or replace view public.grocery_trip_summary with (security_invoker = true) as
select
  t.id                                                                              as trip_id,
  t.created_at                                                                      as started_at,
  t.finished_at,
  t.paid_crc,
  t.expense_id,
  count(i.id)                                                                       as item_count,
  count(i.id) filter (where i.checked_at is not null)                               as checked_count,
  coalesce(sum(i.price_crc), 0)::bigint                                             as total_estimated,
  coalesce(sum(i.price_crc) filter (where i.checked_at is not null), 0)::bigint     as in_cart,
  coalesce(sum(i.price_crc) filter (where i.checked_at is null), 0)::bigint         as left_to_buy,
  t.note
from public.grocery_trips t
left join public.grocery_trip_items i on i.trip_id = t.id and i.removed_at is null
group by t.id;

create or replace view public.grocery_trip_list with (security_invoker = true) as
select i.id, i.trip_id, i.item_id, i.name, i.quantity, i.price_crc, i.checked_at, i.checked_by,
       p.name as checked_by_name, i.sort_order, i.created_at, i.note
from public.grocery_trip_items i
left join public.profiles p on p.id = i.checked_by
where i.removed_at is null;

revoke all on public.grocery_trip_summary, public.grocery_trip_list from public, anon, authenticated;
grant select on public.grocery_trip_summary, public.grocery_trip_list to authenticated;

-- The same function, now copying each product's note into the trip.
create or replace function public.grocery_current_trip() returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip uuid;
begin
  select id into v_trip from public.grocery_trips where finished_at is null;
  if not found then
    begin
      insert into public.grocery_trips default values returning id into v_trip;
    exception when unique_violation then        -- the other person started it at the same moment
      select id into v_trip from public.grocery_trips where finished_at is null;
      return v_trip;
    end;
  end if;
  -- A trip that never had a line takes the usual list as it is now.
  if exists (select 1 from public.grocery_trip_items where trip_id = v_trip) then
    return v_trip;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, price_crc, note, sort_order)
  select v_trip, g.id, g.name, g.quantity, g.price_crc, g.note, g.sort_order
  from public.grocery_items g
  where g.active;
  return v_trip;
end;
$$;

drop function public.grocery_add_to_trip(text, text, bigint, boolean);

create function public.grocery_add_to_trip(
  p_name      text,
  p_quantity  text default null,
  p_price_crc bigint default null,
  p_always    boolean default false,
  p_note      text default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip uuid := public.grocery_current_trip();
  v_item uuid;
  v_id   uuid;
  v_qty  text := nullif(btrim(coalesce(p_quantity, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_always then
    insert into public.grocery_items (name, quantity, price_crc, note, sort_order)
    values (btrim(p_name), v_qty, p_price_crc, v_note,
            coalesce((select max(sort_order) + 1 from public.grocery_items), 1))
    returning id into v_item;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, price_crc, note, sort_order)
  values (v_trip, v_item, btrim(p_name), v_qty, p_price_crc, v_note,
          coalesce((select max(sort_order) + 1 from public.grocery_trip_items where trip_id = v_trip), 1))
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.grocery_add_to_trip(text, text, bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.grocery_add_to_trip(text, text, bigint, boolean, text) to authenticated;
