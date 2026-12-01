-- 0108: fix 0107's double count. A PayProp payout is already the owner's net (rent − the fee PayProp
-- took), so when the month has a PayProp payout the fee is already accounted for and nothing is added
-- back. The add-back applies only when the owner is paid by e-Transfer/other (no PayProp payout).
-- fee_payprop (what PayProp took, for the Payouts page total) is unchanged; fee_payprop_addback is new.
-- Run AFTER 0107. Safe to re-run.

create or replace view public.owner_statement_totals
with (security_invoker = true) as
with x as (
  select s.*,
    least(coalesce(f.amount, 0), s.mgmt_fee + s.mgmt_fee_hst) as fee_pp,
    exists (select 1 from public.owner_payouts o where o.property_id = s.property_id and o.period = s.period and o.method = 'payprop') as has_pp_payout
  from public.owner_statements s
  left join public.mgmt_fee_payprop f on f.property_id = s.property_id and f.period = s.period
)
select x.property_id,
    x.period,
    x.rent_expected,
    x.paid_by_7th,
    x.rent_outstanding,
    x.rent_collected,
    x.last_month_forwarded,
    x.mgmt_fee,
    x.mgmt_fee_hst,
    x.work_orders,
    x.items_total,
    x.paid_out,
    x.fee_billed_separately,
    x.rent_collected + x.last_month_forwarded as gross,
    x.rent_collected + x.last_month_forwarded - x.mgmt_fee - x.mgmt_fee_hst - x.work_orders + x.items_total as net_due,
    x.rent_collected + x.last_month_forwarded - x.mgmt_fee - x.mgmt_fee_hst - x.work_orders + x.items_total - x.paid_out
      + case when x.has_pp_payout then 0 else x.fee_pp end as to_pay,
    x.rent_expected > 0::numeric and x.paid_by_7th >= x.rent_expected as full_by_7th,
    x.fee_pp as fee_payprop,
    case when x.has_pp_payout then 0 else x.fee_pp end as fee_payprop_addback
from x;
