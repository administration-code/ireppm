-- 0137: banking details through the portals, PAD sign-up, Notice to Landlords, editable Resources pages.
--
-- 1. banking_documents: a landlord's void cheque / direct deposit form (kind 'payout', on the owner) or a
--    tenant's PayProp PAD form (kind 'pad', on the tenancy). The file is in the private applicant-docs
--    bucket; staff open it only through a one-minute logged link. No account or transit numbers are ever
--    stored as data. Staff tap "Set up in PayProp" / "PAD set up" when done, and can delete the file.
-- 2. owners.payouts_set_up_at; tenancies.pad_status ('submitted' | 'active') and pad_active_since.
-- 3. sensitive_doc_views can log views of banking files (owner_id, banking_document_id).
-- 4. signature_requests kind 'PAD' (PayProp's PAD form signed in DocuSign).
-- 5. landlord_notices + landlord_notice_recipients: "Notice to Landlords", like Notice to Tenants (0111).
-- 6. site_content: text blocks staff can edit (the Resources pages).
-- 7. Doreen Joan Trumbley (523 Caron Ave, Room 7) is already on PAD in PayProp.

create table if not exists public.banking_documents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('payout', 'pad')),
  owner_id uuid references public.owners (id) on delete cascade,
  tenancy_id uuid references public.tenancies (id) on delete cascade,
  source text not null default 'portal' check (source in ('portal', 'docusign', 'staff')),
  file_path text,
  file_name text,
  mime_type text,
  size_bytes integer,
  signature_request_id uuid references public.signature_requests (id) on delete set null,
  submitted_by uuid references public.profiles (id) on delete set null,
  submitted_by_name text,
  submitted_at timestamptz not null default now(),
  set_up_at timestamptz,
  set_up_by uuid references public.profiles (id) on delete set null,
  set_up_by_name text,
  file_deleted_at timestamptz,
  constraint banking_documents_party check ((kind = 'payout' and owner_id is not null) or (kind = 'pad' and tenancy_id is not null))
);
create index if not exists banking_documents_owner_idx on public.banking_documents (owner_id);
create index if not exists banking_documents_tenancy_idx on public.banking_documents (tenancy_id);
create index if not exists banking_documents_open_idx on public.banking_documents (submitted_at) where set_up_at is null;
alter table public.banking_documents enable row level security;
drop policy if exists banking_documents_staff on public.banking_documents;
create policy banking_documents_staff on public.banking_documents for select using (public.is_staff());
-- Writes go through the server (service role) only.

alter table public.owners add column if not exists payouts_set_up_at timestamptz;
alter table public.owners add column if not exists payouts_set_up_by_name text;
alter table public.tenancies add column if not exists pad_status text;
alter table public.tenancies drop constraint if exists tenancies_pad_status_check;
alter table public.tenancies add constraint tenancies_pad_status_check check (pad_status is null or pad_status in ('submitted', 'active'));
alter table public.tenancies add column if not exists pad_active_since date;
alter table public.tenancies add column if not exists pad_set_up_by_name text;

alter table public.sensitive_doc_views add column if not exists owner_id uuid references public.owners (id) on delete cascade;
alter table public.sensitive_doc_views add column if not exists banking_document_id uuid references public.banking_documents (id) on delete set null;

alter table public.signature_requests drop constraint if exists signature_requests_kind_check;
alter table public.signature_requests add constraint signature_requests_kind_check check (kind in
  ('lease', 'lease_amendment', 'pm_contract', 'N1', 'N4', 'N5', 'N9', 'N11', 'certificate_of_service', 'PAD', 'other'));

-- Notice to Landlords
create table if not exists public.landlord_notices (
  id uuid primary key default gen_random_uuid(),
  subject text not null,
  body text not null,
  scope jsonb not null default '{}'::jsonb,
  status text not null default 'sending' check (status in ('sending', 'sent', 'partial')),
  recipient_count integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create table if not exists public.landlord_notice_recipients (
  id uuid primary key default gen_random_uuid(),
  notice_id uuid not null references public.landlord_notices (id) on delete cascade,
  owner_ids uuid[] not null default '{}',
  name text,
  first_names text,
  email text not null,
  properties text,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  error text,
  sent_at timestamptz
);
create index if not exists landlord_notice_recipients_notice_idx on public.landlord_notice_recipients (notice_id, status);
alter table public.landlord_notices enable row level security;
alter table public.landlord_notice_recipients enable row level security;
drop policy if exists landlord_notices_staff on public.landlord_notices;
create policy landlord_notices_staff on public.landlord_notices for select using (public.is_staff());
drop policy if exists landlord_notice_recipients_staff on public.landlord_notice_recipients;
create policy landlord_notice_recipients_staff on public.landlord_notice_recipients for select using (public.is_staff());

-- Editable text blocks (public read; staff write through the server).
create table if not exists public.site_content (
  key text primary key,
  body text not null default '',
  updated_by_name text,
  updated_at timestamptz not null default now()
);
alter table public.site_content enable row level security;
drop policy if exists site_content_read on public.site_content;
create policy site_content_read on public.site_content for select using (true);

-- Doreen Joan Trumbley, 523 Caron Ave Room 7: already paying by PAD through PayProp.
update public.tenancies
   set pad_status = 'active', pad_active_since = coalesce(pad_active_since, current_date), pad_set_up_by_name = coalesce(pad_set_up_by_name, 'Set up in PayProp before the portal')
 where id = '98c88a93-630e-49bb-8f18-ea5209dc4ab1' and status in ('active', 'notice', 'upcoming');
