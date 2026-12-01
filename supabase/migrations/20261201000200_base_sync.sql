-- Base expense propagation skips expenses that are paid or were edited by hand.
--
-- expenses.base_synced is true while a base-linked expense's name AND planned amount
-- equal its base expense's current name and default amount. It is maintained only by
-- the trigger below (any value the client sends is overwritten), and recomputed on
-- insert and whenever name, amount_crc or base_expense_id change:
--   * create_month_from_base copies the base values      -> true
--   * a propagated update copies the (already updated) base -> stays true
--   * a hand edit that makes name or amount differ          -> false
--   * a hand edit back to exactly the base values           -> true again
-- Expenses without a base expense are never synced (false).
-- apply_base_expense_change then only touches rows with base_synced and paid_at null.

alter table public.expenses add column base_synced boolean not null default false;

create function public.tg_expenses_base_synced() returns trigger
language plpgsql
security definer    -- reads base_expenses regardless of the caller's RLS; only compares
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and new.name is not distinct from old.name
     and new.amount_crc is not distinct from old.amount_crc
     and new.base_expense_id is not distinct from old.base_expense_id then
    new.base_synced := old.base_synced;      -- nothing relevant changed; ignore client value
    return new;
  end if;

  new.base_synced := coalesce((
    select b.name = new.name and b.default_amount_crc = new.amount_crc
    from public.base_expenses b
    where b.id = new.base_expense_id), false);
  return new;
end;
$$;

-- Runs after t10_fill_month and before t20/t40 (name order).
create trigger t15_base_synced before insert or update on public.expenses
  for each row execute function public.tg_expenses_base_synced();

revoke execute on function public.tg_expenses_base_synced() from public, anon, authenticated;

-- Existing rows (none in production yet: the project has not been deployed). For a database
-- that already holds expenses, rows equal to their base are marked synced without
-- touching updated_at or the audit log: the column is set while the triggers are off.
alter table public.expenses disable trigger user;
update public.expenses e
set base_synced = true
from public.base_expenses b
where b.id = e.base_expense_id and b.name = e.name and b.default_amount_crc = e.amount_crc;
alter table public.expenses enable trigger user;

-- Same signature as before; adds the paid / hand-edited skip.
create or replace function public.apply_base_expense_change(p_base_expense_id uuid, p_from date default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_from  date := coalesce(p_from, date_trunc('month', now() at time zone 'America/Costa_Rica')::date);
  v_count integer;
begin
  update public.expenses e
  set name = b.name,
      amount_crc = b.default_amount_crc
  from public.base_expenses b, public.months m
  where b.id = p_base_expense_id
    and e.base_expense_id = b.id
    and m.id = e.month_id
    and m.closed_at is null
    and m.period_start >= v_from
    and e.deleted_at is null
    and e.paid_at is null          -- already paid: leave as it was paid
    and e.base_synced              -- edited by hand in that month: leave it
    and (e.name is distinct from b.name or e.amount_crc is distinct from b.default_amount_crc);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
