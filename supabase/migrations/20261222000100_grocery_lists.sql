-- "Súper": shopping lists ("listas"), created on purpose, as many as wanted.
--
-- Until now there was one shopping trip at a time, created by just opening the screen. From
-- here on a trip IS a list: the same row (grocery_trips) and the same lines
-- (grocery_trip_items), which gain what a list needs. Nothing is replaced and nothing is lost.
--
-- 1. grocery_trips gains `name`, `pay_period_id` (the part of the month it belongs to, optional),
--    `started_from`, and a soft delete (`deleted_at`, `deleted_by`). The one-open-trip index goes.
--    Existing trips get a name from their date ("Compra del 5 dic"), without touching anything
--    else on them and without any row in the budget's history.
-- 2. Rules: a list can only be attached to a pay split of an OPEN month; a finished list is frozen
--    (as before); a deleted list only accepts being restored.
-- 3. The functions the previous version of the app calls keep working (see grocery_current_trip).
-- 4. New reads and operations for the lists. As everywhere, the app does not total, sort or
--    filter by itself.
--
-- Lists stay out of `changes` like every grocery table; what a list does to the budget (the
-- expense it is noted on) is an ordinary audited write to `expenses`, refused in a closed month.
--
-- The file can be run twice without harm. Realtime: grocery_trips is already published.

-- ---------------------------------------------------------------------------
-- 1. Columns and existing data.
-- ---------------------------------------------------------------------------
alter table public.grocery_trips
  add column if not exists name          text,
  add column if not exists pay_period_id uuid references public.pay_periods (id) on delete restrict,
  -- How it started. 'visit': by opening the screen in the previous version of the app.
  add column if not exists started_from  text not null default 'visit',
  add column if not exists deleted_at    timestamptz,
  add column if not exists deleted_by    uuid references public.profiles (id),
  -- The history row of the expense change that noted it (see "What a list put on an expense").
  -- No foreign key, on purpose: nothing points into the append-only history (as changes.month_id).
  add column if not exists expense_change_id bigint;
alter table public.grocery_trips alter column started_from set default 'empty';

drop index if exists public.grocery_trips_one_open;
create index if not exists grocery_trips_pay_period_idx on public.grocery_trips (pay_period_id) where pay_period_id is not null;

-- "Compra del 22 dic": the day in Costa Rica.
create or replace function public.grocery_default_name(p_at timestamptz default now()) returns text
language sql
stable
set search_path = ''
as $$
  select 'Compra del ' || extract(day from d)::int || ' ' ||
         (array['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'])[extract(month from d)::int]
  from (select (p_at at time zone 'America/Costa_Rica')::date as d) x;
$$;

-- Trips noted on an expense before: the change made in the same transaction (both stamped now()).
alter table public.grocery_trips disable trigger user;
update public.grocery_trips t
set expense_change_id = (
  select max(c.id) from public.changes c
  where c.table_name = 'expenses' and c.row_id = t.expense_id and c.changed_at = t.finished_at)
where t.expense_id is not null and t.expense_change_id is null;
alter table public.grocery_trips enable trigger user;

-- Trips from before: named after the day they finished (or started, while open); two on the same
-- day are told apart with "(2)". Triggers off, so finished trips accept it and updated_at stays.
alter table public.grocery_trips disable trigger user;
update public.grocery_trips t
set name = n.base || case when n.nth > 1 then ' (' || n.nth || ')' else '' end
from (
  select id, base, row_number() over (partition by base order by at, id) as nth
  from (
    select id, coalesce(finished_at, created_at) as at,
           public.grocery_default_name(coalesce(finished_at, created_at)) as base
    from public.grocery_trips where name is null
  ) d
) n
where n.id = t.id and t.name is null;
alter table public.grocery_trips enable trigger user;

alter table public.grocery_trips alter column name set not null;
alter table public.grocery_trips
  drop constraint if exists grocery_trips_name_length,
  drop constraint if exists grocery_trips_started_from,
  drop constraint if exists grocery_trips_deleted_while_open;
