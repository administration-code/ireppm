-- 0117: Rental Analyses (Landlords → Rental Analyses). A one-page, IRep-branded opinion of market rent for
-- prospective and current landlords. Staff only. Each saved PDF version is kept in the private
-- "rental-analyses" bucket and listed on the analysis, owner and property pages.
-- Emailing one makes a reviewable portal draft (Email → Drafts) with the PDF attached; nothing is sent
-- automatically. Run AFTER 0116. Safe to re-run.

create table if not exists public.rental_analyses (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid references public.landlord_inquiries (id) on delete set null,
  owner_id uuid references public.owners (id) on delete set null,
  property_id uuid references public.properties (id) on delete set null,
  prepared_for_name text,
  prepared_for_email text,
  prepared_by text not null default 'Rishi Bakshi, Broker',
  analysis_date date not null default ((now() at time zone 'America/Toronto')::date),
  address text,
  neighbourhood text,
  prop_type text,
  bedrooms numeric(4, 1),
  bathrooms numeric(4, 1),
  sq_ft integer,
  size_note text,
  features text,
  parking text,
  laundry text,
  air_conditioning text,
  condition text,
  comps jsonb not null default '[]'::jsonb,          -- [{ address, type, bed, bath, sqft, rent, status, date, dom, excluded }]
  rec_rent numeric(10, 2),
  range_low numeric(10, 2),
  range_high numeric(10, 2),
  utilities text,
  time_to_lease text,
  target_move_in text,
  how_notes jsonb not null default '[]'::jsonb,
  plan_notes jsonb not null default '[]'::jsonb,
  package text not null default 'standard' check (package in ('standard', 'maintenance', 'protection')),
  first_year_discount numeric(10, 2) not null default 25,
  status text not null default 'draft' check (status in ('draft', 'sent')),
  sent_at timestamptz,
  pdf_versions jsonb not null default '[]'::jsonb,   -- [{ path, name, saved_at }]
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists rental_analyses_owner_idx on public.rental_analyses (owner_id);
create index if not exists rental_analyses_property_idx on public.rental_analyses (property_id);
create index if not exists rental_analyses_inquiry_idx on public.rental_analyses (inquiry_id);
alter table public.rental_analyses enable row level security;
drop policy if exists "rental_analyses: staff all" on public.rental_analyses;
create policy "rental_analyses: staff all" on public.rental_analyses for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.rental_analyses from anon;

create or replace function public.rental_analyses_touch()
returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists rental_analyses_touch on public.rental_analyses;
create trigger rental_analyses_touch before update on public.rental_analyses for each row execute function public.rental_analyses_touch();

-- Saved PDFs: private, staff only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rental-analyses', 'rental-analyses', false, 10485760, array['application/pdf'])
on conflict (id) do update set public = false;
drop policy if exists "rental-analyses: staff all" on storage.objects;
create policy "rental-analyses: staff all" on storage.objects
  for all using (bucket_id = 'rental-analyses' and public.is_staff())
  with check (bucket_id = 'rental-analyses' and public.is_staff());

-- Portal email drafts can carry attachments and belong to a landlord lead or a rental analysis.
alter table public.email_drafts add column if not exists attachments jsonb not null default '[]'::jsonb; -- [{ bucket, path, name }]
alter table public.email_drafts add column if not exists lead_id uuid references public.landlord_inquiries (id) on delete set null;
alter table public.email_drafts add column if not exists rental_analysis_id uuid references public.rental_analyses (id) on delete set null;

insert into public.email_templates (key, name, audience, subject, body, sort_order)
values (
  'rental_analysis',
  'Rental analysis',
  'landlord',
  'Your rental analysis for {{address}}',
  E'Hi {{first_name}},\n\nThank you for considering IRep Property Management. Attached is our rental analysis for {{address}}, with the comparable rentals we looked at and our recommended asking rent.\n\nIf you have any questions, or you''d like to go ahead, just reply to this email.\n\nThank you,\nRishi Bakshi, Broker\nIRep Property Management',
  90
)
on conflict (key) do nothing;
