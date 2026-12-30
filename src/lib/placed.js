import "server-only";
import { staffName } from "@/lib/sensitive";

// "Placed (leasing only)" tenancies (0138). Once a leasing-only lease is signed and the leasing fee is recorded,
// IRep's part is done: the tenancy leaves every working list and its tenants get no automated email.

const LIVE = ["upcoming", "active", "notice"];

async function leasingOnly(sb, tenancyId) {
  const { data: t } = await sb
    .from("tenancies")
    .select("id, status, start_date, unit:units(management_type, property:properties(management_package, is_practice))")
    .eq("id", tenancyId)
    .maybeSingle();
  if (!t) return { error: "That tenancy wasn't found." };
  const lo = t.unit?.management_type === "leasing_only" || t.unit?.property?.management_package === "leasing_only";
  return { t, lo };
}

export async function placeTenancy(sb, staff, tenancyId, byName = null) {
  const { t, lo, error } = await leasingOnly(sb, tenancyId);
  if (error) return { error };
  if (!lo) return { error: "Only tenancies at leasing-only properties or units can be marked as placed." };
  if (!LIVE.includes(t.status)) return { error: t.status === "placed" ? "It's already marked as placed." : "Only a current or upcoming tenancy can be marked as placed." };
  const name = byName || (staff ? await staffName(sb, staff.id) : "Automatic (lease signed, leasing fee recorded)");
  const { error: upErr } = await sb.from("tenancies").update({ status: "placed", placed_at: new Date().toISOString(), placed_by_name: name }).eq("id", tenancyId);
  if (upErr) return { error: /tenancies_status_check|placed_at/.test(upErr.message || "") ? "Run migration 0138 first." : upErr.message };
  return { ok: true };
}

// Back to a working tenancy (e.g. marked by mistake, or IRep takes over management).
export async function unplaceTenancy(sb, tenancyId) {
  const { data: t } = await sb.from("tenancies").select("id, status, start_date").eq("id", tenancyId).maybeSingle();
  if (!t || t.status !== "placed") return { error: "That tenancy isn't marked as placed." };
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const { error } = await sb
    .from("tenancies")
    .update({ status: t.start_date && t.start_date > today ? "upcoming" : "active", placed_at: null, placed_by_name: null })
    .eq("id", tenancyId);
  return error ? { error: error.message } : { ok: true };
}

// Leasing-only tenancies not placed yet, with what's still missing.
export async function placeCandidates(sb) {
  const { data, error } = await sb.rpc("leasing_only_to_place");
  if (error) return { error: /leasing_only_to_place/.test(error.message || "") ? "Run migration 0138 first." : error.message };
  return { rows: data || [] };
}

// Daily: mark the ready ones (lease signed and leasing fee recorded).
export async function autoPlace(sb) {
  const out = await placeCandidates(sb);
  if (out.error) return { skipped: out.error };
  const ready = out.rows.filter((r) => r.lease_signed && r.fee_recorded);
  let placed = 0;
  for (const r of ready) if ((await placeTenancy(sb, null, r.tenancy_id)).ok) placed += 1;
  return { placed, waiting: out.rows.length - ready.length };
}
