-- 0120: leasing fees and work orders stay on their month while that month still has "Still to pay".
-- Only when the month is fully paid out (Still to pay = $0) do they move to the next month's statement.
--   * Leasing fees: on insert, a fee for a month with payouts recorded and nothing left to pay moves on.
--   * Work orders: the statement month is set once, when the work order is completed (statement_period).
--     Completed after the month was fully paid out → next month; otherwise the completion month.
--     Existing completed work orders keep the month they're on now.
-- Run AFTER 0119. Safe to re-run.

-- Leasing fees ---------------------------------------------------------------------------------------
create or replace function public.leasing_fee_after_payout()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  i int := 0;
begin
  while i < 6
    and exists (select 1 from public.owner_payouts o where o.property_id = new.property_id and o.period = new.period)
    and coalesce((select t.to_pay from public.owner_statement_totals t where t.property_id = new.property_id and t.period = new.period), 1) <= 0.005
  loop
    new.period := (new.period + interval '1 month')::date;
    i := i + 1;
  end loop;
  return new;
end;
$$;

-- Work orders -----------------------------------------------------------------------------------------
alter table public.maintenance_requests add column if not exists statement_period date;

-- Freeze the month every existing owner-charged work order is on today (before the trigger exists).
drop trigger if exists maintenance_statement_period on public.maintenance_requests;
update public.maintenance_requests m
   set statement_period = public.work_order_month(u.property_id, coalesce(m.completed_at, m.updated_at))
  from public.units u
 where u.id = m.unit_id and m.status = 'completed' and m.charge_to = 'owner' and coalesce(m.actual_cost, 0) > 0 and m.statement_period is null;

create or replace function public.maintenance_statement_period()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  prop uuid;
  m date;
  i int := 0;
begin
  if new.status is distinct from 'completed' then
    new.statement_period := null;
    return new;
  end if;
  if new.statement_period is not null and (tg_op = 'INSERT' or new.completed_at is not distinct from old.completed_at) then
    return new;
  end if;
  select property_id into prop from public.units where id = new.unit_id;
  m := date_trunc('month', coalesce(new.completed_at, now()) at time zone 'America/Toronto')::date;
  if m >= date '2026-11-01' then
    while i < 6
      and exists (select 1 from public.owner_payouts o where o.property_id = prop and o.period = m)
      and coalesce((select t.to_pay from public.owner_statement_totals t where t.property_id = prop and t.period = m), 1) <= 0.005
    loop
      m := (m + interval '1 month')::date;
      i := i + 1;
    end loop;
  end if;
  new.statement_period := m;
  return new;
end;
$$;
create trigger maintenance_statement_period before insert or update on public.maintenance_requests
  for each row execute function public.maintenance_statement_period();

-- Statements use the stored month (falling back to the old rule for anything without one).
do $$
declare
  old_expr text := 'work_order_month(u.property_id, COALESCE(m.completed_at, m.updated_at))';
  new_expr text := 'COALESCE(m.statement_period, work_order_month(u.property_id, COALESCE(m.completed_at, m.updated_at)))';
  d text;
begin
  d := pg_get_viewdef('public.owner_statements'::regclass, true);
  if position('m.statement_period' in d) = 0 then
    if position(old_expr in d) = 0 then raise exception 'owner_statements: work-order month expression not found'; end if;
    execute 'create or replace view public.owner_statements with (security_invoker = true) as ' || replace(d, old_expr, new_expr);
  end if;
  d := pg_get_viewdef('public.owner_statement_work_orders'::regclass, true);
  if position('m.statement_period' in d) = 0 then
    if position(old_expr in d) = 0 then raise exception 'owner_statement_work_orders: work-order month expression not found'; end if;
    execute 'create or replace view public.owner_statement_work_orders with (security_invoker = true) as ' || replace(d, old_expr, new_expr);
  end if;
end $$;
