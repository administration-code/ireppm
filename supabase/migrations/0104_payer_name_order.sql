-- 0104: e-Transfer matching ignores the order of the sender's names.
-- Interac sometimes sends "James Nwagere Tochi" for the tenant "James Tochi Nwagere". Now:
--   same words in any order (2+ words)      → matched
--   sender's words all in the tenant's name → suggested (staff confirm on To Match)
-- Then unmatched payments are re-checked once.
-- Run AFTER 0103. Safe to re-run.

create or replace function public.payer_words(n text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct w order by w), '{}')
  from unnest(regexp_split_to_array(lower(regexp_replace(coalesce(n, ''), '[^[:alpha:][:space:]-]', '', 'g')), '[\s-]+')) w
  where length(w) > 1
$$;

create or replace function public.match_payer(p_name text, out match_id uuid, out suggest_id uuid)
returns record language plpgsql stable security definer set search_path = public as $$
declare
  k text := public.payer_key(p_name);
  w text[] := public.payer_words(p_name);
  ids uuid[];
begin
  if k = '' then return; end if;
  -- 1. A name staff matched before (payer aliases).
  select array_agg(distinct a.tenancy_id) into ids
    from public.payer_aliases a join public.tenancies t on t.id = a.tenancy_id
   where a.payer_key = k and t.status in ('upcoming', 'active', 'notice');
  if cardinality(ids) = 1 then match_id := ids[1]; return; end if;
  -- 2. A tenant's exact name.
  select array_agg(distinct tt.tenancy_id) into ids
    from public.tenancy_tenants tt join public.tenancies t on t.id = tt.tenancy_id
   where public.payer_key(tt.full_name) = k and t.status in ('upcoming', 'active', 'notice');
  if cardinality(ids) = 1 then match_id := ids[1]; return; end if;
  -- 3. The same names in a different order.
  if cardinality(w) >= 2 then
    select array_agg(distinct tt.tenancy_id) into ids
      from public.tenancy_tenants tt join public.tenancies t on t.id = tt.tenancy_id
     where public.payer_words(tt.full_name) = w and t.status in ('upcoming', 'active', 'notice');
    if cardinality(ids) = 1 then match_id := ids[1]; return; end if;
    -- 4. All the sender's names appear in one tenant's name (e.g. a middle name left out): suggest.
    select array_agg(distinct tt.tenancy_id) into ids
      from public.tenancy_tenants tt join public.tenancies t on t.id = tt.tenancy_id
     where public.payer_words(tt.full_name) @> w and t.status in ('upcoming', 'active', 'notice');
    if cardinality(ids) = 1 then suggest_id := ids[1]; return; end if;
  end if;
  -- 5. First name only: suggest.
  select array_agg(distinct tt.tenancy_id) into ids
    from public.tenancy_tenants tt join public.tenancies t on t.id = tt.tenancy_id
   where t.status in ('upcoming', 'active', 'notice')
     and split_part(k, ' ', 1) <> ''
     and (split_part(public.payer_key(tt.full_name), ' ', 1) = split_part(k, ' ', 1)
          or public.payer_key(tt.full_name) like '% ' || split_part(k, ' ', 1));
  if cardinality(ids) = 1 then suggest_id := ids[1]; end if;
end;
$$;

-- Re-check unmatched e-Transfers once with the new rules.
with m as (
  select p.id, (public.match_payer(p.payer_name)).*
  from public.payments p
  where p.status = 'unmatched' and p.payer_name is not null
)
update public.payments p
   set tenancy_id = coalesce(m.match_id, p.tenancy_id),
       suggested_tenancy_id = case when m.match_id is null then coalesce(m.suggest_id, p.suggested_tenancy_id) else p.suggested_tenancy_id end,
       status = case when m.match_id is not null then 'matched' else p.status end,
       match_method = case when m.match_id is not null then 'auto_name' else p.match_method end,
       matched_at = case when m.match_id is not null then now() else p.matched_at end
  from m
 where m.id = p.id and (m.match_id is not null or m.suggest_id is not null);
