import { getBrowserClient } from "@/lib/supabase";
import { refreshStaffCounts } from "@/lib/admin-nav";

export const METHOD_LABEL = {
  etransfer: "e-Transfer",
  payprop: "PayProp",
  cash: "Cash",
  direct_deposit: "Direct deposit",
  cheque: "Cheque",
  last_month_applied: "Last month's rent applied",
  paid_to_owner: "Paid to landlord directly",
  staff_pay: "Deducted from staff pay",
  other: "Other",
};
export const STAFF_PAY_PEOPLE = { chuck: "Chuck", rishi: "Rishi" };
// For showing a payment's method (includes ones staff don't pick, like an opening credit).
export const methodText = (m) => METHOD_LABEL[m] || (m === "opening_credit" ? "Opening credit (from the tracker)" : m || "");

export const PAYMENT_KIND_LABEL = {
  rent: "Rent",
  last_month_rent: "Last month's rent deposit",
  key_deposit: "Key deposit",
  utility: "Utilities",
  other: "Other",
};

export const CHARGE_KIND_LABEL = {
  rent: "Rent",
  opening_balance: "Opening balance",
  chargeback: "Chargeback",
  fee: "Fee",
  utility: "Utilities",
  lmr_topup: "Last month's rent top-up",
  other: "Other",
};

// Charge kinds staff can add by hand (rent charges come from generate_rent_charges).
export const MANUAL_CHARGE_KINDS = ["opening_balance", "chargeback", "fee", "utility", "lmr_topup", "other"];

export const CURRENT_STATUSES = ["upcoming", "active", "notice"];

export const RENT_TENANCY_SELECT =
  "id, status, rent, start_date, move_out_date, collects_rent, payprop_reference, payprop_letter_path, last_month_deposit, key_deposit, unit:units(id, label, property:properties(id, address, city)), tenancy_tenants(full_name, email, phone, is_primary, created_at)";

export function todayISO() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
}

// "2026-10" for the current month in Windsor.
export const thisMonth = () => todayISO().slice(0, 7);

// "2026-10" or "2026-10-14" -> "2026-10-01"
export function periodOf(value) {
  const m = /^(\d{4})-(\d{2})/.exec(String(value || ""));
  return m ? `${m[1]}-${m[2]}-01` : null;
}

export function monthLabel(period) {
  if (!period) return "—";
  const d = new Date(`${String(period).slice(0, 7)}-01T12:00:00`);
  if (Number.isNaN(d.getTime())) return period;
  return d.toLocaleDateString("en-CA", { month: "long", year: "numeric" });
}

export function shortDate(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" });
}

export function primaryTenant(tenancy) {
  const list = [...(tenancy?.tenancy_tenants || [])].sort(
    (a, b) => Number(b.is_primary) - Number(a.is_primary) || String(a.created_at).localeCompare(String(b.created_at))
  );
  return list[0]?.full_name || "No tenant recorded";
}

export function tenancyAddress(tenancy) {
  const u = tenancy?.unit;
  if (!u) return "";
  return [u.property?.address, u.label].filter(Boolean).join(", ");
}

export const tenancyLabel = (t) => `${primaryTenant(t)} — ${tenancyAddress(t)}`;

// Everything a tenancy can be searched by: every tenant's name plus the address.
export const tenancySearchText = (t) =>
  [...(t.tenancy_tenants || []).map((p) => p.full_name), tenancyAddress(t), t.unit?.property?.city]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

export const cents = (v) => Math.round(Number(v || 0) * 100);

export function checkAmount(value, label = "amount", { allowNegative = false } = {}) {
  const v = String(value ?? "").trim();
  const re = allowNegative ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/;
  if (!re.test(v) || Number(v) === 0 || (!allowNegative && Number(v) <= 0)) {
    return `Enter the ${label} in dollars, like 1850 or 533.33${allowNegative ? " (use a minus sign for a credit)" : ""}.`;
  }
  return "";
}

// Staff list of tenancies to match payments against. Current ones first, then past ones.
// rentOnly leaves out maintenance-only tenancies (the landlord collects their rent).
export async function loadTenancyOptions({ includePast = true, rentOnly = false } = {}) {
  let q = getBrowserClient().from("tenancies").select(RENT_TENANCY_SELECT);
  if (!includePast) q = q.in("status", CURRENT_STATUSES);
  if (rentOnly) q = q.eq("collects_rent", true);
  const { data, error } = await q;
  if (error) throw new Error("We couldn't load tenancies. Refresh the page to try again.");
  return (data || []).sort(
    (a, b) =>
      Number(b.status !== "ended") - Number(a.status !== "ended") || tenancyAddress(a).localeCompare(tenancyAddress(b))
  );
}

export async function countUnmatched() {
  const { count } = await getBrowserClient()
    .from("payments")
    .select("id", { count: "exact", head: true })
    .eq("status", "unmatched");
  return count || 0;
}

// RLS turns a blocked write into "0 rows", so ask for the rows back.
export async function savePayment(id, changes) {
  const { data, error } = await getBrowserClient().from("payments").update(changes).eq("id", id).select("id");
  if (error || !data?.length)
    throw new Error(/locked/i.test(error?.message || "") ? error.message : "That didn't save. Try again.");
  refreshStaffCounts();
}

// First and last at move-in: one payment received, saved as separate records so the first month's rent
// goes to that month and the last month's deposit (and any key deposit) is held, not counted as rent.
export async function recordFirstAndLast({ tenancyId, date, method, payer, receivedBy, notes, firstAmount, firstPeriod, lastAmount, keyAmount }) {
  const common = {
    tenancy_id: tenancyId,
    received_on: date,
    method,
    payer_name: String(payer || "").trim() || null,
    received_by: method === "cash" ? String(receivedBy || "").trim() || null : null,
    source: "manual",
  };
  const note = ["First and last at move-in", String(notes || "").trim()].filter(Boolean).join(". ");
  const rows = [];
  if (Number(firstAmount) > 0) rows.push({ ...common, amount: Math.round(Number(firstAmount) * 100) / 100, kind: "rent", period: periodOf(firstPeriod), notes: note });
  if (Number(lastAmount) > 0) rows.push({ ...common, amount: Math.round(Number(lastAmount) * 100) / 100, kind: "last_month_rent", period: null, notes: note });
  if (Number(keyAmount) > 0) rows.push({ ...common, amount: Math.round(Number(keyAmount) * 100) / 100, kind: "key_deposit", period: null, notes: note });
  if (!rows.length) throw new Error("Add the amounts received.");
  const { data, error } = await getBrowserClient().from("payments").insert(rows).select("id, amount, kind");
  if (error) throw new Error("Those payments didn't save. Try again.");
  return data || [];
}
