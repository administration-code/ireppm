-- 0122: tenants and Chuck can log complaints from their portals. Run AFTER 0121. Safe to re-run.
-- Complaints stay staff only: the portals send them through the website (which checks who's asking),
-- and each portal only reads back a short status of the complaints that person logged.

alter table public.complaints add column if not exists submitted_via text not null default 'staff';
alter table public.complaints drop constraint if exists complaints_submitted_via_check;
alter table public.complaints add constraint complaints_submitted_via_check check (submitted_via in ('staff', 'tenant_portal', 'agent_portal'));
alter table public.complaints add column if not exists submitted_by uuid references auth.users (id) on delete set null;
alter table public.complaints add column if not exists partner_id uuid references public.partners (id) on delete set null;

-- "Portal" as a way a complaint came in.
alter table public.complaints drop constraint if exists complaints_channel_check;
alter table public.complaints add constraint complaints_channel_check check (channel in ('email', 'phone', 'text', 'in_person', 'portal'));

-- Tenant portal: the complaints this tenant sent through the portal. Date, category, what they wrote, status.
create or replace function public.my_complaints()
returns table (id uuid, received_at timestamptz, tenancy_id uuid, category text, description text, status text)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.received_at, c.complainant_tenancy_id, c.category, c.description, c.status
    from public.complaints c
   where c.submitted_via = 'tenant_portal'
     and c.submitted_by = auth.uid()
   order by c.received_at desc
   limit 50;
$$;
revoke execute on function public.my_complaints() from public, anon;
grant execute on function public.my_complaints() to authenticated;
