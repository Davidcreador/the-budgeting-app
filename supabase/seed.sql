-- Base expenses from the notebook (amounts in colones).
-- Users and months are not seeded: they need real Supabase Auth users.

insert into public.base_expenses (name, default_amount_crc, period_slot, sort_order) values
  -- paid on the 30th
  ('Hanna',     420000, 30, 1),
  ('Casa',      100000, 30, 2),
  ('Agua',       48800, 30, 3),
  ('Cel David',  12000, 30, 4),
  ('Cel Pau',    54000, 30, 5),
  ('Internet',   27000, 30, 6),
  ('Comida',    130000, 30, 7),
  ('Carne',      40000, 30, 8),
  ('Feria',      30000, 30, 9),
  -- paid on the 15th
  ('Comida',    130000, 15, 1),
  ('Carne',      40000, 15, 2),
  ('Feria',      25000, 15, 3);

-- Example, run as a signed-in household member (created_by comes from auth.uid()):
--
-- select public.create_month_from_base(
--   p_label         => 'Diciembre 2026',
--   p_period_start  => '2026-12-01',
--   p_salary_usd    => 3975,
--   p_exchange_rate => 436,
--   p_rate_date     => '2026-11-30',
--   p_pay_date_30   => '2026-11-30',
--   p_pay_date_15   => '2026-12-15'
-- );
--
-- month_summary then shows salary_crc_planned = 3975 * 436 = 1733100.

-- ---------------------------------------------------------------------------
-- Email allowlist (second lock behind invite-only sign-up). Ships EMPTY on purpose:
-- only allowlisted emails get a profile, i.e. access. The owner runs this ONCE in the
-- Supabase SQL editor, with the two real addresses, BEFORE inviting the users:
--
-- insert into public.allowed_emails (email, name) values
--   ('<EMAIL_DE_DAVID>', 'David'),
--   ('<EMAIL_DE_PAU>',   'Pau');
-- ---------------------------------------------------------------------------
