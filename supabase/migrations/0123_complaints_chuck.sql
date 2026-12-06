-- 0123: Chuck is told when a complaint is assigned to him (phone notification and email), sees his
-- assigned complaints in the Agent Portal and adds follow-ups there. Run AFTER 0122. Safe to re-run.
-- The Agent Portal reads complaints through the website only (the table stays staff only).

alter table public.complaints add column if not exists chuck_notified_at timestamptz;
