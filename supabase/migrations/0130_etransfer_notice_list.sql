-- 0130: Old-address e-Transfer notices. Run AFTER 0129. Safe to re-run.
-- The daily "URGENT: Send rent to payment@ireppm.ca" notices (a Claude scheduled task) now read their
-- list from here. A tenant comes off the list when staff click "Stop Reminders", when they reply, or
-- automatically when one of their e-Transfers arrives at payment@ireppm.ca.
-- Also fills in payments.sent_to for e-Transfers read from the payment@ mailbox since Nov 25, 2026.

create table if not exists public.etransfer_notice_list (
  tenancy_id uuid primary key references public.tenancies (id) on delete cascade,
  first_name text,
  email text not null,
  gmail_thread_id text,
  active boolean not null default true,
  started_on date not null default current_date,
  stopped_at timestamptz,
  stop_reason text check (stop_reason in ('staff', 'paid_new_address', 'replied')),
  stopped_by uuid,
  note text
);
alter table public.etransfer_notice_list enable row level security;
drop policy if exists "etransfer_notice_list: staff all" on public.etransfer_notice_list;
create policy "etransfer_notice_list: staff all" on public.etransfer_notice_list for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.etransfer_notice_list from anon;

-- Stop automatically when a matched e-Transfer from the tenancy arrives at payment@ireppm.ca.
create or replace function public.etransfer_notice_paid()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.tenancy_id is not null and new.method = 'etransfer' and new.status = 'matched'
     and new.sent_to ilike 'payment@ireppm.ca' then
    update public.etransfer_notice_list
       set active = false, stopped_at = now(), stop_reason = 'paid_new_address',
           note = coalesce(note || ' · ', '') || 'Paid ' || new.amount || ' to payment@ireppm.ca on ' || new.received_on
     where tenancy_id = new.tenancy_id and active;
  end if;
  return new;
end;
$$;
drop trigger if exists payments_etransfer_notice_paid on public.payments;
create trigger payments_etransfer_notice_paid after insert or update of tenancy_id, status, sent_to on public.payments
  for each row execute function public.etransfer_notice_paid();

-- e-Transfers read from the payment@ireppm.ca mailbox since Nov 25 were sent there (the old address's
-- notices carry ireppm@ireprealty.com). Older ones can't be told apart and stay blank.
update public.payments set sent_to = 'payment@ireppm.ca'
 where sent_to is null and source = 'interac_email' and method = 'etransfer' and received_on >= '2026-11-25';

-- The four tenants on the notice list since Nov 25.
insert into public.etransfer_notice_list (tenancy_id, first_name, email, gmail_thread_id, active, started_on, stopped_at, stop_reason, note) values
  ('4dc95f86-7c46-4291-8030-bd5adec30770', 'Marisa', 'marisamejia120@gmail.com', '1a21551a558e2fc5', false, '2026-11-25', now(), 'replied', '3219 Rosebriar Rd'),
  ('c70403a3-505e-4f15-ae73-9f2b5f0d3102', 'Terrance', 'bekololaborde@gmail.com', '1a21551de9efd643', false, '2026-11-25', now(), 'replied', '523 Caron Ave, Room 2'),
  ('10e60617-6477-4673-8745-e14212cb73bf', 'Christine', '1bryanchr@gmail.com', '1a21551c070c2887', true, '2026-11-25', null, null, '634 Tournier St, Lower'),
  ('ed81d79a-c818-4d3d-8edb-748453e0c9cb', 'Muhammad', 'ashirrauf2002@yahoo.com', '1a21551faa9afb3b', true, '2026-11-25', null, null, '538-540 Elm Ave, Lower')
on conflict (tenancy_id) do nothing;

-- Christine (Dec 4) and Muhammad (Dec 1) have already paid to payment@ireppm.ca: off the list.
update public.etransfer_notice_list l
   set active = false, stopped_at = now(), stop_reason = 'paid_new_address',
       note = coalesce(l.note || ' · ', '') || 'Paid ' || p.amount || ' to payment@ireppm.ca on ' || p.received_on
  from (select distinct on (tenancy_id) tenancy_id, amount, received_on from public.payments
         where method = 'etransfer' and status = 'matched' and sent_to ilike 'payment@ireppm.ca' and received_on >= '2026-11-25'
         order by tenancy_id, received_on) p
 where p.tenancy_id = l.tenancy_id and l.active;
