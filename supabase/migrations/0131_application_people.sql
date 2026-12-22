-- 0131: Co-applicants and a guarantor on an application. Run AFTER 0130. Safe to re-run.
-- The applicant adds them from their portal (Account → Applications): names and contact details, a credit
-- report for each co-applicant, and the guarantor's photo ID (and credit report if they have one).
-- Staff can attach a credit report for each person too (several per application, not just one).
-- Files live in the private applicant-docs bucket (applicant uploads) and screening-reports (staff uploads),
-- and follow the same retention as the main applicant's: deleted 30 days after a decline or withdrawal.
-- No ID numbers are stored, only the files.

alter table public.applications add column if not exists co_applicants jsonb not null default '[]'::jsonb;  -- [{ key, name, email, phone }]
alter table public.applications add column if not exists guarantor jsonb;                                  -- { name, email, phone, relationship, address, consent_at }
alter table public.applications add column if not exists people_documents jsonb not null default '[]'::jsonb;
  -- [{ id, person: 'co:<key>' | 'guarantor', person_name, type: 'credit_report' | 'photo_id', path, name, uploaded_at }]
alter table public.applications add column if not exists credit_reports jsonb not null default '[]'::jsonb;
  -- staff uploads, screening-reports bucket: [{ id, person: 'co:<key>' | 'guarantor', person_name, path, uploaded_at }]

