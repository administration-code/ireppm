-- 0106: FrontLobby reports for former tenants who were never in the portal (moved out before it started).
-- They're logged by name and address instead of a tenancy. Run AFTER 0105. Safe to re-run.
alter table public.rent_reports alter column tenancy_id drop not null;
alter table public.rent_reports add column if not exists tenant_name text;
alter table public.rent_reports add column if not exists rental_address text;
alter table public.rent_reports add column if not exists moved_out_on date;
alter table public.rent_reports drop constraint if exists rent_reports_who_check;
alter table public.rent_reports add constraint rent_reports_who_check check (tenancy_id is not null or nullif(trim(tenant_name), '') is not null);
