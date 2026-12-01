-- 0109: rent due on the 1st isn't arrears until the 2nd.
-- tenancy_balances (used for arrears on the Rent page, Today, the dashboard, owner arrears, N4s and the
-- tenant portal) now counts only charges whose due date has passed (period < today). On the 1st, a
-- tenant shows in arrears only if they already owed from before. Run AFTER 0108. Safe to re-run.

create or replace view public.tenancy_balances as
select t.id as tenancy_id,
    coalesce(c.total, 0::numeric) - coalesce(r.rent_back, 0::numeric) as charged,
    coalesce(p.total, 0::numeric) - coalesce(r.all_back, 0::numeric) as paid,
    coalesce(c.total, 0::numeric) - coalesce(r.rent_back, 0::numeric) - (coalesce(p.total, 0::numeric) - coalesce(r.all_back, 0::numeric)) as balance,
    p.last_paid_on
from public.tenancies t
left join (
  select rent_charges.tenancy_id, sum(rent_charges.amount) as total
  from public.rent_charges
  where rent_charges.period < (now() at time zone 'America/Toronto')::date
  group by rent_charges.tenancy_id
) c on c.tenancy_id = t.id
left join (
  select payments.tenancy_id, sum(payments.amount) as total, max(payments.received_on) as last_paid_on
  from public.payments
  where payments.status = 'matched' and payments.kind = 'rent'
  group by payments.tenancy_id
) p on p.tenancy_id = t.id
left join (
  select refunds.tenancy_id,
    sum(refunds.amount) filter (where refunds.reason = 'rent' and refunds.rent_period < (now() at time zone 'America/Toronto')::date) as rent_back,
    sum(refunds.amount) filter (where refunds.reason = 'overpaid' or refunds.reason = 'rent' and refunds.rent_period < (now() at time zone 'America/Toronto')::date) as all_back
  from public.refunds
  where refunds.recipient = 'tenant' and refunds.reason = any (array['overpaid', 'rent'])
  group by refunds.tenancy_id
) r on r.tenancy_id = t.id;

-- Owner portal arrears: list only months whose due date has passed.
create or replace function public.owner_arrears()
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  select coalesce(jsonb_agg(row order by row->>'address', row->>'unit'), '[]'::jsonb) from (
    select jsonb_build_object(
      'address', pr.address,
      'unit', u.label,
      'tenants', (select jsonb_agg(tt.full_name order by tt.is_primary desc, tt.created_at) from public.tenancy_tenants tt where tt.tenancy_id = t.id),
      'moved_out', t.status = 'ended',
      'balance', greatest(b.balance, 0),
      'last_paid_on', b.last_paid_on,
      'months', (select jsonb_agg(jsonb_build_object('period', rc.period, 'owing', rc.outstanding) order by rc.period)
                   from public.rent_collection rc
                  where rc.tenancy_id = t.id and rc.outstanding > 0
                    and rc.period < (now() at time zone 'America/Toronto')::date),
      'n4s', (select jsonb_agg(jsonb_build_object('served_on', n.served_on, 'effective_date', n.effective_date, 'amount', n.amount, 'status', n.status)
                                order by n.served_on desc)
                from public.notices n where n.tenancy_id = t.id and n.form = 'N4' and n.status not in ('void', 'withdrawn'))
    ) as row
    from public.owners o
    join public.properties pr on pr.owner_id = o.id and not pr.archived
    join public.units u on u.property_id = pr.id
    join public.tenancies t on t.unit_id = u.id
    join public.tenancy_balances b on b.tenancy_id = t.id
    where public.is_owner_account(o.id)
      and (b.balance > 0
           or exists (select 1 from public.notices n where n.tenancy_id = t.id and n.form = 'N4'
                       and n.status in ('served', 'filed_ltb', 'order_issued')))
  ) x
$function$;
