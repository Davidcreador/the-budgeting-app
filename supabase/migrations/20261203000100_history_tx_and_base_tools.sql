-- Phase 3/4 support: group history by operation, base expense tools, comparison preview.
--
-- 1. changes.tx_id: the transaction that wrote the change (txid_current()). Everything one
--    operation does lands in one transaction, so the history screen can group, for example,
--    "Mes creado" with the splits and base expenses it copied, and tell which expense updates
--    were made by a base expense edit (same transaction as a base_expenses update).
--    Rows recorded before this migration have tx_id null.
-- 2. change_history gains tx_id, base_change_id (for an expense change made by editing a
--    base expense: the id of that base_expenses change; null otherwise), and the row's
--    planned amount and split at the time (row_amount_crc, row_pay_period_id), so a deleted
--    or added row can be shown as "Feria · ₡25.000, Pago del 15".
-- 3. update_base_expense(...): edits a base expense (the propagation trigger runs as before)
--    and returns, per month, how many expenses that edit updated.
-- 4. base_expense_impact(base_id): the linked expenses in the current and later months and
--    whether a change of the base will update them ('follows') or skip them ('paid',
--    'hand_edited', 'closed'). Read only; for the sentence shown before saving.
-- 5. make_expense_repeat(expense_id): "Repetir cada mes" on an existing expense: creates the
--    base expense from it (name, planned amount, split) and links the expense, in one go.
-- 6. month_comparison_preview(period_start, exclude_base_ids): what month_comparison would
--    say for a month created now from the base ("Nuevo mes", before creating it).

-- ---------------------------------------------------------------------------
-- 1. tx_id. Added without a default first (no table rewrite, so the append-only guard is
--    not involved), then the default for new rows.
-- ---------------------------------------------------------------------------
alter table public.changes add column tx_id bigint;
alter table public.changes alter column tx_id set default txid_current();
create index changes_tx_idx on public.changes (tx_id);

-- ---------------------------------------------------------------------------
-- 2. change_history: same columns, plus tx_id and base_change_id at the end.
-- ---------------------------------------------------------------------------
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
  (select max(u.id) from public.changes u where u.undo_of = c.id) as undone_by,
  c.tx_id,
  case when c.table_name = 'expenses' and c.action = 'updated' and c.tx_id is not null then (
    select min(b.id) from public.changes b
    where b.tx_id = c.tx_id and b.table_name = 'base_expenses' and b.action = 'updated'
      and b.row_id = coalesce((c.after ->> 'base_expense_id')::uuid, (c.before ->> 'base_expense_id')::uuid)
  ) end                                  as base_change_id,
  (r ->> 'amount_crc')::bigint           as row_amount_crc,
  (r ->> 'pay_period_id')::uuid          as row_pay_period_id
from public.changes c
cross join lateral (select coalesce(c.after, c.before) as r) rr
left join public.profiles p on p.id = c.changed_by;

revoke all on public.change_history from public, anon, authenticated;
grant select on public.change_history to authenticated;

