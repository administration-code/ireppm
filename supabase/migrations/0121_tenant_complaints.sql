-- 0121: Tenant Complaints log (staff only). Complaints, a timeline of follow-ups and notes, files in a
-- private bucket, two editable email templates (sent only when staff click Send), and a landlord view
-- of complaints staff choose to share. Safe to re-run.

create table if not exists public.complaints (
  id uuid primary key default gen_random_uuid(),
  received_at timestamptz not null default now(),
  -- Who complained: a tenancy, or free text for neighbours and others.
  complainant_kind text not null default 'tenant' check (complainant_kind in ('tenant', 'neighbour', 'landlord', 'other')),
  complainant_tenancy_id uuid references public.tenancies (id) on delete set null,
  complainant_name text,
  complainant_email text,
  complainant_phone text,
  -- Where it happened.
  property_id uuid references public.properties (id) on delete set null,
  unit_id uuid references public.units (id) on delete set null,
  -- Who it's about.
  subject_kind text not null default 'tenant' check (subject_kind in ('tenant', 'neighbour', 'landlord', 'staff', 'other')),
  subject_tenancy_id uuid references public.tenancies (id) on delete set null,
  subject_unit_id uuid references public.units (id) on delete set null,
  subject_name text,
  category text not null default 'other' check (category in ('noise', 'harassment', 'safety', 'cleanliness', 'guests', 'parking', 'smoking', 'pets', 'damage', 'other')),
  description text not null default '',
  channel text not null default 'email' check (channel in ('email', 'phone', 'text', 'in_person')),
  severity text not null default 'normal' check (severity in ('normal', 'urgent')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'escalated', 'closed_no_action')),
  assignee text check (assignee in ('rosie', 'rishi', 'chuck')),
  inbound_email_id uuid references public.inbound_emails (id) on delete set null,
  -- [{bucket, path, name, type, size}]
  attachments jsonb not null default '[]'::jsonb,
  share_with_landlord boolean not null default false,
  internal_notes text,
  resolved_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists complaints_status_idx on public.complaints (status, received_at desc);
create index if not exists complaints_subject_unit_idx on public.complaints (subject_unit_id, received_at desc);
create index if not exists complaints_unit_idx on public.complaints (unit_id);
create index if not exists complaints_property_idx on public.complaints (property_id);
create index if not exists complaints_complainant_idx on public.complaints (complainant_tenancy_id);
create index if not exists complaints_subject_tenancy_idx on public.complaints (subject_tenancy_id);