alter table public.grocery_trips
  add constraint grocery_trips_name_length check (btrim(name) <> '' and char_length(name) <= 60),
  add constraint grocery_trips_started_from check (started_from in ('visit', 'empty', 'usual', 'copy')),
  add constraint grocery_trips_deleted_while_open check (deleted_at is null or finished_at is null);

comment on table public.grocery_trips is
  'Shopping lists ("listas" in the app). Any number can be open; finished_at closes one, deleted_at hides one.';

-- ---------------------------------------------------------------------------
-- 2. Rules.
-- ---------------------------------------------------------------------------

-- t10: the name, trimmed; none given = the default one, told apart when it is taken.
create or replace function public.tg_grocery_list_name() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_base text;
  v_nth  integer := 1;
begin
  new.name := nullif(btrim(regexp_replace(coalesce(new.name, ''), '\s+', ' ', 'g')), '');
  if new.name is null and tg_op = 'INSERT' then
    v_base := public.grocery_default_name(now());
    new.name := v_base;
    while exists (select 1 from public.grocery_trips t where t.name = new.name and t.deleted_at is null) loop
      v_nth := v_nth + 1;
      new.name := v_base || ' (' || v_nth || ')';
    end loop;
  end if;
  return new;
end;
$$;

-- t20: finished = frozen; deleted = only restoring; attached only to a split of an open month.
-- SECURITY DEFINER: sees the month whatever the caller's RLS; FOR SHARE makes a close wait.
create or replace function public.tg_grocery_trip_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label  text;
  v_closed timestamptz;
begin
  if tg_op = 'UPDATE' then
    if old.finished_at is not null then
      raise exception 'this shopping trip is finished' using errcode = 'check_violation';
    end if;
    if old.deleted_at is not null and (
         new.deleted_at is not null
         or (to_jsonb(new) - array['deleted_at', 'deleted_by', 'updated_at'])
            <> (to_jsonb(old) - array['deleted_at', 'deleted_by', 'updated_at'])) then
      raise exception 'this shopping list was deleted' using errcode = 'check_violation';
    end if;
  end if;

  if new.finished_at is not null then
    new.finished_by := coalesce(auth.uid(), new.finished_by);
    -- Finishing notes the expense first, in this transaction: that change is the list's note
    -- (none when the amount did not change anything). Client values are ignored.
    new.expense_change_id := (
      select max(c.id) from public.changes c
      where c.table_name = 'expenses' and c.row_id = new.expense_id and c.tx_id = txid_current());
  else
    new.expense_change_id := null;
  end if;
  if new.deleted_at is null then
    new.deleted_by := null;
  else
    new.deleted_at := now();
    new.deleted_by := auth.uid();
  end if;

  if new.pay_period_id is not null and (tg_op = 'INSERT' or new.pay_period_id is distinct from old.pay_period_id) then
    select m.label, m.closed_at into v_label, v_closed
    from public.pay_periods pp join public.months m on m.id = pp.month_id
    where pp.id = new.pay_period_id
    for share of m;
    if v_closed is not null then
      raise exception 'month % is closed', v_label using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

-- The lines: as before, and not while the list is deleted.
create or replace function public.tg_grocery_trip_item_guard() returns trigger
language plpgsql
security definer        -- sees the trip whatever the caller's RLS; only checks its state
set search_path = ''
as $$
declare
  t public.grocery_trips;
begin
  for t in select * from public.grocery_trips x
           where x.id in (new.trip_id, case when tg_op = 'UPDATE' then old.trip_id end) loop
    if t.finished_at is not null then
      raise exception 'this shopping trip is finished' using errcode = 'check_violation';
    end if;
    if t.deleted_at is not null then
      raise exception 'this shopping list was deleted' using errcode = 'check_violation';
    end if;
  end loop;
  -- Who put it in the cart: stamped here, client values ignored.
  if new.checked_at is null then
    new.checked_by := null;
  elsif tg_op = 'INSERT' or old.checked_at is null then
    new.checked_by := auth.uid();
  else
    new.checked_by := old.checked_by;
  end if;
  return new;
end;
$$;

