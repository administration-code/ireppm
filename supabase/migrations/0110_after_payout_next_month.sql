-- 0110: charges added after a month's payout has gone out come off the NEXT month's payout.
--   * Work orders: a work order completed after the first payout for its completion month was recorded
--     goes on the following month's statement (from Nov 2026 on; earlier months are left as they were).
--   * Leasing fees: a leasing fee added to a month that already has a payout recorded is saved on the
--     next month that has no payout yet (usually the month the tenancy starts).
-- Run AFTER 0109. Safe to re-run.

create or replace function public.work_order_month(p_property uuid, p_done timestamptz)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_done is not null
     and (p_done at time zone 'America/Toronto')::date >= date '2026-11-01'
     and exists (select 1 from public.owner_payouts o
                  where o.property_id = p_property
                    and o.period = date_trunc('month', p_done at time zone 'America/Toronto')::date
                    and o.created_at < p_done)
    then (date_trunc('month', p_done at time zone 'America/Toronto') + interval '1 month')::date
    else date_trunc('month', p_done at time zone 'America/Toronto')::date
  end
$$;

-- Swap the work-order month in owner_statements and owner_statement_work_orders (everything else unchanged).
do $$
declare
  old_expr text := 'date_trunc(''month''::text, (COALESCE(m.completed_at, m.updated_at) AT TIME ZONE ''America/Toronto''::text))::date';
  new_expr text := 'public.work_order_month(u.property_id, COALESCE(m.completed_at, m.updated_at))';
  d text;
begin
  d := pg_get_viewdef('public.owner_statements'::regclass, true);
  if position('work_order_month' in d) = 0 then
    if position(old_expr in d) = 0 then raise exception 'owner_statements: work-order month expression not found'; end if;
    execute 'create or replace view public.owner_statements with (security_invoker = true) as ' || replace(d, old_expr, new_expr);
  end if;
  d := pg_get_viewdef('public.owner_statement_work_orders'::regclass, true);
  if position('work_order_month' in d) = 0 then
    if position(old_expr in d) = 0 then raise exception 'owner_statement_work_orders: work-order month expression not found'; end if;
    execute 'create or replace view public.owner_statement_work_orders with (security_invoker = true) as ' || replace(d, old_expr, new_expr);
  end if;
end $$;

-- Leasing fees added to a month that's already paid out move to the next unpaid month.
create or replace function public.leasing_fee_after_payout()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  i int := 0;
begin
  while i < 6 and exists (select 1 from public.owner_payouts o where o.property_id = new.property_id and o.period = new.period) loop
    new.period := (new.period + interval '1 month')::date;
    i := i + 1;
  end loop;
  return new;
end;
$$;
drop trigger if exists statement_items_leasing_after_payout on public.statement_items;
create trigger statement_items_leasing_after_payout before insert on public.statement_items
  for each row when (new.kind = 'leasing_fee') execute function public.leasing_fee_after_payout();
