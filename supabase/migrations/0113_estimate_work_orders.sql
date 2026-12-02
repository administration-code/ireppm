-- 0113: "Approve and Create Work Order" on a maintenance request with an estimate.
-- The estimate request is closed and a linked work order is created for the contractor.
--   estimate request.work_order_id  → the work order made from it
--   work order.estimate_request_id  → the estimate request it came from
-- Run AFTER 0112. Safe to re-run.
alter table public.maintenance_requests add column if not exists work_order_id uuid references public.maintenance_requests (id) on delete set null;
alter table public.maintenance_requests add column if not exists estimate_request_id uuid references public.maintenance_requests (id) on delete set null;
create index if not exists maintenance_requests_estimate_request_idx on public.maintenance_requests (estimate_request_id);