-- The applicant saves their co-applicants and guarantor (while the application is open).
create or replace function public.save_application_people(p_application_id uuid, p_co_applicants jsonb, p_guarantor jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.applications;
  keep text[];
begin
  select * into a from public.applications where id = p_application_id for update;
  if not found or a.user_id is distinct from auth.uid() then raise exception 'Not allowed'; end if;
  if a.status in ('declined', 'withdrawn') then raise exception 'This application is %.', a.status; end if;
  if jsonb_typeof(coalesce(p_co_applicants, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_co_applicants, '[]'::jsonb)) > 6 then
    raise exception 'Add up to 6 co-applicants.';
  end if;
  if p_guarantor is not null and (coalesce(p_guarantor->>'name', '') = '' or coalesce(p_guarantor->>'consent_at', '') = '') then
    raise exception 'Add the guarantor''s name and confirm they agree.';
  end if;
  -- Files of anyone removed stay listed until the applicant deletes them (the page does that first).
  update public.applications
     set co_applicants = coalesce(p_co_applicants, '[]'::jsonb), guarantor = p_guarantor
   where id = p_application_id;
  return jsonb_build_object('ok', true);
end;
$$;
revoke execute on function public.save_application_people(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_application_people(uuid, jsonb, jsonb) to authenticated;

-- The applicant attaches a file they uploaded to their own folder: <uid>/people/<application id>/…
-- Replaces that person's earlier file of the same type and returns its path so the page can delete it.
create or replace function public.add_application_person_file(p_application_id uuid, p_person text, p_type text, p_path text, p_name text, p_person_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.applications;
  old text;
begin
  select * into a from public.applications where id = p_application_id for update;
  if not found or a.user_id is distinct from auth.uid() then raise exception 'Not allowed'; end if;
  if a.status in ('declined', 'withdrawn') then raise exception 'This application is %.', a.status; end if;
  if p_type not in ('credit_report', 'photo_id') then raise exception 'Unknown file type'; end if;
  if p_person !~ '^(guarantor|co:[a-z0-9]{4,16})$' then raise exception 'Unknown person'; end if;
  if p_path not like auth.uid()::text || '/people/' || p_application_id::text || '/%' then raise exception 'Upload to your own folder'; end if;
  select e->>'path' into old from jsonb_array_elements(a.people_documents) e where e->>'person' = p_person and e->>'type' = p_type limit 1;
  update public.applications
     set people_documents = coalesce((select jsonb_agg(e) from jsonb_array_elements(people_documents) e
                                       where not (e->>'person' = p_person and e->>'type' = p_type)), '[]'::jsonb)
                            || jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'person', p_person, 'person_name', left(coalesce(p_person_name, ''), 120),
                                                                    'type', p_type, 'path', p_path, 'name', left(coalesce(p_name, 'file'), 160),
                                                                    'uploaded_at', now()))
   where id = p_application_id;
  return jsonb_build_object('replaced', old);
end;
$$;
revoke execute on function public.add_application_person_file(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.add_application_person_file(uuid, text, text, text, text, text) to authenticated;

-- The applicant removes one of those files; returns its path so the page can delete it from storage.
create or replace function public.remove_application_person_file(p_application_id uuid, p_doc_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.applications;
  p text;
begin
  select * into a from public.applications where id = p_application_id for update;
  if not found or a.user_id is distinct from auth.uid() then raise exception 'Not allowed'; end if;
  select e->>'path' into p from jsonb_array_elements(a.people_documents) e where e->>'id' = p_doc_id;
  update public.applications
     set people_documents = coalesce((select jsonb_agg(e) from jsonb_array_elements(people_documents) e where e->>'id' <> p_doc_id), '[]'::jsonb)
   where id = p_application_id;
  return p;
end;
$$;
revoke execute on function public.remove_application_person_file(uuid, text) from public, anon;
grant execute on function public.remove_application_person_file(uuid, text) to authenticated;

-- Retention: co-applicant and guarantor files (both buckets) 30 days after a decline or withdrawal.
create or replace function public.application_people_files_due(p_days integer default 30)
returns table (application_id uuid, bucket text, file_path text)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, 'applicant-docs', e->>'path'
    from public.applications a, jsonb_array_elements(a.people_documents) e
   where a.status in ('declined', 'withdrawn') and coalesce(a.decided_at, a.updated_at) < now() - make_interval(days => p_days)
  union all
  select a.id, 'screening-reports', e->>'path'
    from public.applications a, jsonb_array_elements(a.credit_reports) e
   where a.status in ('declined', 'withdrawn') and coalesce(a.decided_at, a.updated_at) < now() - make_interval(days => p_days);
$$;
revoke execute on function public.application_people_files_due(integer) from public, anon, authenticated;
grant execute on function public.application_people_files_due(integer) to service_role;

-- Landlords see the co-applicants, guarantor and which files exist (never the storage paths).
create or replace function public.owner_applications()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id,
           'listing', jsonb_build_object('address', l.address, 'unit', l.unit, 'rent', l.rent, 'available_on', l.available_on),
           'applicant_name', a.applicant_name,
           'applicant_email', a.applicant_email,
           'applicant_phone', a.applicant_phone,
           'applicant_address', a.applicant_address,
           'income_type', a.income_type,
           'documents', (select coalesce(jsonb_agg(jsonb_build_object('type', d->>'type', 'name', d->>'name')), '[]'::jsonb)
                           from jsonb_array_elements(a.documents) d),
           'references', a.rental_references,
           'reference_notes', a.reference_notes,
           'credit_summary', a.credit_summary,
           'credit_report', a.credit_report_path is not null,
           'credit_checked_at', a.credit_checked_at,
           'co_applicants', a.co_applicants,
           'guarantor', case when a.guarantor is null then null
                             else jsonb_build_object('name', a.guarantor->>'name', 'email', a.guarantor->>'email', 'phone', a.guarantor->>'phone',
                                                     'relationship', a.guarantor->>'relationship') end,
           'people_documents', (select coalesce(jsonb_agg(jsonb_build_object('id', d->>'id', 'person', d->>'person', 'person_name', d->>'person_name',
                                                                             'type', d->>'type', 'name', d->>'name')), '[]'::jsonb)
                                  from jsonb_array_elements(a.people_documents) d),
           'credit_reports', (select coalesce(jsonb_agg(jsonb_build_object('id', d->>'id', 'person', d->>'person', 'person_name', d->>'person_name')), '[]'::jsonb)
                                from jsonb_array_elements(a.credit_reports) d),
           'submitted_at', a.created_at,
           'review_status', a.owner_review_status,
           'sent_at', a.owner_review_sent_at,
           'decided_at', a.owner_decided_at,
           'decision_note', a.owner_decision_note,
           'messages', (select coalesce(jsonb_agg(jsonb_build_object('from', m.sender_role, 'body', m.body, 'at', m.created_at)
                                                  order by m.created_at), '[]'::jsonb)
                          from public.application_messages m where m.application_id = a.id))
         order by a.owner_review_sent_at desc), '[]'::jsonb)
    from public.applications a
    join public.listings l on l.id = a.listing_id
    join public.owners o on o.id = a.owner_id
   where o.profile_id = auth.uid() and auth.uid() is not null
     and a.owner_review_status <> 'not_sent'
     and a.status not in ('withdrawn')
$$;
revoke execute on function public.owner_applications() from public, anon;
grant execute on function public.owner_applications() to authenticated;
