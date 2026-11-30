-- 0105:
--   listings: "Applicant Pending" hold (Chuck or staff). Held listings come off ireppm.ca and stop taking
--             showing requests until put back on. hold_prev_visibility remembers public/link.
--   rent_reports: credit reporting and collections (FrontLobby) with a status, so staff can see who was
--             reported, for how much, and what's happened since.
-- Run AFTER 0104. Safe to re-run.

alter table public.listings add column if not exists on_hold_at timestamptz;
alter table public.listings add column if not exists on_hold_note text;
alter table public.listings add column if not exists hold_prev_visibility text;

alter table public.rent_reports add column if not exists kind text not null default 'late_payment';
alter table public.rent_reports add column if not exists status text not null default 'reported';
alter table public.rent_reports add column if not exists status_at timestamptz;
alter table public.rent_reports drop constraint if exists rent_reports_kind_check;
alter table public.rent_reports add constraint rent_reports_kind_check check (kind in ('late_payment', 'collections'));
alter table public.rent_reports drop constraint if exists rent_reports_status_check;
alter table public.rent_reports add constraint rent_reports_status_check check (status in ('reported', 'payment_plan', 'paid', 'removed'));
update public.rent_reports set service = 'FrontLobby' where service is null;

-- No new showing requests while a vacancy is on hold (Applicant Pending). Staff can still add one.
create or replace function public.block_showing_on_hold()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() and exists (select 1 from public.listings where id = new.listing_id and on_hold_at is not null) then
    raise exception 'This rental has an application being reviewed, so it isn''t taking showing requests right now.';
  end if;
  return new;
end;
$$;
drop trigger if exists showing_requests_block_hold on public.showing_requests;
create trigger showing_requests_block_hold before insert on public.showing_requests
  for each row execute function public.block_showing_on_hold();
