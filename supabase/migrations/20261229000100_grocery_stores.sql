-- "Súper": the supermarket each product is bought at.
--
-- A product of the usual list is bought at one supermarket (PriceSmart, Maxi Palí, Más x
-- Menos) until someone changes it, or at none ("Sin supermercado"). A new trip copies the
-- supermarket with each line, so the checklist shows where every product goes and the
-- estimate can be split per supermarket.
--
-- * grocery_stores: the supermarkets. `color` is a key of the app's palette, not a colour
--   value. Never deleted (active false hides one from the form; old trips keep it).
-- * grocery_items.store_id / grocery_trip_items.store_id: nullable. A line of a trip keeps
--   its own supermarket, so a finished trip remembers where things were bought even if the
--   usual list changes afterwards.
-- * tg_grocery_item_store_follow: changing a product's supermarket on the usual list also
--   changes its line on the trip in progress, unless that line was given another supermarket
--   for this trip. (Everything else on the usual list still leaves the open trip alone.)
-- * grocery_list_items: the usual list with each product's supermarket (name, colour).
-- * grocery_trip_list gains store_id, store_name, store_color at the end.
-- * grocery_list_by_store / grocery_trip_by_store: the estimate per supermarket, one row per
--   supermarket that has lines plus one with store_id null for the lines without one. Their
--   sums equal grocery_list_summary / grocery_trip_summary.
-- * grocery_current_trip copies the supermarket; grocery_add_to_trip gains p_store_id (the
--   6-argument function is dropped so a call has exactly one match).

create table public.grocery_stores (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (btrim(name) <> ''),
  color      text not null check (color in ('blue', 'amber', 'rose', 'green', 'violet')),
  active     boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index grocery_stores_name_key on public.grocery_stores (lower(btrim(name)));

create trigger t40_stamp before insert or update on public.grocery_stores
  for each row execute function public.tg_stamp();

insert into public.grocery_stores (name, color, sort_order) values
  ('PriceSmart',  'blue',  1),
  ('Maxi Palí',   'amber', 2),
  ('Más x Menos', 'rose',  3);

alter table public.grocery_items      add column store_id uuid references public.grocery_stores (id) on delete restrict;
alter table public.grocery_trip_items add column store_id uuid references public.grocery_stores (id) on delete restrict;

create index grocery_items_store_idx      on public.grocery_items (store_id);
create index grocery_trip_items_store_idx on public.grocery_trip_items (store_id);

-- The usual list's supermarket reaches the trip in progress (lines not overridden there).
create function public.tg_grocery_item_store_follow() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.grocery_trip_items i
     set store_id = new.store_id
    from public.grocery_trips t
   where t.id = i.trip_id and t.finished_at is null
     and i.item_id = new.id and i.removed_at is null
     and i.store_id is not distinct from old.store_id;
  return null;
end;
$$;

create trigger t50_store_follow after update of store_id on public.grocery_items
  for each row when (new.store_id is distinct from old.store_id)
  execute function public.tg_grocery_item_store_follow();

-- ---------------------------------------------------------------------------
-- Reads.
-- ---------------------------------------------------------------------------
create view public.grocery_list_items with (security_invoker = true) as
select g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.active, g.sort_order, g.created_at,
       g.store_id, s.name as store_name, s.color as store_color
from public.grocery_items g
left join public.grocery_stores s on s.id = g.store_id;

create or replace view public.grocery_trip_list with (security_invoker = true) as
select i.id, i.trip_id, i.item_id, i.name, i.quantity, i.price_crc, i.checked_at, i.checked_by,
       p.name as checked_by_name, i.sort_order, i.created_at, i.note, i.unit_price_crc,
       i.store_id, s.name as store_name, s.color as store_color
from public.grocery_trip_items i
left join public.profiles p on p.id = i.checked_by
left join public.grocery_stores s on s.id = i.store_id
where i.removed_at is null;

create view public.grocery_list_by_store with (security_invoker = true) as
select s.id                                    as store_id,
       s.name                                  as store_name,
       s.color                                 as store_color,
       coalesce(s.sort_order, 2147483647)      as sort_order,
       count(*)                                as item_count,
       coalesce(sum(g.price_crc), 0)::bigint   as total_estimated
from public.grocery_items g
left join public.grocery_stores s on s.id = g.store_id
where g.active
group by s.id;

create view public.grocery_trip_by_store with (security_invoker = true) as
select i.trip_id,
       s.id                                                                           as store_id,
       s.name                                                                         as store_name,
       s.color                                                                        as store_color,
       coalesce(s.sort_order, 2147483647)                                             as sort_order,
       count(*)                                                                       as item_count,
       count(*) filter (where i.checked_at is not null)                               as checked_count,
       coalesce(sum(i.price_crc), 0)::bigint                                          as total_estimated,
       coalesce(sum(i.price_crc) filter (where i.checked_at is not null), 0)::bigint  as in_cart,
       coalesce(sum(i.price_crc) filter (where i.checked_at is null), 0)::bigint      as left_to_buy
from public.grocery_trip_items i
left join public.grocery_stores s on s.id = i.store_id
where i.removed_at is null
group by i.trip_id, s.id;

-- ---------------------------------------------------------------------------
-- Operations.
-- ---------------------------------------------------------------------------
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
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, store_id, sort_order)
  select v_trip, g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.store_id, g.sort_order
  from public.grocery_items g
  where g.active;
  return v_trip;
end;
$$;

drop function public.grocery_add_to_trip(text, text, bigint, boolean, text, bigint);

create function public.grocery_add_to_trip(
  p_name           text,
  p_quantity       text default null,
  p_price_crc      bigint default null,
  p_always         boolean default false,
  p_note           text default null,
  p_unit_price_crc bigint default null,
  p_store_id       uuid default null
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
  -- With a unit price the line's price is derived; without one the line's price is kept.
  v_line bigint := case when p_unit_price_crc is null then p_price_crc end;
begin
  if p_always then
    insert into public.grocery_items (name, quantity, unit_price_crc, price_crc, note, store_id, sort_order)
    values (btrim(p_name), v_qty, p_unit_price_crc, v_line, v_note, p_store_id,
            coalesce((select max(sort_order) + 1 from public.grocery_items), 1))
    returning id into v_item;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, store_id, sort_order)
  values (v_trip, v_item, btrim(p_name), v_qty, p_unit_price_crc, v_line, v_note, p_store_id,
          coalesce((select max(sort_order) + 1 from public.grocery_trip_items where trip_id = v_trip), 1))
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges and row level security: household members only, no deletes.
-- ---------------------------------------------------------------------------
revoke all on public.grocery_stores, public.grocery_list_items, public.grocery_trip_list,
              public.grocery_list_by_store, public.grocery_trip_by_store
  from public, anon, authenticated;
grant select, insert, update on public.grocery_stores to authenticated;
grant select on public.grocery_list_items, public.grocery_trip_list,
                public.grocery_list_by_store, public.grocery_trip_by_store
  to authenticated;

alter table public.grocery_stores enable row level security;

create policy grocery_stores_select on public.grocery_stores
  for select to authenticated using (public.is_household_member());
create policy grocery_stores_insert on public.grocery_stores
  for insert to authenticated with check (public.is_household_member());
create policy grocery_stores_update on public.grocery_stores
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

revoke execute on function public.tg_grocery_item_store_follow() from public, anon, authenticated;
revoke execute on function public.grocery_add_to_trip(text, text, bigint, boolean, text, bigint, uuid) from public, anon, authenticated;
grant execute on function public.grocery_add_to_trip(text, text, bigint, boolean, text, bigint, uuid) to authenticated;
