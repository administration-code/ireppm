-- 0124: Utilities are tracked separately from rent. Run AFTER 0123. Safe to re-run.
--  * New charge and payment kind 'utility' (a tenant's share of a utility bill, and what they pay toward it).
--  * Utility charges no longer count toward rent arrears (tenancy_balances, rent_collection), so utility
--    money owed doesn't make a tenant look behind on rent, and rent payments aren't used up by utility bills.
--  * utility_collection: each utility charge with what's been paid toward it (oldest first) and what's left.
--  * Utility payments pass to the landlord: a separate "utilities_collected" amount on the owner statement,
--    added to Net due and To pay (no management fee on it).
--  * Khushal's and Zaza/Ibrahim's ENWIN shares (Dec 2026) move from "other" to "utility", due Dec 14.

alter table public.rent_charges drop constraint if exists rent_charges_kind_check;
alter table public.rent_charges add constraint rent_charges_kind_check
  check (kind in ('rent', 'opening_balance', 'chargeback', 'fee', 'other', 'utility'));
alter table public.rent_charges add column if not exists due_on date;

alter table public.payments drop constraint if exists payments_kind_check;
alter table public.payments add constraint payments_kind_check
  check (kind in ('rent', 'last_month_rent', 'key_deposit', 'other', 'utility'));

update public.rent_charges
   set kind = 'utility', due_on = coalesce(due_on, date '2026-12-14')
 where id in ('8f6ccfe1-68ad-409a-82b2-c54138f5520b', 'cb8497c1-bee2-4f50-97fe-d92f223b1812')
   and kind = 'other';

do $$
declare
  d text;
  a text;
  b text;
begin
  -- Rent balances: leave utility charges out.
  d := pg_get_viewdef('public.tenancy_balances'::regclass, true);
  if position('utility' in d) = 0 then
    a := 'WHERE rent_charges.period < (now() AT TIME ZONE ''America/Toronto''::text)::date';
    if position(a in d) = 0 then raise exception 'tenancy_balances: charge filter not found'; end if;
    execute 'create or replace view public.tenancy_balances as ' || replace(d, a, a || ' AND rent_charges.kind <> ''utility''::text');
  end if;

  -- Rent collection: utility charges don't take rent payments first.
  d := pg_get_viewdef('public.rent_collection'::regclass, true);
  if position('utility' in d) = 0 then
    a := E'JOIN units u ON u.id = t.unit_id\n        ), cum AS (';
    if position(a in d) = 0 then raise exception 'rent_collection: charges CTE not found'; end if;
    execute 'create or replace view public.rent_collection with (security_invoker = true) as '
      || replace(d, a, E'JOIN units u ON u.id = t.unit_id\n          WHERE c.kind <> ''utility''::text\n        ), cum AS (');
  end if;

  -- Owner statements: utilities collected, passed to the landlord.
  d := pg_get_viewdef('public.owner_statements'::regclass, true);
  if position('utilities_collected' in d) = 0 then
    a := E'    pr.fee_billed_separately\n   FROM properties pr';
    if position(a in d) = 0 then raise exception 'owner_statements: last column not found'; end if;
    b := E'    pr.fee_billed_separately,\n    COALESCE(( SELECT sum(x.amount) AS sum\n           FROM pay x\n          WHERE x.property_id = pr.id AND x.month = mo.month AND x.kind = ''utility''::text AND (x.method <> ALL (ARRAY[''last_month_applied''::text, ''paid_to_owner''::text, ''opening_credit''::text]))), 0::numeric) AS utilities_collected\n   FROM properties pr';
    execute 'create or replace view public.owner_statements with (security_invoker = true) as ' || replace(d, a, b);
  end if;

  d := pg_get_viewdef('public.owner_statement_totals'::regclass, true);
  if position('utilities_collected' in d) = 0 then
    a := E'            s.fee_billed_separately,\n';
    if position(a in d) = 0 then raise exception 'owner_statement_totals: x columns not found'; end if;
    d := replace(d, a, a || E'            s.utilities_collected,\n');
    a := 'rent_collected + last_month_forwarded - mgmt_fee';
    if position(a in d) = 0 then raise exception 'owner_statement_totals: net_due not found'; end if;
    d := replace(d, a, 'rent_collected + last_month_forwarded + utilities_collected - mgmt_fee');
    a := E'END AS fee_payprop_addback\n   FROM x';
    if position(a in d) = 0 then raise exception 'owner_statement_totals: last column not found'; end if;
    d := replace(d, a, E'END AS fee_payprop_addback,\n    utilities_collected\n   FROM x');
    execute 'create or replace view public.owner_statement_totals with (security_invoker = true) as ' || d;
  end if;

  d := pg_get_viewdef('public.owner_statement_payments'::regclass, true);
  if position('utility' in d) = 0 then
    a := 'ARRAY[''rent''::text, ''last_month_rent''::text]';
    if position(a in d) = 0 then raise exception 'owner_statement_payments: kinds not found'; end if;
    execute 'create or replace view public.owner_statement_payments with (security_invoker = true) as '
      || replace(d, a, 'ARRAY[''rent''::text, ''last_month_rent''::text, ''utility''::text]');
  end if;
end;
$$;

-- Each utility charge, what's been paid toward it (utility payments, oldest charge first) and what's left.
create or replace view public.utility_collection with (security_invoker = true) as
with ch as (
  select c.id, c.tenancy_id, u.property_id, c.period, c.due_on, c.description, c.amount,
         coalesce(sum(c.amount) over (partition by c.tenancy_id order by coalesce(c.due_on, c.period), c.period, c.id
                                      rows between unbounded preceding and 1 preceding), 0) as before
    from public.rent_charges c
    join public.tenancies t on t.id = c.tenancy_id
    join public.units u on u.id = t.unit_id
   where c.kind = 'utility'
), pt as (
  select tenancy_id, sum(amount) as total, max(received_on) as last_paid_on
    from public.payments
   where status = 'matched' and kind = 'utility'
   group by tenancy_id
)
select ch.id, ch.tenancy_id, ch.property_id, ch.period, ch.due_on, ch.description, ch.amount,
       least(greatest(coalesce(pt.total, 0) - ch.before, 0), ch.amount)::numeric(10,2) as paid,
       (ch.amount - least(greatest(coalesce(pt.total, 0) - ch.before, 0), ch.amount))::numeric(10,2) as outstanding,
       pt.last_paid_on
  from ch
  left join pt on pt.tenancy_id = ch.tenancy_id;
