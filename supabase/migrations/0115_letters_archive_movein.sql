-- 0115:
--  * Landlord letters are never prepared for archived landlords, or for landlords whose properties are all
--    archived or test (practice) properties. Drafts already made for them are removed when letters are prepared.
--  * When a tenancy is ended, the unit's next tenancy starts right away if its start date has come
--    (so a late move-out record doesn't leave the new tenant stuck as "upcoming").
-- Run AFTER 0114. Safe to re-run.

create or replace function public.draft_owner_letters(p_period date)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  m date := date_trunc('month', p_period)::date;
  n integer := 0;
  o record;
begin
  if auth.uid() is not null and not public.is_staff() then
    raise exception 'Staff only';
  end if;
  -- Remove drafts for landlords who shouldn't get one.
  delete from public.owner_letters l
   where l.period = m and l.status = 'draft'
     and (exists (select 1 from public.owners ow where ow.id = l.owner_id and ow.archived_at is not null)
          or not exists (select 1 from public.properties pr where pr.owner_id = l.owner_id and not pr.archived and not pr.is_practice));
  for o in
    select distinct ow.id
      from public.owners ow
      join public.properties pr on pr.owner_id = ow.id and not pr.archived and not pr.is_practice
     where ow.archived_at is null
  loop
    insert into public.owner_letters (owner_id, period, data)
    values (o.id, m, public.owner_letter_data(o.id, m))
    on conflict (owner_id, period) do update set data = excluded.data where public.owner_letters.status = 'draft';
    n := n + 1;
  end loop;
  return n;
end;
$function$;

create or replace function public.start_next_tenancy()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'ended' and old.status is distinct from 'ended' then
    update public.tenancies t
       set status = 'active'
     where t.unit_id = new.unit_id
       and t.status = 'upcoming'
       and t.start_date <= (now() at time zone 'America/Toronto')::date
       and not exists (select 1 from public.tenancies x where x.unit_id = new.unit_id and x.status in ('active', 'notice') and x.id <> t.id);
  end if;
  return new;
end;
$$;
drop trigger if exists tenancies_start_next on public.tenancies;
create trigger tenancies_start_next after update of status on public.tenancies
  for each row execute function public.start_next_tenancy();
