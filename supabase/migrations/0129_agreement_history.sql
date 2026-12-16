-- 0129: Agreement History. Run AFTER 0128. Safe to re-run (the backfill only adds rows for properties without any).
-- One row per management-agreement term (Initial = 0, Renewal 1 = 1, …) on each property, with the option, fee,
-- add-ons, discount, signed date and the signed contract (DocuSign envelope or an uploaded PDF).
-- "Record renewal" (record_property_renewal) closes the current term, adds the new one, schedules the matching
-- Management Fee Change and updates the property's Agreement start and First year end.
-- Landlords read their own rows (without staff notes) through my_property_agreements once staff have checked them.

create table if not exists public.property_agreements (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  term_no integer not null check (term_no >= 0),            -- 0 = Initial, 1 = Renewal 1, …
  term_start date,                                           -- null only for backfilled terms with no start on record
  term_end date,
  option text not null default 'standard' check (option in ('locked', 'standard', 'custom')),
  monthly_fee numeric(10,2) check (monthly_fee is null or monthly_fee >= 0),  -- before HST, after the discount
  addons jsonb not null default '[]'::jsonb,                 -- [{ key, name, price }]
  discount numeric(10,2) not null default 0 check (discount >= 0),            -- monthly
  signed_on date,
  signature_request_id uuid references public.signature_requests (id) on delete set null,
  contract_path text,                                        -- uploaded PDF in the signed-documents bucket
  contract_name text,
  notes text,                                                -- staff only
  fee_change_id uuid references public.property_fee_changes (id) on delete set null,
  source text not null default 'staff' check (source in ('staff', 'backfill')),
  checked_at timestamptz,                                    -- shown to the landlord once checked
  checked_by uuid,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, term_no),
  check (term_end is null or term_start is null or term_end >= term_start)
);
create index if not exists property_agreements_property_idx on public.property_agreements (property_id, term_no);

drop trigger if exists property_agreements_touch on public.property_agreements;
create trigger property_agreements_touch before update on public.property_agreements
  for each row execute function public.touch_updated_at();

alter table public.property_agreements enable row level security;
drop policy if exists "property_agreements: staff all" on public.property_agreements;
create policy "property_agreements: staff all" on public.property_agreements for all using (public.is_staff()) with check (public.is_staff());
revoke all on public.property_agreements from anon;

-- Landlords: their own properties' checked terms, without staff notes or file paths.
create or replace view public.my_property_agreements as
select a.id, a.property_id, pr.address, a.term_no, a.term_start, a.term_end, a.option, a.monthly_fee, a.addons, a.discount,
       a.signed_on, (a.contract_path is not null or s.signed_file_path is not null) as has_contract
  from public.property_agreements a
  join public.properties pr on pr.id = a.property_id
  join public.owners o on o.id = pr.owner_id
  left join public.signature_requests s on s.id = a.signature_request_id and s.status = 'completed'
 where o.profile_id = auth.uid() and not pr.archived and a.checked_at is not null;
revoke all on public.my_property_agreements from anon;
grant select on public.my_property_agreements to authenticated;

