-- 0134: Interac auto-matching decides the kind from the amount, not just the name.
--   After a payment is tied to a tenancy by name or sender rule, its amount is compared with that payer's
--   open items:
--     * their own open utility share(s) (one bill or several)      → kind utility
--     * their usual rent share, the tenancy's rent, or its arrears → kind rent
--     * rent + utility share(s)                                    → split into a rent line and a utility line
--     * none of these                                               → back to To Match, with the tenancy suggested
--   Shared utility charges written "3 of 5 shares × $36.03 (Khushal, Amrit Pal Singh, Namanpreet Singh)"
--   are matched per person: the payer's own share, not the whole charge.
--   payments.match_reason records why (auto_amount_rent / _utility / _split / _unclear), and an auto-match
--   that changes the rent balance of a tenancy with an open N4 or L1 is flagged (payments.match_flag).
-- Run AFTER 0133. Safe to re-run.

alter table public.payments add column if not exists match_reason text;
alter table public.payments add column if not exists match_flag text;
alter table public.payments add column if not exists match_flag_cleared_at timestamptz;
create index if not exists payments_match_flag_idx on public.payments (received_on) where match_flag is not null and match_flag_cleared_at is null;

-- Two spellings of one person's name: every word of one appears in the other ("Amrit Singh" / "Amrit Pal Singh").
create or replace function public.names_match(a text, b text)
returns boolean
language sql
immutable
as $$
  select cardinality(public.payer_words(a)) > 0 and cardinality(public.payer_words(b)) > 0
     and (public.payer_words(a) <@ public.payer_words(b) or public.payer_words(b) <@ public.payer_words(a))
$$;

-- An N4 being prepared or served, or an L1 filed, on the tenancy.
create or replace function public.has_open_arrears_notice(p_tenancy uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.notices n where n.tenancy_id = p_tenancy and n.form = 'N4' and n.status in ('served', 'filed_ltb', 'order_issued'))
      or exists (select 1 from public.signature_requests s where s.tenancy_id = p_tenancy and s.kind = 'N4' and s.status in ('draft', 'sent', 'delivered'))
$$;

