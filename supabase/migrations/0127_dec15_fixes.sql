-- 0127: Dec 15 fixes. Run AFTER 0126. Safe to re-run.
--  * Unmatched Emails: an address can be linked to a unit (a lease out for signature, or an occupant who
--    isn't on the lease): email_address_rules.unit_id.
--  * Utility charges: rent_charges.notified_at (when the tenant was emailed their share), and an editable
--    "utility_share" email template.
--  * Commissions & Loans: each leasing fee's shares can be paid one fee at a time, by e-Transfer etc. or
--    applied to a staff pay deduction (e.g. Chuck's share applied to Joel's rent taken off his pay).

-- Unmatched Emails → unit.
alter table public.email_address_rules add column if not exists unit_id uuid references public.units (id) on delete cascade;
alter table public.email_address_rules drop constraint if exists email_address_rules_check;
do $$
declare c text;
begin
  -- The "who it's for" check (tenant needs a tenancy, …): allow a tenant rule with a unit instead.
  for c in select conname from pg_constraint where conrelid = 'public.email_address_rules'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) ilike '%tenancy_id IS NOT NULL%' loop
    execute format('alter table public.email_address_rules drop constraint %I', c);
  end loop;
end;
$$;
alter table public.email_address_rules add constraint email_address_rules_target_check check (
  (party_kind = 'tenant' and (tenancy_id is not null or unit_id is not null))
  or (party_kind = 'landlord' and owner_id is not null)
  or (party_kind = 'applicant' and application_id is not null)
  or (party_kind = 'partner' and partner_id is not null)
  or (party_kind = 'lead' and lead_id is not null)
  or party_kind = 'ignored');

-- Utility emails.
alter table public.rent_charges add column if not exists notified_at timestamptz;
insert into public.email_templates (key, name, audience, subject, body, sort_order)
values (
  'utility_share',
  'Utilities: your share of a bill',
  'tenant',
  'Your share of the {{bill}}: {{amount}}, due {{due_date}}',
  E'Hi {{first_names}},\n\nYour share of the {{bill}} for {{address}}{{unit_suffix}} is {{amount}}, due {{due_date}}.\n\nPlease send it by e-Transfer to {{payment_email}} with "Utilities" in the message. It''s kept separate from your rent.\n\nIf you have any questions, just reply to this email.\n\nThank you,\nIRep Property Management',
  97
)
on conflict (key) do nothing;

-- Per-fee commission payouts.
alter table public.commission_payments add column if not exists statement_item_id uuid;
alter table public.commission_payments add column if not exists invoice_line_id uuid;
alter table public.commission_payments add column if not exists deduction_id uuid references public.staff_pay_deductions (id) on delete set null;
alter table public.commission_payments drop constraint if exists commission_payments_method_check;
alter table public.commission_payments add constraint commission_payments_method_check
  check (method in ('etransfer', 'cheque', 'cash', 'other', 'deduction'));
alter table public.loan_repayments add column if not exists statement_item_id uuid;
alter table public.loan_repayments add column if not exists invoice_line_id uuid;
alter table public.staff_pay_deductions add column if not exists applied numeric(10,2) not null default 0;

-- Pay one person's share of one leasing fee: their commission (paid to them, or applied to a staff pay
-- deduction) and their loan share (recorded as a loan repayment). Once per fee and person.
create or replace function public.pay_leasing_fee_share(
  p_statement_item_id uuid, p_invoice_line_id uuid, p_person text, p_paid_on date,
  p_method text default 'etransfer', p_deduction_id uuid default null, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s record;
  com numeric;
  loan numeric;
  d record;
  left_on numeric;
begin
  if not public.is_staff() and auth.uid() is not null then raise exception 'Staff only'; end if;
  if p_person not in ('Rishi', 'Chuck') then raise exception 'Choose Rishi or Chuck.'; end if;
  select * into s from public.leasing_fee_splits
   where (p_statement_item_id is not null and statement_item_id = p_statement_item_id)
      or (p_invoice_line_id is not null and invoice_line_id = p_invoice_line_id)
   limit 1;
  if not found then raise exception 'That leasing fee wasn''t found.'; end if;
  if exists (select 1 from public.commission_payments
              where person = p_person
                and ((p_statement_item_id is not null and statement_item_id = p_statement_item_id)
                  or (p_invoice_line_id is not null and invoice_line_id = p_invoice_line_id))) then
    raise exception '%''s share of this fee is already recorded.', p_person;
  end if;
  com := case when p_person = 'Rishi' then s.rishi_commission else s.chuck_commission end;
  loan := case when p_person = 'Rishi' then s.rishi_loan else s.chuck_loan end;

  if p_method = 'deduction' then
    select * into d from public.staff_pay_deductions where id = p_deduction_id for update;
    if not found then raise exception 'Choose the deduction to apply it to.'; end if;
    if lower(d.person) <> lower(p_person) then raise exception 'That deduction is for someone else.'; end if;
    left_on := d.amount - d.applied;
    if left_on <= 0 then raise exception 'That deduction is already covered.'; end if;
    if com > left_on + 0.005 then
      raise exception 'The share (%) is more than what''s left on that deduction (%). Pay it another way, or record the rest separately.', com, left_on;
    end if;
    update public.staff_pay_deductions
       set applied = applied + com,
           deducted_on = case when applied + com >= amount - 0.005 then p_paid_on else deducted_on end
     where id = d.id;
  end if;

  if com > 0 then
    insert into public.commission_payments (person, paid_on, period, amount, method, note, statement_item_id, invoice_line_id, deduction_id)
    values (p_person, p_paid_on, s.period, com, p_method,
            coalesce(p_note, case when p_method = 'deduction' then 'Applied to staff pay deduction' end),
            s.statement_item_id, s.invoice_line_id, case when p_method = 'deduction' then p_deduction_id end);
  end if;
  if loan > 0 then
    insert into public.loan_repayments (loan_id, paid_on, period, amount, note, statement_item_id, invoice_line_id)
    select id, p_paid_on, s.period, loan, coalesce(p_note, 'Leasing fee: ' || coalesce(s.description, s.address)), s.statement_item_id, s.invoice_line_id
      from public.shareholder_loans where person = p_person;
  end if;
  return jsonb_build_object('commission', com, 'loan', loan);
end;
$$;
revoke execute on function public.pay_leasing_fee_share(uuid, uuid, text, date, text, uuid, text) from public, anon;
grant execute on function public.pay_leasing_fee_share(uuid, uuid, text, date, text, uuid, text) to authenticated;
