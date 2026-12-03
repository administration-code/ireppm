"use client";

import { getBrowserClient } from "@/lib/supabase";

// Rent paid outside PayProp (e-Transfer, cash, direct deposit) by tenants on managed properties: PayProp still
// shows it owing until a credit note is issued there. Grouped by tenancy and rent month (same month rule
// as the Rent page: the later of the payment's period and the month it arrived).
export const OUTSIDE = ["etransfer", "cash", "direct_deposit"];
const monthOf = (p) => {
  const got = String(p.received_on || "").slice(0, 7);
  const per = String(p.period || "").slice(0, 7);
  return per && per > got ? per : got;
};

export async function loadCredits(fromMonth) {
  const sb = getBrowserClient();
  const { data, error } = await sb
    .from("payments")
    .select("id, tenancy_id, amount, method, received_on, period, payprop_credit, payprop_credit_at, payprop_credit_note")
    .eq("status", "matched")
    .eq("kind", "rent")
    .in("method", OUTSIDE)
    .gte("received_on", `${fromMonth}-01`);
  if (error) return { off: true, groups: new Map() };
  // Every rent-collecting tenancy on a managed (not leasing-only) property: almost all are in PayProp,
  // and "Not needed" covers the few that aren't.
  const ids = [...new Set((data || []).map((p) => p.tenancy_id))];
  const { data: ten } = ids.length
    ? await sb.from("tenancies").select("id, collects_rent, unit:units(management_type, property:properties(management_package))").in("id", ids)
    : { data: [] };
  const onPP = new Set(
    (ten || [])
      .filter((t) => t.collects_rent !== false && t.unit?.management_type !== "leasing_only" && t.unit?.property?.management_package !== "leasing_only")
      .map((t) => t.id)
  );
  const groups = new Map(); // "tenancyId|YYYY-MM" → { tenancy_id, month, payments, done, todo }
  for (const p of data || []) {
    if (!onPP.has(p.tenancy_id)) continue;
    const key = `${p.tenancy_id}|${monthOf(p)}`;
    if (!groups.has(key)) groups.set(key, { tenancy_id: p.tenancy_id, month: monthOf(p), payments: [] });
    groups.get(key).payments.push(p);
  }
  for (const g of groups.values()) {
    g.todo = g.payments.filter((p) => !p.payprop_credit);
    g.amount = g.payments.reduce((n, p) => n + Number(p.amount || 0), 0);
    const last = g.payments.filter((p) => p.payprop_credit_at).map((p) => p.payprop_credit_at).sort().pop();
    g.doneAt = last || null;
    g.notNeeded = !g.todo.length && g.payments.every((p) => p.payprop_credit === "not_needed");
  }
  return { off: false, groups };
}

// Mark every payment in a group (value: "done" | "not_needed" | null to undo).
export async function markCredit(group, value, note) {
  const ids = (value ? group.todo : group.payments).map((p) => p.id);
  if (!ids.length) return { ok: true };
  const { error } = await getBrowserClient()
    .from("payments")
    .update(value ? { payprop_credit: value, payprop_credit_at: new Date().toISOString(), payprop_credit_note: note || null } : { payprop_credit: null, payprop_credit_at: null, payprop_credit_note: null })
    .in("id", ids);
  return error ? { error: "That didn't save. Try again." } : { ok: true };
}
