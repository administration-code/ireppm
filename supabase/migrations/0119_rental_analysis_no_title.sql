-- 0119: Rental Analyses are prepared by "Rishi Bakshi" (no "Broker" title). Run AFTER 0118. Safe to re-run.
alter table public.rental_analyses alter column prepared_by set default 'Rishi Bakshi';
update public.rental_analyses set prepared_by = 'Rishi Bakshi' where prepared_by = 'Rishi Bakshi, Broker';
update public.email_templates set body = replace(body, 'Rishi Bakshi, Broker', 'Rishi Bakshi') where key = 'rental_analysis';
