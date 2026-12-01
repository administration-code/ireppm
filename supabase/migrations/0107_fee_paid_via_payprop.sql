-- 0107: management fee "Paid via PayProp".
-- When PayProp takes IRep's management fee (full or part) in a payout run, staff record it on that
-- month's landlord statement. The fee still shows on the statement, but the part PayProp took is no
-- longer deducted from what's left to pay by e-Transfer (it was already taken from the PayProp payout).
-- Rule: a fee PayProp takes in a payout run belongs to the payout month being processed
-- (the Dec 1 release covers December's fee).
-- Run AFTER 0106. Safe to re-run.

create table if not exists public.mgmt_fee_payprop (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  period date not null,                       -- the statement month (first of the month)
  amount numeric(12, 2) not null check (amount > 0),  -- fee + HST PayProp took
  paid_on date not null,
  reference text,                             -- PayProp reference
  note text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  unique (property_id, period)
);
alter table public.mgmt_fee_payprop enable row level security;
drop policy if exists "mgmt_fee_payprop: staff all" on public.mgmt_fee_payprop;
create policy "mgmt_fee_payprop: staff all" on public.mgmt_fee_payprop for all using (public.is_staff()) with check (public.is_staff());

-- Same view as before; to_pay adds back what PayProp took (never more than the month's fee + HST),
-- and fee_payprop is a new last column.
create or replace view public.owner_statement_totals
with (security_invoker = true) as
select s.property_id,
    s.period,
    s.rent_expected,
    s.paid_by_7th,
    s.rent_outstanding,
    s.rent_collected,
    s.last_month_forwarded,
    s.mgmt_fee,
    s.mgmt_fee_hst,
    s.work_orders,
    s.items_total,
    s.paid_out,
    s.fee_billed_separately,
    s.rent_collected + s.last_month_forwarded as gross,
    s.rent_collected + s.last_month_forwarded - s.mgmt_fee - s.mgmt_fee_hst - s.work_orders + s.items_total as net_due,
    s.rent_collected + s.last_month_forwarded - s.mgmt_fee - s.mgmt_fee_hst - s.work_orders + s.items_total - s.paid_out
      + least(coalesce(f.amount, 0), s.mgmt_fee + s.mgmt_fee_hst) as to_pay,
    s.rent_expected > 0::numeric and s.paid_by_7th >= s.rent_expected as full_by_7th,
    least(coalesce(f.amount, 0), s.mgmt_fee + s.mgmt_fee_hst) as fee_payprop
from public.owner_statements s
left join public.mgmt_fee_payprop f on f.property_id = s.property_id and f.period = s.period;
