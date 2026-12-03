-- 0118: Rental Analyses: bedrooms and bathrooms in a finished basement, shown as "2 + 1" (MLS style)
-- when a house is rented as one home. Run AFTER 0117. Safe to re-run.
alter table public.rental_analyses add column if not exists basement_bedrooms numeric(4, 1);
alter table public.rental_analyses add column if not exists basement_bathrooms numeric(4, 1);
