-- 0111: "Notice to Tenants" broadcasts. One email composed once; each tenant gets their own copy from
-- administration@ (no CC/BCC), logged on the tenancy's and unit's Communications as a notice.
-- Recipients are saved first, then sent in small batches, so a broadcast can resume without
-- double-sending. Run AFTER 0110. Safe to re-run.

create table if not exists public.tenant_notices (
  id uuid primary key default gen_random_uuid(),
  subject text not null,
  body text not null,
  scope jsonb not null default '{}'::jsonb,       -- { mode, property_ids, unit_ids, include_upcoming, include_test }
  status text not null default 'sending' check (status in ('sending', 'sent', 'partial')),
  recipient_count int not null default 0,
  sent_count int not null default 0,
  failed_count int not null default 0,
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create table if not exists public.tenant_notice_recipients (
  id uuid primary key default gen_random_uuid(),
  notice_id uuid not null references public.tenant_notices (id) on delete cascade,
  tenancy_tenant_id uuid references public.tenancy_tenants (id) on delete set null,
  tenancy_id uuid references public.tenancies (id) on delete set null,
  unit_id uuid references public.units (id) on delete set null,
  property_id uuid references public.properties (id) on delete set null,
  name text,
  email text not null,
  place text,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  error text,
  sent_at timestamptz,
  unique (notice_id, email)
);
create index if not exists tenant_notice_recipients_notice_idx on public.tenant_notice_recipients (notice_id, status);

alter table public.tenant_notices enable row level security;
alter table public.tenant_notice_recipients enable row level security;
drop policy if exists "tenant_notices: staff all" on public.tenant_notices;
create policy "tenant_notices: staff all" on public.tenant_notices for all using (public.is_staff()) with check (public.is_staff());
drop policy if exists "tenant_notice_recipients: staff all" on public.tenant_notice_recipients;
create policy "tenant_notice_recipients: staff all" on public.tenant_notice_recipients for all using (public.is_staff()) with check (public.is_staff());
