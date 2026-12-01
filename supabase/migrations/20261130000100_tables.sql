-- Core tables for the household budget.
-- Money in colones (CRC) is stored as whole numbers (bigint); USD and rates as numeric.
-- Derived totals are never stored: see the views in a later migration.

create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

-- One row per budget month. period_start is the first day of the budget month
-- (e.g. 2026-12-01 for 'Diciembre 2026', even though its first split is paid on 2026-11-30).
create table public.months (
  id               uuid primary key default gen_random_uuid(),
  label            text not null,
  period_start     date not null unique check (extract(day from period_start) = 1),
  salary_usd       numeric(12,2) not null check (salary_usd >= 0),
  exchange_rate    numeric(10,4) not null check (exchange_rate > 0),   -- planned BAC compra rate
  rate_source      text not null default 'BAC',
  rate_date        date,
  actual_rate      numeric(10,4) check (actual_rate > 0),               -- rate actually received
  actual_rate_date date,
  subs_usd         numeric(12,2),                                       -- informational only, never in totals
  note             text,
  closed_at        timestamptz,
  closed_by        uuid references public.profiles (id),
  created_by       uuid references public.profiles (id) default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- closed_by only makes sense on a closed month
  constraint months_closed_by_only_when_closed check (closed_at is not null or closed_by is null)
);

-- The two expense splits of a month: paid on the 30th and paid on the 15th.
-- Salary arrives once per month; the splits only group expenses.
create table public.pay_periods (
  id         uuid primary key default gen_random_uuid(),
  month_id   uuid not null references public.months (id) on delete restrict,
  pay_date   date not null,
  slot       smallint not null check (slot in (30, 15)),
  sort_order int not null default 0,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (month_id, slot),
  -- target of the composite FK from expenses that keeps expenses.month_id consistent
  unique (id, month_id)
);

-- Template copied into each new month by create_month_from_base().
-- Rows are deactivated (active = false), not deleted.
create table public.base_expenses (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  default_amount_crc bigint not null check (default_amount_crc >= 0),
  period_slot        smallint not null check (period_slot in (30, 15)),
  active             boolean not null default true,
  sort_order         int not null default 0,
  note               text,
  created_by         uuid references public.profiles (id) default auth.uid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table public.expenses (
  id                uuid primary key default gen_random_uuid(),
  pay_period_id     uuid not null,
  -- Denormalised for simple queries and history. If omitted on insert it is filled
  -- from the pay period by trigger; the composite FK below guarantees it matches.
  month_id          uuid not null references public.months (id) on delete restrict,
  name              text not null,
  amount_crc        bigint not null check (amount_crc >= 0),             -- planned
  actual_amount_crc bigint check (actual_amount_crc >= 0),               -- real amount when paid; never overwrites planned
  paid_at           timestamptz,
  funded_by         text not null default 'salary' check (funded_by in ('salary', 'extra')),
  base_expense_id   uuid references public.base_expenses (id) on delete restrict,
  note              text,
  sort_order        int not null default 0,
  deleted_at        timestamptz,                                         -- soft delete only
  created_by        uuid references public.profiles (id) default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (pay_period_id, month_id) references public.pay_periods (id, month_id) on delete restrict
);

create index expenses_month_idx on public.expenses (month_id);
create index expenses_pay_period_idx on public.expenses (pay_period_id);
create index expenses_base_idx on public.expenses (base_expense_id);

-- Extra income is kept apart from the salary base; it never enters "Quedarían".
create table public.extra_income (
  id          uuid primary key default gen_random_uuid(),
  month_id    uuid not null references public.months (id) on delete restrict,
  name        text not null,
  amount_crc  bigint not null check (amount_crc > 0),
  received_on date,
  note        text,
  deleted_at  timestamptz,                                               -- soft delete only
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index extra_income_month_idx on public.extra_income (month_id);

-- Append-only audit log, written only by the audit trigger.
-- No FK to months on purpose: history must outlive the rows it describes.
create table public.changes (
  id         bigint generated always as identity primary key,
  month_id   uuid,                 -- null for base_expenses
  table_name text not null,
  row_id     uuid not null,
  action     text not null check (action in ('created', 'updated', 'deleted', 'restored')),
  before     jsonb,
  after      jsonb,
  changed_by uuid default auth.uid(),
  changed_at timestamptz not null default now()
);

create index changes_month_idx on public.changes (month_id, changed_at);
create index changes_row_idx on public.changes (table_name, row_id);
