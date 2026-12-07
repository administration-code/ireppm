-- 0125: "No leasing fee" on a tenancy, and last month's rent top-ups as their own charge. Run AFTER 0124.
-- Safe to re-run.
--  * tenancies.no_leasing_fee: why no leasing fee is charged (roommate replacement, tenant found by others,
--    waived). The automatic job and the statement helper skip these tenancies.
--  * Deleting a tenancy's leasing fee (a statement line, or an automatic draft invoice) marks the tenancy
--    "deleted", so the daily job doesn't add it back.
--  * 4033 Howard Room 6 (Obinna Abaniwu): no leasing fee, tenant found by others.
--  * New charge kind 'lmr_topup' (last month's rent deposit top-up): not rent, so it's left out of rent
--    arrears and N4s, and it's cleared by Last month's rent deposit payments (lmr_topup_collection).

alter table public.tenancies add column if not exists no_leasing_fee text;
alter table public.tenancies drop constraint if exists tenancies_no_leasing_fee_check;
alter table public.tenancies add constraint tenancies_no_leasing_fee_check
  check (no_leasing_fee is null or no_leasing_fee in ('roommate', 'found_by_others', 'waived', 'deleted'));

update public.tenancies set no_leasing_fee = 'found_by_others'
 where id = 'def5061a-1cbc-4aa2-acea-38df31e00af5' and no_leasing_fee is null;

create or replace function public.leasing_fee_deleted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  tid uuid;
begin
  if tg_table_name = 'statement_items' then
    if old.kind <> 'leasing_fee' or old.tenancy_id is null then return old; end if;
    tid := old.tenancy_id;
    -- Moving a fee (delete and re-add) leaves another line for the tenancy: nothing to remember then.
    if exists (select 1 from public.statement_items where kind = 'leasing_fee' and tenancy_id = tid and id <> old.id) then return old; end if;
  else
    tid := (regexp_match(coalesce(old.staff_note, ''), 'auto-leasing:([0-9a-f-]{36})'))[1]::uuid;
    if tid is null then return old; end if;
  end if;
  update public.tenancies set no_leasing_fee = 'deleted' where id = tid and no_leasing_fee is null;
  return old;
end;
$$;
drop trigger if exists leasing_fee_deleted on public.statement_items;
create trigger leasing_fee_deleted after delete on public.statement_items
  for each row execute function public.leasing_fee_deleted();
drop trigger if exists leasing_fee_deleted on public.invoices;
create trigger leasing_fee_deleted after delete on public.invoices
  for each row execute function public.leasing_fee_deleted();

-- Last month's rent top-ups.
alter table public.rent_charges drop constraint if exists rent_charges_kind_check;
alter table public.rent_charges add constraint rent_charges_kind_check
  check (kind in ('rent', 'opening_balance', 'chargeback', 'fee', 'other', 'utility', 'lmr_topup'));

do $$
declare
  d text;
  a text;
begin
  d := pg_get_viewdef('public.tenancy_balances'::regclass, true);
  if position('lmr_topup' in d) = 0 then
    a := 'rent_charges.kind <> ''utility''::text';
    if position(a in d) = 0 then raise exception 'tenancy_balances: run 0124 first'; end if;
    execute 'create or replace view public.tenancy_balances as '
      || replace(d, a, '(rent_charges.kind <> ALL (ARRAY[''utility''::text, ''lmr_topup''::text]))');
  end if;
  d := pg_get_viewdef('public.rent_collection'::regclass, true);
  if position('lmr_topup' in d) = 0 then
    a := 'WHERE c.kind <> ''utility''::text';
    if position(a in d) = 0 then raise exception 'rent_collection: run 0124 first'; end if;
    execute 'create or replace view public.rent_collection with (security_invoker = true) as '
      || replace(d, a, 'WHERE (c.kind <> ALL (ARRAY[''utility''::text, ''lmr_topup''::text]))');
  end if;
end;
$$;

-- Each top-up and what's been paid toward it: Last month's rent deposit payments received from 30 days
-- before the first top-up was added (so the tenancy's original deposit doesn't count), oldest top-up first.
create or replace view public.lmr_topup_collection with (security_invoker = true) as
with ch as (
  select c.id, c.tenancy_id, u.property_id, c.period, c.description, c.amount, c.created_at,
         coalesce(sum(c.amount) over (partition by c.tenancy_id order by c.period, c.created_at, c.id
                                      rows between unbounded preceding and 1 preceding), 0) as before,
         min(c.created_at) over (partition by c.tenancy_id) as first_at
    from public.rent_charges c
    join public.tenancies t on t.id = c.tenancy_id
    join public.units u on u.id = t.unit_id
   where c.kind = 'lmr_topup'
), pt as (
  select ch.tenancy_id, coalesce(sum(p.amount), 0) as total, max(p.received_on) as last_paid_on
    from (select distinct tenancy_id, first_at from ch) ch
    left join public.payments p
      on p.tenancy_id = ch.tenancy_id and p.status = 'matched' and p.kind = 'last_month_rent'
     and p.method <> 'last_month_applied'
     and p.received_on >= ((ch.first_at at time zone 'America/Toronto')::date - 30)
   group by ch.tenancy_id
)
select ch.id, ch.tenancy_id, ch.property_id, ch.period, ch.description, ch.amount,
       least(greatest(coalesce(pt.total, 0) - ch.before, 0), ch.amount)::numeric(10,2) as paid,
       (ch.amount - least(greatest(coalesce(pt.total, 0) - ch.before, 0), ch.amount))::numeric(10,2) as outstanding,
       pt.last_paid_on
  from ch
  left join pt on pt.tenancy_id = ch.tenancy_id;
