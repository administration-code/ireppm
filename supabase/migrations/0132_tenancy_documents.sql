-- 0132: On the unit page (/admin/units/<id>):
--   1. ID and sensitive documents for current tenants: each file says which tenant it belongs to.
--   2. Tenancy Documents: past signed leases and other non-sensitive files that don't need a signature
--      (e.g. an owner's original lease from before IRep took over). Staff only. Private tenancy-documents bucket.
-- Run AFTER 0131. Safe to re-run.

-- 1. Which tenant an ID or sensitive file belongs to (name kept too, in case the tenant row is removed).
alter table public.sensitive_documents add column if not exists tenancy_tenant_id uuid references public.tenancy_tenants (id) on delete set null;
alter table public.sensitive_documents add column if not exists person_name text check (person_name is null or length(person_name) <= 120);

-- 2. Tenancy Documents.
create table if not exists public.tenancy_documents (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units (id) on delete cascade,
  tenancy_id uuid references public.tenancies (id) on delete set null,   -- null: before IRep's records / not tied to one tenancy
  kind text not null default 'other' check (kind in ('signed_lease', 'lease_amendment', 'owner_lease', 'notice', 'move_in_out', 'other')),
  title text not null check (length(trim(title)) between 1 and 160),
  doc_date date,
  notes text check (notes is null or length(notes) <= 1000),
  file_path text not null,
  file_name text not null,
  mime_type text,
  size_bytes integer,
  uploaded_by uuid,
  uploaded_by_name text,
  uploaded_at timestamptz not null default now()
);
create index if not exists tenancy_documents_unit_idx on public.tenancy_documents (unit_id, doc_date desc);
create index if not exists tenancy_documents_tenancy_idx on public.tenancy_documents (tenancy_id);
alter table public.tenancy_documents enable row level security;
drop policy if exists "tenancy_documents: staff read" on public.tenancy_documents;
create policy "tenancy_documents: staff read" on public.tenancy_documents for select using (public.is_staff());
revoke all on public.tenancy_documents from anon;

-- Private bucket for Tenancy Documents (PDF, Word, photos; 25 MB). The server reads and writes it; no public access.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tenancy-documents', 'tenancy-documents', false, 26214400,
        array['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
