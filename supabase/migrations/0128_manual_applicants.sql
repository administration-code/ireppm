-- 0128: Applicants added by staff (approved off-site, before a tenancy exists). Run AFTER 0127. Safe to re-run.
-- One record per household for a unit: the people in lease order, rent and deposits, target move-in, guarantor,
-- notes and source. Their lease envelope links to it (signature_requests.applicant_id), their email addresses
-- can be assigned to it from Unmatched Emails, and "Convert to Tenancy" turns it into the tenancy.
-- No ID, licence or SIN numbers and no payslips are kept here.

create table if not exists public.applicants (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units (id) on delete restrict,
  people jsonb not null default '[]'::jsonb,           -- [{ full_name, email, phone }] in lease order
  rent numeric(10,2),
  last_month_deposit numeric(10,2),
  key_deposit numeric(10,2),
  move_in_date date,
  status text not null default 'approved'
    check (status in ('approved', 'lease_out', 'lease_signed', 'withdrawn', 'converted')),
  guarantor_name text,
  guarantor_email text,
  notes text,
  source text not null default 'landlord' check (source in ('website', 'referral', 'landlord')),
  application_id uuid references public.applications (id) on delete set null,
  first_received_on date,
  lmr_received_on date,
  documents jsonb not null default '[]'::jsonb,         -- [{ path, name, size, uploaded_at }] in applicant-docs
  tenancy_id uuid references public.tenancies (id) on delete set null,
  converted_at timestamptz,
  withdrawn_at timestamptz,
  docs_deleted_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists applicants_unit_idx on public.applicants (unit_id);
create index if not exists applicants_open_idx on public.applicants (status) where status in ('approved', 'lease_out', 'lease_signed');

drop trigger if exists applicants_touch on public.applicants;
create trigger applicants_touch before update on public.applicants
  for each row execute function public.touch_updated_at();

alter table public.applicants enable row level security;
drop policy if exists "applicants: staff all" on public.applicants;
create policy "applicants: staff all" on public.applicants for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.applicants from anon;

-- The lease sent for them.
alter table public.signature_requests add column if not exists applicant_id uuid references public.applicants (id) on delete set null;
create index if not exists signature_requests_applicant_idx on public.signature_requests (applicant_id) where applicant_id is not null;

-- Their email addresses, remembered from Unmatched Emails, and their emails on the timeline.
alter table public.email_address_rules add column if not exists applicant_id uuid references public.applicants (id) on delete cascade;
alter table public.email_address_rules drop constraint if exists email_address_rules_target_check;
alter table public.email_address_rules add constraint email_address_rules_target_check check (
  (party_kind = 'tenant' and (tenancy_id is not null or unit_id is not null))
  or (party_kind = 'landlord' and owner_id is not null)
  or (party_kind = 'applicant' and (application_id is not null or applicant_id is not null))
  or (party_kind = 'partner' and partner_id is not null)
  or (party_kind = 'lead' and lead_id is not null)
  or party_kind = 'ignored');
alter table public.inbound_emails add column if not exists applicant_id uuid references public.applicants (id) on delete set null;
create index if not exists inbound_emails_applicant_idx on public.inbound_emails (applicant_id) where applicant_id is not null;