-- Notes: as in 20261208000100_notes.sql, and not on a deleted list.
create or replace function public.tg_notes_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_months uuid[];
  v_trips  uuid[];
  v_label  text;
  v_done   timestamptz;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_months := v_months || old.month_id;
    v_trips := v_trips || old.grocery_trip_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_months := v_months || new.month_id;
    v_trips := v_trips || new.grocery_trip_id;
  end if;

  select label into v_label from public.months
  where id = any (v_months) and closed_at is not null
  limit 1
  for share;
  if found then
    raise exception 'month % is closed', v_label using errcode = 'check_violation';
  end if;

  select finished_at into v_done from public.grocery_trips
  where id = any (v_trips) and (finished_at is not null or deleted_at is not null)
  limit 1
  for share;
  if found then
    if v_done is not null then
      raise exception 'this shopping trip is finished' using errcode = 'check_violation';
    end if;
    raise exception 'this shopping list was deleted' using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists t10_name on public.grocery_trips;
create trigger t10_name before insert or update on public.grocery_trips
  for each row execute function public.tg_grocery_list_name();
drop trigger if exists t20_guard on public.grocery_trips;
create trigger t20_guard before insert or update on public.grocery_trips
  for each row execute function public.tg_grocery_trip_guard();
drop trigger if exists t30_no_hard_delete on public.grocery_trips;
create trigger t30_no_hard_delete before delete on public.grocery_trips
  for each row execute function public.tg_no_hard_delete();

-- ---------------------------------------------------------------------------
-- 3. What the previous version of the app calls.
-- ---------------------------------------------------------------------------

-- The previous app shows ONE trip. It gets the open list that has been open the longest, so lists
-- made in the new app do not change the one on its screen; with none open it starts one from the
-- usual list, as it always did. Only such a list ('visit') is filled when it is still empty: a
-- list started empty on purpose stays empty.
create or replace function public.grocery_current_trip() returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip uuid;
  v_from text;
begin
  select id, started_from into v_trip, v_from from public.grocery_trips
  where finished_at is null and deleted_at is null order by created_at, id limit 1;
  if not found then
    -- Two phones at the same moment: the second one waits here and then sees the first one's trip.
    perform pg_advisory_xact_lock(hashtext('public.grocery_current_trip'));
    select id, started_from into v_trip, v_from from public.grocery_trips
    where finished_at is null and deleted_at is null order by created_at, id limit 1;
    if not found then
      insert into public.grocery_trips (started_from) values ('visit') returning id, started_from into v_trip, v_from;
    end if;
  end if;
  if v_from <> 'visit' or exists (select 1 from public.grocery_trip_items where trip_id = v_trip) then
    return v_trip;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, sort_order)
  select v_trip, g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.sort_order
  from public.grocery_items g
  where g.active;
  return v_trip;
end;
$$;
-- grocery_add_to_trip and grocery_finish_trip are unchanged.

-- ---------------------------------------------------------------------------
-- 4. Reads.
-- ---------------------------------------------------------------------------

-- What a list put on an expense: its `paid_crc`, while its note stands. The note no longer stands
-- when its change was undone ("Deshacer"; undoing that undo brings it back) or the expense was
-- deleted.
create or replace function public.change_is_undone(p_change_id bigint) returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  return exists (select 1 from public.changes u where u.undo_of = p_change_id and not public.change_is_undone(u.id));
end;
$$;
create index if not exists changes_undo_of_idx on public.changes (undo_of) where undo_of is not null;