-- ---------------------------------------------------------------------------
-- 3. update_base_expense
-- ---------------------------------------------------------------------------
create function public.update_base_expense(
  p_id                 uuid,
  p_name               text,
  p_default_amount_crc bigint,
  p_period_slot        smallint,
  p_note               text default null
) returns table (month_id uuid, label text, period_start date, updated_count integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_tx bigint := txid_current();
begin
  update public.base_expenses b
  set name = btrim(p_name),
      default_amount_crc = p_default_amount_crc,
      period_slot = p_period_slot,
      note = nullif(btrim(coalesce(p_note, '')), '')
  where b.id = p_id;
  if not found then
    raise exception 'base expense % not found', p_id using errcode = 'no_data_found';
  end if;

  return query
    select c.month_id, m.label, m.period_start, count(*)::integer
    from public.changes c
    join public.months m on m.id = c.month_id
    where c.tx_id = v_tx and c.table_name = 'expenses' and c.action = 'updated'
    group by c.month_id, m.label, m.period_start
    order by m.period_start;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. base_expense_impact (same "current month" rule as apply_base_expense_change)
-- ---------------------------------------------------------------------------
create function public.base_expense_impact(p_base_id uuid, p_from date default null)
returns table (expense_id uuid, month_id uuid, label text, period_start date, status text)
language sql
stable
security invoker
set search_path = ''
as $$
  select e.id, m.id, m.label, m.period_start,
         case when m.closed_at is not null then 'closed'
              when e.paid_at is not null then 'paid'
              when not e.base_synced then 'hand_edited'
              else 'follows' end
  from public.expenses e
  join public.months m on m.id = e.month_id
  where e.base_expense_id = p_base_id
    and e.deleted_at is null
    and m.period_start >= coalesce(p_from, date_trunc('month', now() at time zone 'America/Costa_Rica')::date)
  order by m.period_start, e.sort_order;
$$;

-- ---------------------------------------------------------------------------
-- 5. make_expense_repeat
-- ---------------------------------------------------------------------------
create function public.make_expense_repeat(p_expense_id uuid) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  e       public.expenses;
  v_slot  smallint;
  v_label text;
  v_closed timestamptz;
  v_base  uuid;
begin
  select * into e from public.expenses where id = p_expense_id;
  if not found then
    raise exception 'expense % not found', p_expense_id using errcode = 'no_data_found';
  end if;
  select m.label, m.closed_at into v_label, v_closed from public.months m where m.id = e.month_id;
  if v_closed is not null then
    raise exception 'month % is closed', v_label using errcode = 'check_violation';
  end if;
  if e.deleted_at is not null then
    raise exception 'expense % is deleted', p_expense_id using errcode = 'check_violation';
  end if;
  if e.base_expense_id is not null then
    raise exception 'expense % already repeats every month', p_expense_id using errcode = 'check_violation';
  end if;
  select slot into v_slot from public.pay_periods where id = e.pay_period_id;

  insert into public.base_expenses (name, default_amount_crc, period_slot, sort_order)
  values (e.name, e.amount_crc, v_slot,
          coalesce((select max(sort_order) + 1 from public.base_expenses where period_slot = v_slot), 1))
  returning id into v_base;

  update public.expenses set base_expense_id = v_base where id = p_expense_id;
  return v_base;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. month_comparison_preview: the previous month (before p_period_start) against the
--    active base expenses minus the exclusions, keyed like month_comparison.
-- ---------------------------------------------------------------------------
create function public.month_comparison_preview(p_period_start date, p_exclude_base_ids uuid[] default '{}')
returns table (
  change              text,
  base_expense_id     uuid,
  name                text,
  slot                smallint,
  previous_amount_crc bigint,
  current_amount_crc  bigint,
  difference_crc      bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with prev_month as (
    select m.id from public.months m
    where m.period_start < p_period_start
    order by m.period_start desc
    limit 1
  ), prev_items as (
    select
      case when e.base_expense_id is not null then 'b:' || e.base_expense_id::text
           else 'n:' || lower(btrim(e.name)) || ':' || pp.slot::text end as key,
      e.base_expense_id, e.name, pp.slot, e.amount_crc, e.sort_order
    from public.expenses e
    join public.pay_periods pp on pp.id = e.pay_period_id
    where e.deleted_at is null and e.month_id = (select id from prev_month)
  ), prev as (
    select key,
           (array_agg(base_expense_id))[1]          as base_expense_id,
           (array_agg(name order by sort_order))[1] as name,
           (array_agg(slot))[1]                     as slot,
           sum(amount_crc)::bigint                  as amount
    from prev_items group by key
  ), cur as (
    select 'b:' || b.id::text as key, b.id as base_expense_id, b.name, b.period_slot as slot,
           b.default_amount_crc as amount
    from public.base_expenses b
    where b.active and not (b.id = any (coalesce(p_exclude_base_ids, '{}')))
  )
  select
    case when p.key is null then 'added' when c.key is null then 'removed' else 'changed' end,
    coalesce(c.base_expense_id, p.base_expense_id),
    coalesce(c.name, p.name),
    coalesce(c.slot, p.slot),
    p.amount,
    c.amount,
    coalesce(c.amount, 0) - coalesce(p.amount, 0)
  from cur c
  full join prev p on p.key = c.key
  where c.key is null or p.key is null or c.amount <> p.amount
  order by 4 desc, 3;
$$;

revoke execute on function
  public.update_base_expense(uuid, text, bigint, smallint, text),
  public.base_expense_impact(uuid, date),
  public.make_expense_repeat(uuid),
  public.month_comparison_preview(date, uuid[])
  from public, anon, authenticated;
grant execute on function
  public.update_base_expense(uuid, text, bigint, smallint, text),
  public.base_expense_impact(uuid, date),
  public.make_expense_repeat(uuid),
  public.month_comparison_preview(date, uuid[])
  to authenticated;
