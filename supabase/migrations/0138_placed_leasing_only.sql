-- 0138: "Placed (leasing only)" tenancies.
--
-- For a leasing-only property or unit, IRep's job ends once the lease is signed and the leasing fee is
-- recorded. The tenancy is then marked 'placed': it drops out of every working list (Tenants, PAD Enrolment,
-- Rent and arrears, Today, notice and invite recipients) and its tenants get no automated email, because
-- those lists all look at upcoming/active/notice tenancies. It stays on the unit page and under the Tenants
-- page's "Placed (leasing only)" filter, with the lease, application and leasing fee history.
--
-- Staff can mark one by hand on the unit page; the daily job marks leasing-only tenancies whose lease is
-- signed and whose leasing fee is recorded (or that are marked "no leasing fee").

alter table public.tenancies drop constraint if exists tenancies_status_check;
alter table public.tenancies add constraint tenancies_status_check check (status in ('upcoming', 'active', 'notice', 'ended', 'placed'));
alter table public.tenancies add column if not exists placed_at timestamptz;
alter table public.tenancies add column if not exists placed_by_name text;

-- A placed tenancy still has someone living in the unit.
create or replace function public.sync_unit_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('active', 'notice', 'placed') then
    update public.units set status = 'occupied' where id = new.unit_id and status <> 'occupied';
  elsif new.status = 'ended' and (tg_op = 'INSERT' or old.status is distinct from 'ended') then
    update public.units set status = 'turnover'
      where id = new.unit_id
        and not exists (select 1 from public.tenancies t
                        where t.unit_id = new.unit_id and t.id <> new.id and t.status in ('active', 'notice', 'placed'));
  end if;
  return new;
end;
$$;

-- Leasing-only tenancies not placed yet, and whether each is ready (lease signed, leasing fee recorded).
create or replace function public.leasing_only_to_place()
returns table (tenancy_id uuid, address text, unit text, tenants text, status text, start_date date, archived boolean, lease_signed boolean, fee_recorded boolean)
language sql
stable
security definer
set search_path = public
as $$
  select t.id, p.address, u.label,
         (select string_agg(tt.full_name, ', ' order by tt.is_primary desc, tt.full_name) from public.tenancy_tenants tt where tt.tenancy_id = t.id),
         t.status, t.start_date, coalesce(p.archived, false),
         exists (select 1 from public.signature_requests s where s.tenancy_id = t.id and s.kind = 'lease' and s.status = 'completed'),
         t.no_leasing_fee is not null
           or exists (select 1 from public.leasing_fee_lines f
                       where f.tenancy_id = t.id
                          or (f.tenancy_id is null and f.property_id = p.id
                              and f.period between (coalesce(t.start_date, current_date) - 120) and (coalesce(t.start_date, current_date) + 120)))
    from public.tenancies t
    join public.units u on u.id = t.unit_id
    join public.properties p on p.id = u.property_id
   where t.status in ('upcoming', 'active', 'notice')
     and not coalesce(p.is_practice, false)
     and (p.management_package = 'leasing_only' or u.management_type = 'leasing_only')
$$;
revoke execute on function public.leasing_only_to_place() from public, anon, authenticated;
grant execute on function public.leasing_only_to_place() to service_role;