-- Every list with everything a card shows. `state`: open | finished | deleted; `list_position`:
-- its place among the lists of that state, the latest first.
create or replace view public.grocery_lists with (security_invoker = true) as
select
  t.id                                                             as list_id,
  t.name,
  case when t.deleted_at is not null then 'deleted'
       when t.finished_at is not null then 'finished'
       else 'open' end                                             as state,
  t.created_at                                                     as started_at,
  cp.name                                                          as created_by_name,
  t.finished_at,
  fp.name                                                          as finished_by_name,
  t.deleted_at,
  dp.name                                                          as deleted_by_name,
  t.pay_period_id,
  pp.slot,
  pp.pay_date,
  pp.month_id,
  m.label                                                          as month_label,
  coalesce(m.closed_at is not null, false)                         as month_closed,
  t.paid_crc,
  e.id                                                             as expense_id,
  e.name                                                           as expense_name,
  e.month_id                                                       as expense_month_id,
  em.label                                                         as expense_month_label,
  t.expense_id is not null and e.id is null                        as note_undone,
  l.item_count,
  l.checked_count,
  l.unpriced_count,
  l.total_estimated,
  l.in_cart,
  l.left_to_buy,
  row_number() over (
    partition by case when t.deleted_at is not null then 2 when t.finished_at is not null then 1 else 0 end
    order by coalesce(t.deleted_at, t.finished_at, t.created_at) desc, t.id
  )                                                                as list_position
from public.grocery_trips t
cross join lateral (
  select count(*)                                                                  as item_count,
         count(*) filter (where i.checked_at is not null)                          as checked_count,
         count(*) filter (where i.price_crc is null)                               as unpriced_count,
         coalesce(sum(i.price_crc), 0)::bigint                                     as total_estimated,
         coalesce(sum(i.price_crc) filter (where i.checked_at is not null), 0)::bigint as in_cart,
         coalesce(sum(i.price_crc) filter (where i.checked_at is null), 0)::bigint as left_to_buy
  from public.grocery_trip_items i
  where i.trip_id = t.id and i.removed_at is null
) l
left join public.profiles cp on cp.id = t.created_by
left join public.profiles fp on fp.id = t.finished_by
left join public.profiles dp on dp.id = t.deleted_by
left join public.pay_periods pp on pp.id = t.pay_period_id
left join public.months m on m.id = pp.month_id
left join public.expenses e on e.id = t.expense_id and e.deleted_at is null and not public.change_is_undone(t.expense_change_id)
left join public.months em on em.id = e.month_id;

-- One row: how many lists of each kind, and the usual list (the template) at a glance.
create or replace view public.grocery_lists_summary with (security_invoker = true) as
select
  (select count(*) from public.grocery_trips where finished_at is null and deleted_at is null) as open_count,
  (select count(*) from public.grocery_trips where finished_at is not null)                    as finished_count,
  (select count(*) from public.grocery_trips where deleted_at is not null)                     as deleted_count,
  count(g.id)                                                                                  as usual_count,
  count(g.id) filter (where g.price_crc is null)                                               as usual_unpriced_count,
  coalesce(sum(g.price_crc), 0)::bigint                                                        as usual_total
from public.grocery_items g
where g.active;

-- The splits a list can be attached to: those of open months, by date.
create or replace view public.grocery_pay_period_choices with (security_invoker = true) as
select pp.id as pay_period_id, pp.slot, pp.pay_date, pp.month_id, m.label as month_label,
       row_number() over (order by pp.pay_date, pp.id) as choice_position
from public.pay_periods pp
join public.months m on m.id = pp.month_id
where m.closed_at is null;

-- The lists of a month's splits (Mes screen): open ones first, then the finished ones.
create or replace function public.month_grocery_lists(p_month_id uuid)
returns setof public.grocery_lists
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.grocery_lists
  where month_id = p_month_id and state <> 'deleted'
  order by slot desc, state desc, list_position;
$$;

