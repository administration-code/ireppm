-- 0136: approved applicants' files are deleted 90 days after their tenancy ends.
--
-- Until now only declined and withdrawn applications were cleaned up; an approved applicant's photo ID,
-- bank statements, income documents and credit reports were kept forever. Now, 90 days after the tenancy
-- that came from the application ends (or 90 days after approval if no lease was ever signed), the daily
-- clean-up deletes:
--   - the documents the applicant uploaded (unless they have another open application or are a current
--     tenant somewhere else),
--   - the credit report(s), and co-applicant and guarantor files,
--   - ID and sensitive documents staff saved for the application or the tenancy,
--   - files on a staff-added applicant converted to that tenancy.
-- Notes, the decision, references, the signed lease and the tenancy's other documents are kept.

alter table public.applications add column if not exists docs_deleted_at timestamptz;

-- When a tenancy finished, for retention: the move-out date, else the end date, else when it was marked ended.
create or replace function public.tenancy_ended_on(t public.tenancies)
returns date
language sql
immutable
set search_path = public
as $$
  select case when t.status = 'ended' then coalesce(t.move_out_date, t.end_date, t.updated_at::date) end
$$;

-- Approved applications whose retention period is over.
create or replace function public.approved_applications_due(p_days integer default 90)
returns table (application_id uuid, user_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select a.id, a.user_id
    from public.applications a
   where a.status = 'approved'
     and a.docs_deleted_at is null
     and not exists (select 1 from public.tenancies t where t.application_id = a.id and t.status in ('upcoming', 'active', 'notice'))
     and coalesce(
           (select max(public.tenancy_ended_on(t)) from public.tenancies t where t.application_id = a.id),
           case when not exists (select 1 from public.tenancies t where t.application_id = a.id)
                then coalesce(a.decided_at, a.updated_at)::date end
         ) < current_date - p_days
$$;

-- Every file due: (source, ref_id, user_id, bucket, file_path).
--   applicant_document  ref = application, user = applicant
--   credit_report       ref = application
--   people              ref = application (co-applicant and guarantor files, their credit reports)
--   sensitive           ref = sensitive_documents.id (saved for the application or for an ended tenancy)
--   manual_applicant    ref = applicants.id (staff-added applicant converted to an ended tenancy)
create or replace function public.approved_files_due(p_days integer default 90)
returns table (source text, ref_id uuid, user_id uuid, bucket text, file_path text)
language sql
stable
security definer
set search_path = public
as $$
  with due as (select * from public.approved_applications_due(p_days)),
  ended as (
    select t.id from public.tenancies t
     where t.status = 'ended' and public.tenancy_ended_on(t) < current_date - p_days
  )
  select 'applicant_document', due.application_id, d.user_id, 'applicant-docs', d.file_path
    from due join public.applicant_documents d on d.user_id = due.user_id
   where not exists (select 1 from public.applications o
                      where o.user_id = due.user_id
                        and (o.status in ('submitted', 'reviewing')
                             or (o.status = 'approved' and o.id not in (select application_id from due))))
     and not exists (select 1 from public.tenancy_tenants tt join public.tenancies t on t.id = tt.tenancy_id
                      where tt.profile_id = due.user_id and t.status in ('upcoming', 'active', 'notice'))
  union all
  select 'credit_report', a.id, a.user_id, 'screening-reports', a.credit_report_path
    from due join public.applications a on a.id = due.application_id
   where a.credit_report_path is not null
  union all
  select 'people', a.id, a.user_id, 'applicant-docs', e->>'path'
    from due join public.applications a on a.id = due.application_id, jsonb_array_elements(coalesce(a.people_documents, '[]'::jsonb)) e
   where e->>'path' is not null
  union all
  select 'people', a.id, a.user_id, 'screening-reports', e->>'path'
    from due join public.applications a on a.id = due.application_id, jsonb_array_elements(coalesce(a.credit_reports, '[]'::jsonb)) e
   where e->>'path' is not null
  union all
  select 'sensitive', s.id, null::uuid, 'applicant-docs', s.file_path
    from public.sensitive_documents s
   where s.file_path is not null
     and (s.application_id in (select application_id from due) or s.tenancy_id in (select id from ended))
     and not exists (select 1 from public.tenancies t where t.id = s.tenancy_id and t.status in ('upcoming', 'active', 'notice'))
  union all
  select 'manual_applicant', ap.id, null::uuid, 'applicant-docs', e->>'path'
    from public.applicants ap, jsonb_array_elements(coalesce(ap.documents, '[]'::jsonb)) e
   where ap.tenancy_id in (select id from ended)
     and e->>'path' is not null
$$;

revoke execute on function public.approved_applications_due(integer) from public, anon, authenticated;
revoke execute on function public.approved_files_due(integer) from public, anon, authenticated;
grant execute on function public.approved_applications_due(integer) to service_role;
grant execute on function public.approved_files_due(integer) to service_role;
