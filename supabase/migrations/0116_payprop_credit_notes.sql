-- 0116: track PayProp credit notes for rent paid outside PayProp (e-Transfer, cash, direct deposit).
-- PayProp still shows that rent as owing until a credit note is issued there; staff tick it off here.
-- Run AFTER 0115. Safe to re-run.
alter table public.payments add column if not exists payprop_credit text;
alter table public.payments add column if not exists payprop_credit_at timestamptz;
alter table public.payments add column if not exists payprop_credit_note text;
alter table public.payments drop constraint if exists payments_payprop_credit_check;
alter table public.payments add constraint payments_payprop_credit_check check (payprop_credit is null or payprop_credit in ('done', 'not_needed'));