-- What a payment from p_payer of p_amount most likely is, for one tenancy.
-- Returns { kind: rent | utility | split | none, rent, utility, period, note }.
create or replace function public.classify_tenancy_payment(p_tenancy uuid, p_payer text, p_amount numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  amt bigint := round(coalesce(p_amount, 0) * 100);
  c record;
  m text[];
  nm text;
  hits integer;
  share bigint;
  paid bigint;
  rem bigint;
  opens bigint[] := '{}';
  periods date[] := '{}';
  util_out bigint;
  rents bigint[] := '{}';
  v numeric;
  n integer;
  mask integer;
  s bigint;
  j integer;
  pmin date;
  r bigint;
begin
  if p_tenancy is null or amt <= 0 then return jsonb_build_object('kind', 'none', 'note', ''); end if;

  -- Utility owed on the tenancy overall (charges less utility payments): a cap on any utility match.
  select coalesce((select sum(round(amount * 100)) from public.rent_charges where tenancy_id = p_tenancy and kind = 'utility'), 0)
       - coalesce((select sum(round(amount * 100)) from public.payments where tenancy_id = p_tenancy and kind = 'utility' and status = 'matched'), 0)
    into util_out;

  -- The payer's open utility shares, oldest first. Their earlier utility payments cover their oldest shares.
  select coalesce(sum(round(x.amount * 100)), 0) into paid
    from public.payments x
   where x.tenancy_id = p_tenancy and x.kind = 'utility' and x.status = 'matched' and public.names_match(x.payer_name, p_payer);
  for c in select period, amount, coalesce(description, '') as description from public.rent_charges
            where tenancy_id = p_tenancy and kind = 'utility' and amount > 0 order by period, created_at loop
    m := regexp_match(c.description, '(\d+)\s+of\s+(\d+)\s+shares?\s*[×xX*]\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*\(([^)]*)\)');
    if m is not null then
      hits := 0;
      foreach nm in array regexp_split_to_array(m[4], '\s*(?:,|&|\sand\s)\s*') loop
        if public.names_match(nm, p_payer) then hits := hits + 1; end if;
      end loop;
      if hits <> 1 then continue; end if;          -- not this payer's share (or can't tell whose)
      share := round(replace(m[3], ',', '')::numeric * 100);
    else
      share := round(c.amount * 100);              -- a charge not split by person
    end if;
    if paid >= share then
      paid := paid - share;
      continue;
    end if;
    rem := share - paid;
    paid := 0;
    opens := opens || rem;
    periods := periods || c.period;
  end loop;

  -- Rent amounts this payer would send: their last rent payment, the tenancy's rent, this month's charge, the arrears.
  select x.amount into v from public.payments x
   where x.tenancy_id = p_tenancy and x.kind = 'rent' and x.status = 'matched' and public.names_match(x.payer_name, p_payer)
   order by x.received_on desc, x.created_at desc limit 1;
  if v > 0 then rents := rents || round(v * 100)::bigint; end if;
  select t.rent into v from public.tenancies t where t.id = p_tenancy;
  if v > 0 then rents := rents || round(v * 100)::bigint; end if;
  select rc.amount into v from public.rent_charges rc
   where rc.tenancy_id = p_tenancy and rc.kind = 'rent' and rc.period = date_trunc('month', current_date)::date limit 1;
  if v > 0 then rents := rents || round(v * 100)::bigint; end if;
  select sum(rc.outstanding) into v from public.rent_collection rc where rc.tenancy_id = p_tenancy and rc.outstanding > 0;
  if v > 0 then rents := rents || round(v * 100)::bigint; end if;

  -- 1. Utility share(s): one bill or the sum of several (up to the 10 oldest open shares).
  n := least(cardinality(opens), 10);
  if n > 0 and amt <= util_out then
    for mask in 1 .. (1 << n) - 1 loop
      s := 0; pmin := null;
      for j in 1 .. n loop
        if (mask >> (j - 1)) & 1 = 1 then
          s := s + opens[j];
          pmin := least(coalesce(pmin, periods[j]), periods[j]);
        end if;
      end loop;
      if s = amt then
        return jsonb_build_object('kind', 'utility', 'utility', amt / 100.0, 'period', pmin);
      end if;
    end loop;
  end if;

  -- 2. Rent.
  if amt = any (rents) then return jsonb_build_object('kind', 'rent', 'rent', amt / 100.0); end if;

  -- 3. Rent plus utility share(s): split.
  if n > 0 then
    foreach r in array rents loop
      if r >= amt or amt - r > util_out then continue; end if;
      for mask in 1 .. (1 << n) - 1 loop
        s := 0; pmin := null;
        for j in 1 .. n loop
          if (mask >> (j - 1)) & 1 = 1 then
            s := s + opens[j];
            pmin := least(coalesce(pmin, periods[j]), periods[j]);
          end if;
        end loop;
        if r + s = amt then
          return jsonb_build_object('kind', 'split', 'rent', r / 100.0, 'utility', s / 100.0, 'period', pmin);
        end if;
      end loop;
    end loop;
  end if;

  -- 4. Neither: staff choose.
  return jsonb_build_object('kind', 'none', 'note',
    format('Amount %s doesn''t match this payer''s rent (%s) or open utility shares (%s). Check what it''s for.',
      to_char(amt / 100.0, 'FM$999,990.00'),
      coalesce((select string_agg(distinct to_char(x / 100.0, 'FM$999,990.00'), ', ') from unnest(rents) x), 'none on file'),
      coalesce((select string_agg(to_char(x / 100.0, 'FM$999,990.00'), ', ') from unnest(opens) x), 'none')));
end;
$$;
revoke execute on function public.classify_tenancy_payment(uuid, text, numeric) from public, anon;
grant execute on function public.classify_tenancy_payment(uuid, text, numeric) to authenticated, service_role;

create or replace function public.payments_rules()
returns trigger
language plpgsql
as $function$
declare
  m record;
  pr record;
  cls jsonb;
  auto_period boolean := false;
  oldest date;
  i integer := 0;