-- "Café" and " cafe " are the same product.
create or replace function public.grocery_key(p_name text) returns text
language sql
immutable
set search_path = ''
as $$
  select translate(lower(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'))), 'áéíóúüñ', 'aeiouun');
$$;

-- What the household has bought or usually buys, one row per product: as it is on the usual list,
-- else as it was on the latest list that had it.
create or replace view public.grocery_known_products with (security_invoker = true) as
select distinct on (k.key) k.key, k.item_id, k.name, k.quantity, k.unit_price_crc, k.note,
       k.item_id is not null as is_usual,
       count(*) over (partition by k.key) as times
from (
  select public.grocery_key(g.name) as key, g.id as item_id, g.name, g.quantity, g.unit_price_crc, g.note, g.created_at as at
  from public.grocery_items g
  where g.active
  union all
  select public.grocery_key(i.name), null, i.name, i.quantity,
         coalesce(i.unit_price_crc, case when public.grocery_quantity_units(i.quantity) = 0 then i.price_crc
           else round(i.price_crc / public.grocery_quantity_units(i.quantity))::bigint end),
         i.note, i.created_at
  from public.grocery_trip_items i
  join public.grocery_trips t on t.id = i.trip_id
  where i.removed_at is null and t.deleted_at is null
) k
order by k.key, (k.item_id is not null) desc, k.at desc;

-- Suggestions while typing: known products that are not on the list yet. Names that start with
-- the text first, then the usual ones, then the most bought.
create or replace function public.grocery_suggestions(p_list_id uuid, p_query text default '', p_limit integer default 6)
returns table (name text, quantity text, unit_price_crc bigint, note text, is_usual boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select k.name, k.quantity, k.unit_price_crc, k.note, k.is_usual
  from public.grocery_known_products k
  where strpos(k.key, public.grocery_key(p_query)) > 0
    and not exists (select 1 from public.grocery_trip_items i
                    where i.trip_id = p_list_id and i.removed_at is null and public.grocery_key(i.name) = k.key)
  order by starts_with(k.key, public.grocery_key(p_query)) desc, k.is_usual desc, k.times desc, k.name
  limit greatest(0, least(coalesce(p_limit, 6), 50));
$$;

-- The lists behind an expense's real amount, the first one noted first.
create or replace function public.expense_grocery_lists(p_expense_id uuid)
returns setof public.grocery_lists
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.grocery_lists where expense_id = p_expense_id order by finished_at, list_id;
$$;

-- For each expense with lists: real amount = what its lists put (lists_crc) + the rest, typed by
-- hand (hand_crc). A hand edit of the real amount is respected as it is and shows as that
-- difference, which is negative when the amount was lowered. Not paid: no real amount, no rest.
create or replace view public.expense_grocery_notes with (security_invoker = true) as
select e.id as expense_id, e.month_id, e.amount_crc, x.real_crc, l.list_count, l.lists_crc, x.real_crc - l.lists_crc as hand_crc
from (
  select expense_id, count(*) as list_count, coalesce(sum(paid_crc), 0)::bigint as lists_crc
  from public.grocery_lists where expense_id is not null group by expense_id
) l
join public.expenses e on e.id = l.expense_id
cross join lateral (select case when e.paid_at is not null then coalesce(e.actual_amount_crc, e.amount_crc) end as real_crc) x;

-- Where a list can be noted when it finishes, with what would happen for the amount paid
-- (p_paid_crc). Expenses of open months: every one of the list's own split, paid or not; elsewhere
-- the ones not paid yet, or that carry lists already. `noted_crc`: what a paid one carries (this
-- list ADDS to it), null = not paid yet. `result_crc`: its real amount with this list;
-- `over_crc`: how much that is over the plan, 0 when it is not (a warning, never a refusal).
-- The list's split first, food first. `is_default`: the one to offer.
create or replace function public.grocery_finish_targets(p_list_id uuid, p_paid_crc bigint default null)
returns table (
  expense_id uuid, month_label text, name text, slot smallint, pay_date date, amount_crc bigint, noted_crc bigint,
  result_crc bigint, over_crc bigint, in_split boolean, is_food boolean, is_default boolean, target_position bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select x.id, x.label, x.name, x.slot, x.pay_date, x.amount_crc, x.noted,
         coalesce(x.noted, 0) + p_paid_crc,
         case when p_paid_crc is not null then greatest(coalesce(x.noted, 0) + p_paid_crc - x.amount_crc, 0) end,
         x.in_split, x.is_food, x.in_split and x.is_food and x.pos = 1, x.pos
  from (
    select e.id, m.label, e.name, pp.slot, pp.pay_date, e.amount_crc, s.in_split, f.is_food,
           case when e.paid_at is not null then coalesce(e.actual_amount_crc, e.amount_crc) end as noted,
           row_number() over (order by s.in_split desc, f.is_food desc, m.period_start, pp.pay_date, e.sort_order, e.id) as pos
    from public.grocery_trips t
    cross join public.expenses e
    join public.months m on m.id = e.month_id
    join public.pay_periods pp on pp.id = e.pay_period_id
    cross join lateral (select public.grocery_key(e.name) ~ '^(comida|super|mercado)' as is_food) f
    cross join lateral (select coalesce(e.pay_period_id = t.pay_period_id, false) as in_split) s
    where t.id = p_list_id and e.deleted_at is null and m.closed_at is null
      and (e.paid_at is null or s.in_split or exists (select 1 from public.grocery_lists o where o.expense_id = e.id))
  ) x
  order by x.pos;
$$;

-- ---------------------------------------------------------------------------
-- 5. Operations (security invoker: the caller's privileges and RLS apply).
-- ---------------------------------------------------------------------------

-- A new list. p_from: 'empty'; 'usual' (every product of the usual list); 'copy' (the products of
-- another list, bought or not, nothing in the cart). No name = "Compra del 22 dic".
create or replace function public.grocery_create_list(
  p_name          text default null,
  p_pay_period_id uuid default null,
  p_from          text default 'empty',
  p_copy_of       uuid default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (p_from = 'copy') is distinct from (p_copy_of is not null) then
    raise exception 'a copy needs the list to copy, and only a copy' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.grocery_trips (name, pay_period_id, started_from)
  values (p_name, p_pay_period_id, p_from) returning id into v_id;
  if p_from = 'usual' then
    insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, sort_order)
    select v_id, g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.sort_order
    from public.grocery_items g where g.active;
  elsif p_from = 'copy' then
    perform 1 from public.grocery_trips where id = p_copy_of and deleted_at is null;
    if not found then
      raise exception 'shopping list % not found', p_copy_of using errcode = 'no_data_found';
    end if;
    insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, sort_order)
    select v_id, i.item_id, i.name, i.quantity, i.unit_price_crc, i.price_crc, i.note, i.sort_order
    from public.grocery_trip_items i where i.trip_id = p_copy_of and i.removed_at is null;
  end if;
  return v_id;
end;
$$;

-- Adds a product to one list; p_always also keeps it on the usual list. Only a name: the quantity,
-- price and note it is known by are used. A product that is already on the list is refused.
create or replace function public.grocery_add_to_list(
  p_list_id        uuid,
  p_name           text,
  p_quantity       text default null,
  p_unit_price_crc bigint default null,
  p_note           text default null,
  p_always         boolean default false
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_key   text := public.grocery_key(p_name);
  v_qty   text := nullif(btrim(coalesce(p_quantity, '')), '');
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_price bigint := p_unit_price_crc;
  v_known public.grocery_known_products;
  v_item  uuid;
  v_id    uuid;
begin
  perform 1 from public.grocery_trips where id = p_list_id for update;   -- two phones adding the same product
  if not found then
    raise exception 'shopping list % not found', p_list_id using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.grocery_trip_items i
             where i.trip_id = p_list_id and i.removed_at is null and public.grocery_key(i.name) = v_key) then
    raise exception 'product already on this list' using errcode = 'check_violation';
  end if;
  select * into v_known from public.grocery_known_products k where k.key = v_key;
  if found then
    v_item := v_known.item_id;
    if v_qty is null and v_price is null and v_note is null then
      v_qty := v_known.quantity;
      v_price := v_known.unit_price_crc;
      v_note := v_known.note;
    end if;
  end if;
  if p_always and v_item is null then
    insert into public.grocery_items (name, quantity, unit_price_crc, note, sort_order)
    values (btrim(p_name), v_qty, v_price, v_note, coalesce((select max(sort_order) + 1 from public.grocery_items), 1))
    returning id into v_item;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, note, sort_order)
  values (p_list_id, v_item, btrim(p_name), v_qty, v_price, v_note,
          coalesce((select max(sort_order) + 1 from public.grocery_trip_items where trip_id = p_list_id), 1))
  returning id into v_id;
  return v_id;
end;
$$;

-- Finishes a list. What was paid can be noted on ONE expense: an existing one (p_expense_id) or a
-- new one in a split (p_new_expense_name + p_new_pay_period_id), which is created already paid.
--   not paid yet   -> paid, real amount = p_paid_crc (the plan stays)
--   already paid   -> its real amount (the plan, when none was typed) grows by p_paid_crc, whoever
--                     put it there: two shops from one "Comida". Nothing is ever replaced.
-- One transaction; ordinary audited writes to `expenses`, refused in a closed month (the list then
-- stays open). Returns the expense, if any.
create or replace function public.grocery_finish_list(
  p_list_id           uuid,
  p_paid_crc          bigint default null,
  p_expense_id        uuid default null,
  p_new_expense_name  text default null,
  p_new_pay_period_id uuid default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_expense uuid := p_expense_id;
  e         public.expenses;
begin
  if (p_new_expense_name is null) <> (p_new_pay_period_id is null)
     or (p_expense_id is not null and p_new_expense_name is not null) then
    raise exception 'give an expense, or a name and a split for a new one' using errcode = 'invalid_parameter_value';
  end if;
  if p_paid_crc is null and (p_expense_id is not null or p_new_expense_name is not null) then
    raise exception 'the amount paid is needed to note the list on an expense' using errcode = 'check_violation';
  end if;
  perform 1 from public.grocery_trips where id = p_list_id for update;
  if not found then
    raise exception 'shopping list % not found', p_list_id using errcode = 'no_data_found';
  end if;

  if p_new_expense_name is not null then
    insert into public.expenses (pay_period_id, name, amount_crc, paid_at, actual_amount_crc, sort_order)
    values (p_new_pay_period_id, btrim(p_new_expense_name), p_paid_crc, now(), p_paid_crc,
            coalesce((select max(sort_order) + 1 from public.expenses where pay_period_id = p_new_pay_period_id), 1))
    returning id into v_expense;
  elsif p_expense_id is not null then
    select * into e from public.expenses where id = p_expense_id and deleted_at is null for update;
    if not found then
      raise exception 'expense % not found', p_expense_id using errcode = 'no_data_found';
    end if;
    update public.expenses
       set paid_at = coalesce(paid_at, now()),
           actual_amount_crc = p_paid_crc + case when e.paid_at is null then 0 else coalesce(e.actual_amount_crc, e.amount_crc) end
     where id = e.id;
  end if;

  update public.grocery_trips
     set finished_at = now(), paid_crc = p_paid_crc, expense_id = v_expense
   where id = p_list_id;
  return v_expense;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: household members only (RLS on the tables), nobody else.
-- ---------------------------------------------------------------------------
revoke all on public.grocery_lists, public.grocery_lists_summary, public.grocery_pay_period_choices,
              public.grocery_known_products, public.expense_grocery_notes
  from public, anon, authenticated;
grant select on public.grocery_lists, public.grocery_lists_summary, public.grocery_pay_period_choices,
                public.grocery_known_products, public.expense_grocery_notes
  to authenticated;

revoke execute on function
  public.tg_grocery_list_name(), public.tg_grocery_trip_guard(), public.tg_grocery_trip_item_guard(), public.tg_notes_guard(),
  public.grocery_default_name(timestamptz), public.grocery_key(text),
  public.month_grocery_lists(uuid), public.grocery_suggestions(uuid, text, integer), public.grocery_finish_targets(uuid, bigint),
  public.change_is_undone(bigint), public.expense_grocery_lists(uuid),
  public.grocery_create_list(text, uuid, text, uuid),
  public.grocery_add_to_list(uuid, text, text, bigint, text, boolean),
  public.grocery_finish_list(uuid, bigint, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function
  public.grocery_default_name(timestamptz), public.grocery_key(text),
  public.month_grocery_lists(uuid), public.grocery_suggestions(uuid, text, integer), public.grocery_finish_targets(uuid, bigint),
  public.change_is_undone(bigint), public.expense_grocery_lists(uuid),
  public.grocery_create_list(text, uuid, text, uuid),
  public.grocery_add_to_list(uuid, text, text, bigint, text, boolean),
  public.grocery_finish_list(uuid, bigint, uuid, text, uuid)
  to authenticated;
