-- 0114: archive landlords (and their properties) without deleting anything, and reinstate them later.
-- Archived landlords, their properties and the tenants at those properties get no emails from the portal,
-- and they're hidden from the working lists. Reinstating brings everything back as it was.
-- Run AFTER 0113. Safe to re-run.
alter table public.owners add column if not exists archived_at timestamptz;
alter table public.owners add column if not exists archive_note text;
alter table public.properties add column if not exists archived_at timestamptz;
-- Properties archived because their landlord was archived (so reinstating the landlord brings back only those).
alter table public.properties add column if not exists archived_with_owner boolean not null default false;
update public.properties set archived_at = coalesce(archived_at, updated_at, now()) where archived and archived_at is null;
