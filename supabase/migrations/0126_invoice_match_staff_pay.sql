-- 0126: match an e-Transfer to an invoice, and rent paid by a deduction from staff pay. Run AFTER 0125.
-- Safe to re-run.
--  * payments.invoice_id: the invoice an e-Transfer paid (the payment is set aside from rent, like Ignore,
--    and the invoice is marked paid). Bud Vasudeva's $706.25 (INV-00001) is linked.
--  * Payment method 'staff_pay' ("Deducted from staff pay") with payments.staff_person (chuck or rishi).
--    It counts as rent paid. No money reaches the bank, so bank reconciliation doesn't expect it.
--  * staff_pay_deductions: one per staff-pay payment, kept in step automatically, listed on Commissions &
--    Loans until it's marked taken off that person's pay.

alter table public.payments add column if not exists invoice_id uuid references public.invoices (id) on delete set null;

update public.payments p
   set invoice_id = i.id
  from public.invoices i
 where p.id = '7bdad8d5-c741-4d43-9d2f-65d0eb6704d6' and i.invoice_no = 1 and p.invoice_id is null;

alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments add constraint payments_method_check check (method in (
  'etransfer', 'payprop', 'cash', 'direct_deposit', 'cheque', 'last_month_applied', 'paid_to_owner', 'opening_credit',
  'other', 'staff_pay'));
alter table public.payments add column if not exists staff_person text;
alter table public.payments drop constraint if exists payments_staff_person_check;
alter table public.payments add constraint payments_staff_person_check
  check (staff_person is null or staff_person in ('chuck', 'rishi'));

create table if not exists public.staff_pay_deductions (
  id uuid primary key default gen_random_uuid(),
  person text not null check (person in ('chuck', 'rishi')),
  payment_id uuid not null unique references public.payments (id) on delete cascade,
  amount numeric(10,2) not null,
  note text,
  deducted_on date,
  created_at timestamptz not null default now()
);
alter table public.staff_pay_deductions enable row level security;
drop policy if exists "staff_pay_deductions: staff all" on public.staff_pay_deductions;
create policy "staff_pay_deductions: staff all" on public.staff_pay_deductions
  for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.staff_pay_deductions from anon;

-- Keep the deduction in step with the payment (amount, person). One already taken off pay isn't changed.
create or replace function public.staff_pay_deduction_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  label text;
begin
  if new.method = 'staff_pay' and new.status = 'matched' and new.staff_person is not null then
    select concat_ws(', ', string_agg(tt.full_name, ' & '), u.label, pr.address) into label
      from public.tenancies t
      join public.units u on u.id = t.unit_id
      join public.properties pr on pr.id = u.property_id
      left join public.tenancy_tenants tt on tt.tenancy_id = t.id
     where t.id = new.tenancy_id
     group by u.label, pr.address;
    insert into public.staff_pay_deductions (person, payment_id, amount, note)
    values (new.staff_person, new.id, new.amount,
            'Rent for ' || coalesce(label, 'a tenancy') || coalesce(', ' || to_char(new.period, 'Mon YYYY'), ''))
    on conflict (payment_id) do update
       set person = excluded.person, amount = excluded.amount, note = excluded.note
     where public.staff_pay_deductions.deducted_on is null;
  else
    delete from public.staff_pay_deductions where payment_id = new.id and deducted_on is null;
  end if;
  return new;
end;
$$;
drop trigger if exists staff_pay_deduction_sync on public.payments;
create trigger staff_pay_deduction_sync after insert or update of method, status, staff_person, amount, period, tenancy_id
  on public.payments for each row execute function public.staff_pay_deduction_sync();
