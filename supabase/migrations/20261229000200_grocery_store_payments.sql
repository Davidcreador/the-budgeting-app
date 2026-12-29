-- "Súper": what was paid at each supermarket when a list is finished.
--
-- A list has one amount paid (grocery_trips.paid_crc). When its products come from more than one
-- supermarket there is one receipt per supermarket: finishing can now say how much each one was,
-- so spending can be read per supermarket with real amounts, not only estimates.
--
-- * grocery_trip_store_payments: one row per list and supermarket (store_id null = the products
--   without a supermarket). Written only by finishing; never changed afterwards, like the list.
-- * grocery_finish_list gains p_paid_by_store, a JSON array of {"store_id", "paid_crc"} (the
--   5-argument function is dropped so a call has exactly one match; the previous app's call
--   still resolves). The list's paid amount is their sum; with p_paid_crc also given, the two
--   must agree. A supermarket must have products on the list.
-- * grocery_trip_by_store gains paid_crc at the end (null = not recorded).
-- * grocery_store_spending: per calendar month (Costa Rica) and supermarket, what was paid on
--   finished lists and the estimate of what was bought there.

create table public.grocery_trip_store_payments (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.grocery_trips (id) on delete restrict,
  store_id   uuid references public.grocery_stores (id) on delete restrict,
  paid_crc   bigint not null check (paid_crc >= 0),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

create unique index grocery_trip_store_payments_key
  on public.grocery_trip_store_payments (trip_id, coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- Only while the list is being finished: an open list, never a finished or deleted one.
create function public.tg_grocery_store_payment_guard() returns trigger
language plpgsql
security definer        -- sees the list whatever the caller's RLS; only checks its state
set search_path = ''
as $$
declare
  t public.grocery_trips;
begin
  select * into t from public.grocery_trips x where x.id = new.trip_id;
  if t.finished_at is not null then
    raise exception 'this shopping trip is finished' using errcode = 'check_violation';
  end if;
  if t.deleted_at is not null then
    raise exception 'this shopping list was deleted' using errcode = 'check_violation';
  end if;
  new.created_by := auth.uid();
  new.created_at := now();
  return new;
end;
$$;

create trigger t20_guard before insert on public.grocery_trip_store_payments
  for each row execute function public.tg_grocery_store_payment_guard();

-- ---------------------------------------------------------------------------
-- Finishing.
-- ---------------------------------------------------------------------------
drop function public.grocery_finish_list(uuid, bigint, uuid, text, uuid);

create function public.grocery_finish_list(
  p_list_id           uuid,
  p_paid_crc          bigint default null,
  p_expense_id        uuid default null,
  p_new_expense_name  text default null,
  p_new_pay_period_id uuid default null,
  p_paid_by_store     jsonb default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_expense uuid := p_expense_id;
  v_paid    bigint := p_paid_crc;
  v_split   boolean := p_paid_by_store is not null and jsonb_typeof(p_paid_by_store) = 'array' and jsonb_array_length(p_paid_by_store) > 0;
  v_sum     bigint;
  e         public.expenses;
begin
  if (p_new_expense_name is null) <> (p_new_pay_period_id is null)
     or (p_expense_id is not null and p_new_expense_name is not null) then
    raise exception 'give an expense, or a name and a split for a new one' using errcode = 'invalid_parameter_value';
  end if;
  if p_paid_by_store is not null and jsonb_typeof(p_paid_by_store) <> 'array' then
    raise exception 'the amounts per supermarket must be a list' using errcode = 'invalid_parameter_value';
  end if;
  if v_split then
    select sum((x->>'paid_crc')::bigint) into v_sum from jsonb_array_elements(p_paid_by_store) x;
    if v_sum is null or (v_paid is not null and v_paid <> v_sum) then
      raise exception 'the amounts per supermarket must add up to the amount paid' using errcode = 'check_violation';
    end if;
    v_paid := v_sum;
  end if;
  if v_paid is null and (p_expense_id is not null or p_new_expense_name is not null) then
    raise exception 'the amount paid is needed to note the list on an expense' using errcode = 'check_violation';
  end if;
  perform 1 from public.grocery_trips where id = p_list_id for update;
  if not found then
    raise exception 'shopping list % not found', p_list_id using errcode = 'no_data_found';
  end if;

  if v_split then
    if exists (
      select 1 from jsonb_array_elements(p_paid_by_store) x
      where not exists (
        select 1 from public.grocery_trip_items i
        where i.trip_id = p_list_id and i.removed_at is null
          and i.store_id is not distinct from nullif(x->>'store_id', '')::uuid)
    ) then
      raise exception 'a supermarket with an amount has no products on this list' using errcode = 'check_violation';
    end if;
    insert into public.grocery_trip_store_payments (trip_id, store_id, paid_crc)
    select p_list_id, nullif(x->>'store_id', '')::uuid, (x->>'paid_crc')::bigint
    from jsonb_array_elements(p_paid_by_store) x;
  end if;

  if p_new_expense_name is not null then
    insert into public.expenses (pay_period_id, name, amount_crc, paid_at, actual_amount_crc, sort_order)
    values (p_new_pay_period_id, btrim(p_new_expense_name), v_paid, now(), v_paid,
            coalesce((select max(sort_order) + 1 from public.expenses where pay_period_id = p_new_pay_period_id), 1))
    returning id into v_expense;
  elsif p_expense_id is not null then
    select * into e from public.expenses where id = p_expense_id and deleted_at is null for update;
    if not found then
      raise exception 'expense % not found', p_expense_id using errcode = 'no_data_found';
    end if;
    update public.expenses
       set paid_at = coalesce(paid_at, now()),
           actual_amount_crc = v_paid + case when e.paid_at is null then 0 else coalesce(e.actual_amount_crc, e.amount_crc) end
     where id = e.id;
  end if;

  update public.grocery_trips
     set finished_at = now(), paid_crc = v_paid, expense_id = v_expense
   where id = p_list_id;
  return v_expense;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads.
-- ---------------------------------------------------------------------------
create or replace view public.grocery_trip_by_store with (security_invoker = true) as
select b.trip_id, b.store_id, b.store_name, b.store_color, b.sort_order, b.item_count, b.checked_count,
       b.total_estimated, b.in_cart, b.left_to_buy, p.paid_crc
from (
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
  group by i.trip_id, s.id
) b
left join public.grocery_trip_store_payments p on p.trip_id = b.trip_id and p.store_id is not distinct from b.store_id;

create view public.grocery_store_spending with (security_invoker = true) as
select to_char(t.finished_at at time zone 'America/Costa_Rica', 'YYYY-MM') as month,
       b.store_id, b.store_name, b.store_color, min(b.sort_order) as sort_order,
       count(*)                 as list_count,
       sum(b.paid_crc)::bigint  as paid_crc,
       sum(b.in_cart)::bigint   as estimated_crc
from public.grocery_trip_by_store b
join public.grocery_trips t on t.id = b.trip_id
where t.finished_at is not null and t.deleted_at is null and b.paid_crc is not null
group by 1, b.store_id, b.store_name, b.store_color;

-- ---------------------------------------------------------------------------
-- Privileges and row level security: household members only; rows are only added.
-- ---------------------------------------------------------------------------
revoke all on public.grocery_trip_store_payments, public.grocery_trip_by_store, public.grocery_store_spending
  from public, anon, authenticated;
grant select, insert on public.grocery_trip_store_payments to authenticated;
grant select on public.grocery_trip_by_store, public.grocery_store_spending to authenticated;

alter table public.grocery_trip_store_payments enable row level security;

create policy grocery_trip_store_payments_select on public.grocery_trip_store_payments
  for select to authenticated using (public.is_household_member());
create policy grocery_trip_store_payments_insert on public.grocery_trip_store_payments
  for insert to authenticated with check (public.is_household_member());

revoke execute on function public.tg_grocery_store_payment_guard() from public, anon, authenticated;
revoke execute on function public.grocery_finish_list(uuid, bigint, uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.grocery_finish_list(uuid, bigint, uuid, text, uuid, jsonb) to authenticated;