create table if not exists public.complaint_updates (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.complaints (id) on delete cascade,
  happened_on date not null default (now() at time zone 'America/Toronto')::date,
  by_name text,
  kind text not null default 'follow_up' check (kind in ('follow_up', 'note', 'email', 'status')),
  body text not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists complaint_updates_idx on public.complaint_updates (complaint_id, happened_on, created_at);

-- Fill the unit and property from the tenancies when they're left blank; stamp resolved_at.
create or replace function public.complaints_fill()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.unit_id is null and new.complainant_tenancy_id is not null then
    select unit_id into new.unit_id from public.tenancies where id = new.complainant_tenancy_id;
  end if;
  if new.subject_unit_id is null and new.subject_tenancy_id is not null then
    select unit_id into new.subject_unit_id from public.tenancies where id = new.subject_tenancy_id;
  end if;
  if new.property_id is null then
    select property_id into new.property_id from public.units where id = coalesce(new.unit_id, new.subject_unit_id);
  end if;
  if new.status in ('resolved', 'closed_no_action') then
    new.resolved_at := coalesce(new.resolved_at, now());
  else
    new.resolved_at := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists complaints_fill on public.complaints;
create trigger complaints_fill before insert or update on public.complaints
  for each row execute function public.complaints_fill();

-- Staff only, like the other staff tables.
alter table public.complaints enable row level security;
drop policy if exists "complaints: staff all" on public.complaints;
create policy "complaints: staff all" on public.complaints for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.complaints from anon;

alter table public.complaint_updates enable row level security;
drop policy if exists "complaint_updates: staff all" on public.complaint_updates;
create policy "complaint_updates: staff all" on public.complaint_updates for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.complaint_updates from anon;

-- Files (photos, screenshots, saved emails). Private; staff only.
insert into storage.buckets (id, name, public, file_size_limit)
values ('complaint-files', 'complaint-files', false, 26214400)
on conflict (id) do update set public = false;
drop policy if exists "complaint-files: staff all" on storage.objects;
create policy "complaint-files: staff all" on storage.objects
  for all using (bucket_id = 'complaint-files' and public.is_staff())
  with check (bucket_id = 'complaint-files' and public.is_staff());

-- Drafts made from a complaint, so a sent email is added to its timeline.
alter table public.email_drafts add column if not exists complaint_id uuid references public.complaints (id) on delete set null;

-- Landlords see only complaints staff ticked "Share with landlord", on their own properties:
-- no complainant details, no internal notes, only follow-ups (not notes or emails).
create or replace function public.owner_complaints()
returns table (id uuid, received_at timestamptz, address text, unit text, category text, description text,
               status text, updates jsonb)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.received_at, p.address, coalesce(su.label, u.label), c.category, c.description, c.status,
         coalesce((select jsonb_agg(jsonb_build_object('on', x.happened_on, 'text', x.body) order by x.happened_on, x.created_at)
                     from public.complaint_updates x where x.complaint_id = c.id and x.kind = 'follow_up'), '[]'::jsonb)
    from public.complaints c
    join public.properties p on p.id = c.property_id
    left join public.units u on u.id = c.unit_id
    left join public.units su on su.id = c.subject_unit_id
   where c.share_with_landlord and public.is_owner_account(p.owner_id)
   order by c.received_at desc;
$$;
revoke execute on function public.owner_complaints() from public, anon;
grant execute on function public.owner_complaints() to authenticated;

-- Editable templates (Email → Drafts and Templates). Never sent automatically.
insert into public.email_templates (key, name, audience, subject, body, sort_order)
values (
  'complaint_ack',
  'Complaint: acknowledgement to the person who complained',
  'any',
  'We''ve received your concern',
  E'Hi {{first_names}},\n\nThank you for letting us know about your concern on {{received_date}}. We''ve logged it and we''re looking into it. We''ll follow up with you once we''ve spoken with the people involved.\n\nIf you ever feel unsafe or are threatened, call 911 first, then let us know.\n\nThank you,\nIRep Property Management\n{{office_phone}}',
  95
), (
  'complaint_subject',
  'Complaint: letter to the tenant it''s about (never names who complained)',
  'tenant',
  'A concern about {{address}}{{unit_suffix}}',
  E'Hi {{first_names}},\n\nWe''ve received a complaint about {{concern}} at {{address}}{{unit_suffix}}. We''re letting you know so you have a chance to tell us your side and so it can be resolved quickly.\n\nUnder your lease and the Residential Tenancies Act, tenants must not substantially interfere with the reasonable enjoyment of the property by other tenants or the landlord. Please make sure this doesn''t happen again.\n\nIf you have any information about what happened, reply to this email or call us at {{office_phone}}. If the issue continues, we may need to take further steps, which can include a notice under the Residential Tenancies Act.\n\nThank you,\nIRep Property Management',
  96
)
on conflict (key) do nothing;

-- First entry: Khushal (1753 Benjamin Ave, Upper) about the Lower tenants, by email on Dec 4, 2026.
do $$
declare
  cid uuid;
begin
  if exists (select 1 from public.complaints where inbound_email_id = '6241f8f0-423f-48d0-9d30-cb79cc450bb1') then
    return;
  end if;
  insert into public.complaints (
    received_at, complainant_kind, complainant_tenancy_id, complainant_name, complainant_email,
    property_id, unit_id, subject_kind, subject_tenancy_id, subject_unit_id, subject_name,
    category, description, channel, severity, status, assignee, inbound_email_id, created_by
  )
  select
    coalesce((select received_at from public.inbound_emails where id = '6241f8f0-423f-48d0-9d30-cb79cc450bb1'),
             timestamptz '2026-12-04 00:14:03 America/Toronto'),
    'tenant',
    (select id from public.tenancies where id = '0751fd17-acad-4f64-b598-4a37b260482e'),
    'Khushal',
    'parjapatkhushal786@gmail.com',
    (select id from public.properties where id = 'a53adcec-2edf-41fb-aeac-fed65cebf8c3'),
    (select id from public.units where id = '7b6e4a4b-4dad-4904-8178-b5ef0b7ea2d0'),
    'tenant',
    (select id from public.tenancies where id = 'eac5eb1f-9a73-4e07-a4c2-532e62f835b6'),
    (select id from public.units where id = '482c0f26-ec3e-4667-b698-b04b406cb455'),
    'Ismail Zaza / Ibrahim Dandis (Lower)',
    'harassment',
    'Khushal says the basement tenant constantly complains about normal everyday activity upstairs (a fan, the TV at low volume). '
      || 'On Dec 3 the basement tenant came upstairs without permission, spoke to him in a loud and aggressive manner, '
      || 'came into his room and threatened him.',
    'email',
    'urgent',
    'open',
    'chuck',
    (select id from public.inbound_emails where id = '6241f8f0-423f-48d0-9d30-cb79cc450bb1'),
    null
  returning id into cid;
  insert into public.complaint_updates (complaint_id, happened_on, by_name, kind, body, created_by)
  values (cid, date '2026-12-05', 'Rosie', 'follow_up', 'Assigned to Chuck to speak with the Lower tenants (Zaza and Ibrahim).', null);
end;
$$;