-- Record a renewal: close the term in force, add the new one, schedule the fee change, update the property.
create or replace function public.record_property_renewal(
  p_property_id uuid, p_start date, p_end date, p_option text, p_fee numeric,
  p_addons jsonb default '[]'::jsonb, p_discount numeric default 0, p_signed_on date default null,
  p_signature_request_id uuid default null, p_contract_path text default null, p_contract_name text default null,
  p_notes text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  cur public.property_agreements;
  fc_id uuid;
  new_id uuid;
  month date;
begin
  if not public.is_staff() and auth.uid() is not null then raise exception 'Staff only'; end if;
  if p_start is null then raise exception 'Add the new term''s start date.'; end if;
  if p_end is not null and p_end < p_start then raise exception 'The term ends before it starts.'; end if;
  if p_option not in ('locked', 'standard', 'custom') then raise exception 'Choose the option.'; end if;
  if p_fee is null or p_fee < 0 then raise exception 'Add the monthly fee.'; end if;

  select * into cur from public.property_agreements where property_id = p_property_id order by term_no desc limit 1 for update;
  if found and cur.term_start is not null and p_start <= cur.term_start then
    raise exception 'The new term has to start after the current one (%).', to_char(cur.term_start, 'FMMon FMDD, YYYY');
  end if;
  if found and (cur.term_end is null or cur.term_end >= p_start) then
    update public.property_agreements set term_end = p_start - 1 where id = cur.id;
  end if;

  -- Statements switch in the start month.
  month := date_trunc('month', p_start)::date;
  insert into public.property_fee_changes (property_id, effective_month, rate_type, amount, note)
  values (p_property_id, month, p_option, p_fee,
          'Renewal ' || (coalesce(cur.term_no, -1) + 1) || ' from ' || to_char(p_start, 'FMMon FMDD, YYYY') || ' (Agreement History)')
  on conflict (property_id, effective_month) do update
    set rate_type = excluded.rate_type, amount = excluded.amount,
        note = coalesce(public.property_fee_changes.note || ' · ', '') || 'Matched to Renewal ' || (coalesce(cur.term_no, -1) + 1)
  returning id into fc_id;

  insert into public.property_agreements (property_id, term_no, term_start, term_end, option, monthly_fee, addons, discount,
                                          signed_on, signature_request_id, contract_path, contract_name, notes, fee_change_id,
                                          source, checked_at, checked_by)
  values (p_property_id, coalesce(cur.term_no, -1) + 1, p_start, p_end, p_option, p_fee, coalesce(p_addons, '[]'::jsonb),
          coalesce(p_discount, 0), p_signed_on, p_signature_request_id, p_contract_path, p_contract_name, nullif(trim(p_notes), ''),
          fc_id, 'staff', now(), auth.uid())
  returning id into new_id;

  update public.properties set agreement_start = p_start, agreement_renewal = p_end where id = p_property_id;
  return new_id;
end;
$$;
revoke execute on function public.record_property_renewal(uuid, date, date, text, numeric, jsonb, numeric, date, uuid, text, text, text) from public, anon;
grant execute on function public.record_property_renewal(uuid, date, date, text, numeric, jsonb, numeric, date, uuid, text, text, text) to authenticated;

-- Backfill: every property without agreement rows gets its Initial term from what it already has. Properties whose
-- re-signed DocuSign contract (completed) starts a new term also get that as Renewal 1, lined up with any fee change
-- already scheduled for its start month. Backfilled rows are not shown to landlords until staff check them.
do $$
declare
  p record;
  pm record;
  c jsonb;
  addons jsonb;
  before_fee numeric;
  fc record;
  commence date;
  since date;
  disc numeric;
begin
  for p in select * from public.properties pr
            where not pr.archived and not coalesce(pr.is_practice, false)
              and not exists (select 1 from public.property_agreements a where a.property_id = pr.id) loop
    select coalesce(jsonb_agg(jsonb_build_object('key', a.addon_key, 'name', coalesce(r.name, a.addon_key),
                                                 'price', coalesce(a.monthly_price, r.amount)) order by a.addon_key), '[]'::jsonb)
      into addons
      from public.property_addons a left join public.service_rates r on r.key = a.addon_key
     where a.property_id = p.id;
    before_fee := null;
    pm := null;
    fc := null;
    select amount into before_fee from public.property_fee_changes where property_id = p.id and rate_type = 'before_schedule';
    select * into pm from public.signature_requests
     where property_id = p.id and kind = 'pm_contract' and status = 'completed' order by completed_at desc limit 1;
    c := case when pm.id is not null then pm.terms -> 'contract' else null end;
    commence := nullif(c ->> 'commencement_date', '')::date;
    since := nullif(c ->> 'managed_since', '')::date;
    disc := greatest(coalesce(p.fee_discount, 0), 0);

    if pm.id is not null and c ->> 'engagement' = 'resign' and commence is not null and since is not null and commence > since then
      -- Initial: from when we started managing until the re-signed contract starts.
      insert into public.property_agreements (property_id, term_no, term_start, term_end, option, monthly_fee, addons, discount, notes, source)
      values (p.id, 0, since, commence - 1,
              case when p.custom_fee then 'custom' when disc > 0 then 'locked' else 'standard' end,
              coalesce(before_fee, p.monthly_fee), addons, disc,
              'Backfilled from the property record (managed since ' || to_char(since, 'FMMon FMDD, YYYY') || '). Attach the original signed contract.', 'backfill');
      select * into fc from public.property_fee_changes
       where property_id = p.id and effective_month = date_trunc('month', commence)::date and rate_type <> 'before_schedule';
      insert into public.property_agreements (property_id, term_no, term_start, term_end, option, monthly_fee, addons, discount,
                                              signed_on, signature_request_id, fee_change_id, notes, source)
      values (p.id, 1, commence, nullif(pm.terms ->> 'agreement_renewal', '')::date,
              case when fc.id is not null and fc.rate_type in ('locked', 'standard', 'custom') then fc.rate_type
                   when coalesce((c ->> 'monthly_discount')::numeric, 0) > 0 then 'locked' else 'standard' end,
              coalesce(fc.amount, p.monthly_fee), addons, coalesce((c ->> 'monthly_discount')::numeric, 0),
              (pm.completed_at at time zone 'America/Toronto')::date, pm.id, fc.id,
              'From the re-signed DocuSign contract' || case when fc.id is not null then ', lined up with the scheduled fee change.' else '.' end,
              'backfill');
    elsif pm.id is not null then
      -- The signed contract is the Initial term.
      insert into public.property_agreements (property_id, term_no, term_start, term_end, option, monthly_fee, addons, discount,
                                              signed_on, signature_request_id, notes, source)
      values (p.id, 0, coalesce(nullif(pm.terms ->> 'agreement_start', '')::date, commence, p.agreement_start),
              coalesce(nullif(pm.terms ->> 'agreement_renewal', '')::date, p.agreement_renewal),
              case when p.custom_fee then 'custom' when coalesce((c ->> 'monthly_discount')::numeric, 0) > 0 then 'locked' else 'standard' end,
              p.monthly_fee, addons, coalesce((c ->> 'monthly_discount')::numeric, disc),
              (pm.completed_at at time zone 'America/Toronto')::date, pm.id, 'From the signed DocuSign contract.', 'backfill');
    else
      insert into public.property_agreements (property_id, term_no, term_start, term_end, option, monthly_fee, addons, discount, notes, source)
      values (p.id, 0, p.agreement_start, p.agreement_renewal,
              case when p.custom_fee then 'custom' when disc > 0 or coalesce(p.promo_discount, 0) > 0 then 'locked' else 'standard' end,
              p.monthly_fee, addons, disc + coalesce(p.promo_discount, 0),
              'Backfilled from the property record' || case when p.agreement_start is null then ' (no start date on record)' else '' end
                || '. Attach the signed contract.', 'backfill');
    end if;
  end loop;
end;
$$;