begin
  if tg_op = 'INSERT' then
    if new.tenancy_id is not null then
      new.match_method := coalesce(new.match_method, case new.source
        when 'import' then 'import' when 'payprop' then 'payprop_batch' when 'split' then 'split' else 'manual_entry' end);
      new.matched_by := coalesce(new.matched_by, auth.uid());
      new.matched_at := coalesce(new.matched_at, now());
    elsif new.status = 'unmatched' and new.payer_name is not null then
      select * into pr from public.payer_rules r
       where public.payer_key(r.payer_name) = public.payer_key(new.payer_name)
       order by r.created_at desc limit 1;
      if found and pr.action = 'ignore' then
        new.status := 'ignored';
        new.notes := concat_ws(' ', nullif(new.notes, ''), coalesce(pr.note, 'Sender rule: not rent for a property we manage.'));
      elsif found and pr.action = 'tenancy' then
        new.tenancy_id := pr.tenancy_id;
        new.match_method := 'sender_rule';
        new.matched_at := now();
      else
        select * into m from public.match_payer(new.payer_name);
        new.tenancy_id := m.match_id;
        new.suggested_tenancy_id := coalesce(new.suggested_tenancy_id, m.suggest_id);
        if new.tenancy_id is not null then
          new.match_method := 'auto_name';
          new.matched_at := now();
        end if;
      end if;

      -- The amount decides the kind (rent, utility, both or unclear), not just the name.
      if new.tenancy_id is not null and new.match_method in ('auto_name', 'sender_rule') and coalesce(new.kind, 'rent') = 'rent' then
        cls := public.classify_tenancy_payment(new.tenancy_id, new.payer_name, new.amount);
        if cls->>'kind' = 'utility' then
          new.kind := 'utility';
          new.period := (cls->>'period')::date;
          new.match_reason := 'auto_amount_utility';
        elsif cls->>'kind' = 'rent' then
          new.match_reason := 'auto_amount_rent';
        elsif cls->>'kind' = 'split' then
          new.status := 'split';                       -- the rent and utility lines are added after insert
          new.match_reason := 'auto_amount_split';
        else
          new.suggested_tenancy_id := new.tenancy_id;
          new.tenancy_id := null;
          new.match_method := null;
          new.matched_at := null;
          new.match_reason := 'auto_amount_unclear';
          new.notes := concat_ws(' ', nullif(new.notes, ''), cls->>'note');
        end if;
        if new.tenancy_id is not null and new.kind = 'rent' and new.status <> 'split' and public.has_open_arrears_notice(new.tenancy_id) then
          new.match_flag := 'Auto-matched as rent on a tenancy with an open N4 or L1. Check it before it changes the arrears.';
        end if;
      end if;
    end if;
  elsif tg_op = 'UPDATE' and new.tenancy_id is distinct from old.tenancy_id then
    if new.tenancy_id is null then
      new.match_method := null; new.matched_by := null; new.matched_at := null;
    else
      new.match_method := case when auth.uid() is null then coalesce(nullif(new.match_method, old.match_method), 'system') else 'staff_match' end;
      new.matched_by := auth.uid();
      new.matched_at := now();
    end if;
  end if;

  if new.period is null and new.kind = 'rent' then
    auto_period := true;
    new.period := case when extract(day from new.received_on) >= 25
                       then (date_trunc('month', new.received_on) + interval '1 month')::date
                       else date_trunc('month', new.received_on)::date end;
  end if;

  if auto_period and new.tenancy_id is not null and new.method not in ('last_month_applied', 'paid_to_owner') then
    select min(rc.period) into oldest from public.rent_collection rc
     where rc.tenancy_id = new.tenancy_id and rc.period < new.period and rc.outstanding > 0;
    if oldest is not null then
      new.period := oldest;
    else
      while i < 3 and public.rent_month_paid(new.tenancy_id, new.period, new.id) loop
        new.period := (new.period + interval '1 month')::date;
        i := i + 1;
      end loop;
    end if;
  end if;

  if new.status in ('split', 'ignored') then
    null;
  elsif new.tenancy_id is not null then
    new.status := 'matched';
  else
    new.status := 'unmatched';
  end if;
  return new;
end;
$function$;

-- A payment split automatically (rent + utility): add the two lines under it.
create or replace function public.payments_auto_split()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  cls jsonb;
  flag text;
begin
  if new.status <> 'split' or new.match_reason is distinct from 'auto_amount_split' or new.tenancy_id is null then return new; end if;
  if exists (select 1 from public.payments c where c.parent_id = new.id) then return new; end if;
  cls := public.classify_tenancy_payment(new.tenancy_id, new.payer_name, new.amount);
  if cls->>'kind' <> 'split' then
    update public.payments set status = 'unmatched', suggested_tenancy_id = tenancy_id, tenancy_id = null, match_reason = 'auto_amount_unclear',
           notes = concat_ws(' ', nullif(notes, ''), 'Looked like rent plus utilities, but the split didn''t add up. Check what it''s for.')
     where id = new.id;
    return new;
  end if;
  flag := case when public.has_open_arrears_notice(new.tenancy_id)
               then 'Auto-matched as rent on a tenancy with an open N4 or L1. Check it before it changes the arrears.' end;
  insert into public.payments (tenancy_id, amount, received_on, method, kind, period, payer_name, source, parent_id, sent_to, match_method, match_reason, match_flag, notes)
  values
    (new.tenancy_id, (cls->>'rent')::numeric, new.received_on, new.method, 'rent', null, new.payer_name, 'split', new.id, new.sent_to, new.match_method, 'auto_amount_split', flag,
     'Rent part of a rent + utilities e-Transfer (split automatically).'),
    (new.tenancy_id, (cls->>'utility')::numeric, new.received_on, new.method, 'utility', (cls->>'period')::date, new.payer_name, 'split', new.id, new.sent_to, new.match_method, 'auto_amount_split', null,
     'Utility part of a rent + utilities e-Transfer (split automatically).');
  return new;
end;
$function$;

drop trigger if exists payments_auto_split on public.payments;
create trigger payments_auto_split after insert on public.payments
  for each row when (new.status = 'split' and new.match_reason = 'auto_amount_split')
  execute function public.payments_auto_split();
