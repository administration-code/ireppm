-- 0135: A property's Agreement start is when IRep first started managing it (the first term), not the latest
--       renewal. The current term's end stays in agreement_renewal and moves with each renewal.
--   * record_property_renewal no longer overwrites agreement_start (only fills it if empty).
--   * properties_term_dates only fills agreement_renewal when it's empty (it used to reset it to one year
--     after the start whenever the start changed, which would undo renewals).
--   * Properties whose start was overwritten by a renewal get their first term's start back.
-- Run AFTER 0134. Safe to re-run.

create or replace function public.properties_term_dates()
returns trigger
language plpgsql
as $function$
begin
  if new.agreement_start is not null and new.agreement_renewal is null then
    new.agreement_renewal := public.one_year_term_end(new.agreement_start);
  end if;
  -- Promo: defaults to the first year of the agreement.
  if coalesce(new.promo_discount, 0) <> 0 then
    if new.promo_start is null then new.promo_start := coalesce(new.agreement_start, current_date); end if;
    if new.promo_end is null then new.promo_end := public.one_year_term_end(new.promo_start); end if;
  end if;
  return new;
end;
$function$;

do $$
declare
  src text;
begin
  select pg_get_functiondef('public.record_property_renewal'::regproc) into src;
  if position('set agreement_start = p_start, agreement_renewal = p_end' in src) > 0 then
    src := replace(src, 'set agreement_start = p_start, agreement_renewal = p_end',
                        'set agreement_start = coalesce(agreement_start, p_start), agreement_renewal = p_end');
    execute src;
  end if;
end $$;

update public.properties p
   set agreement_start = a.first_start
  from (select property_id, min(term_start) as first_start from public.property_agreements group by 1) a
 where a.property_id = p.id and a.first_start is not null and p.agreement_start is distinct from a.first_start;
