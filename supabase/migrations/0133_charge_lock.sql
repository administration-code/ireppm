-- 0133: The reconciliation month lock also covers rent charges (amount, month, type, tenancy), so a
--           charge in a locked month can't change quietly and shift a tenant's balance.
-- Run AFTER 0132. Safe to re-run.

create or replace function public.guard_locked_period()
returns trigger
language plpgsql
as $function$
declare
  d_old date;
  d_new date;
begin
  if tg_table_name = 'bank_transactions' then
    d_old := case when tg_op <> 'INSERT' then old.posted_on end;
    d_new := case when tg_op <> 'DELETE' then new.posted_on end;
  elsif tg_table_name = 'payments' then
    d_old := case when tg_op <> 'INSERT' then old.received_on end;
    d_new := case when tg_op <> 'DELETE' then new.received_on end;
  elsif tg_table_name = 'owner_payouts' then
    d_old := case when tg_op <> 'INSERT' then old.paid_on end;
    d_new := case when tg_op <> 'DELETE' then new.paid_on end;
  elsif tg_table_name = 'bank_transaction_links' then
    select posted_on into d_old from public.bank_transactions
     where id = case when tg_op = 'DELETE' then old.bank_transaction_id else new.bank_transaction_id end;
    d_new := d_old;
  elsif tg_table_name = 'rent_charges' then
    -- Only what changes a balance is locked; notes like "emailed on" can still be recorded.
    if tg_op = 'UPDATE' and (old.amount, old.period, old.tenancy_id, old.kind) is not distinct from (new.amount, new.period, new.tenancy_id, new.kind) then
      return new;
    end if;
    d_old := case when tg_op <> 'INSERT' then old.period end;
    d_new := case when tg_op <> 'DELETE' then new.period end;
  end if;
  if (d_old is not null and public.is_period_locked(d_old)) or (d_new is not null and public.is_period_locked(d_new)) then
    raise exception '% is reconciled and locked. Unlock that month first.',
      to_char(coalesce(case when d_old is not null and public.is_period_locked(d_old) then d_old end, d_new), 'FMMonth YYYY');
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;

drop trigger if exists rent_charges_lock on public.rent_charges;
create trigger rent_charges_lock before insert or update or delete on public.rent_charges
  for each row execute function public.guard_locked_period();

