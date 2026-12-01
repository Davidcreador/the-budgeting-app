-- The real amount (actual_amount_crc) exists only on a paid expense.
--
-- * Setting actual_amount_crc on an expense that is not paid is rejected
--   (insert or update), by the trigger below and by a CHECK constraint as a backstop.
-- * Unmarking paid (paid_at value -> null) clears actual_amount_crc in the same update.
--   Nothing is lost: the audit row of that update has the old real amount in `before`,
--   and "Deshacer" on it brings both back.
-- * Unmarking paid while also sending a different real amount is rejected, because the
--   intent is contradictory.

create function public.tg_expenses_actual_when_paid() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.paid_at is null and new.actual_amount_crc is not null then
    if tg_op = 'UPDATE'
       and old.paid_at is not null
       and new.actual_amount_crc is not distinct from old.actual_amount_crc then
      new.actual_amount_crc := null;        -- unmarking paid clears the real amount
    else
      raise exception 'the real amount can only be set on a paid expense'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

create trigger t25_actual_when_paid before insert or update on public.expenses
  for each row execute function public.tg_expenses_actual_when_paid();

revoke execute on function public.tg_expenses_actual_when_paid() from public, anon, authenticated;

alter table public.expenses
  add constraint expenses_actual_only_when_paid
  check (actual_amount_crc is null or paid_at is not null);
