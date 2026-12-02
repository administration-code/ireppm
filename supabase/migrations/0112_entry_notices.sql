-- 0112: Chuck's "Give 24-Hour Notice" for maintenance visits (Ontario RTA s. 27: written notice at
-- least 24 hours ahead, entry between 8 a.m. and 8 p.m., with the reason and time).
-- scheduled_for is the start of the visit window; these add the end, who was told, and how.
-- Run AFTER 0111. Safe to re-run.
alter table public.maintenance_requests add column if not exists entry_window_end timestamptz;
alter table public.maintenance_requests add column if not exists entry_notice_to text[];
alter table public.maintenance_requests add column if not exists entry_notice_method text;
alter table public.maintenance_requests add column if not exists entry_notice_count int not null default 0;
alter table public.maintenance_requests drop constraint if exists maintenance_requests_entry_notice_method_check;
alter table public.maintenance_requests add constraint maintenance_requests_entry_notice_method_check
  check (entry_notice_method is null or entry_notice_method in ('email', 'posted', 'email_and_posted'));

-- Also in 0112: a signed N1/N4/N5 that no longer needs to be served (cleared by staff with "Not needed").
-- Notices whose record is Resolved, Withdrawn or Void drop off the lists automatically; this is for the rest.
alter table public.signature_requests add column if not exists service_not_needed_at timestamptz;
alter table public.signature_requests add column if not exists service_not_needed_by uuid references public.profiles (id) on delete set null;
