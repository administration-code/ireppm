import { getBrowserClient } from "@/lib/supabase";
import { fillTemplate, mergeContext } from "@/lib/email-merge";
import { money } from "@/lib/format";
import { refreshStaffCounts } from "@/lib/admin-nav";

// Emails a tenancy their share of a utility bill (template "utility_share", editable in Email → Templates;
// a built-in version is used before migration 0127). Sent from administration@ through the usual send route,
// so it's logged on the tenancy's timeline. Returns null, or an error message.
const FALLBACK = {
  subject: "Your share of the {{bill}}: {{amount}}, due {{due_date}}",
  body:
    "Hi {{first_names}},\n\nYour share of the {{bill}} for {{address}}{{unit_suffix}} is {{amount}}, due {{due_date}}.\n\n" +
    "Please send it by e-Transfer to {{payment_email}} with \"Utilities\" in the message. It's kept separate from your rent.\n\n" +
    "If you have any questions, just reply to this email.\n\nThank you,\nIRep Property Management",
};
const longDay = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : "");

export async function emailUtilityShare({ tenancyId, chargeId, bill, amount, dueOn }) {
  const sb = getBrowserClient();
  const { data: tpl } = await sb.from("email_templates").select("key, subject, body").eq("key", "utility_share").maybeSingle();
  const { values, to, ids } = await mergeContext({ tenancyId });
  if (!to.length) return "No email on file for this tenancy.";
  Object.assign(values, { bill: bill || "utility bill", amount: money(amount), due_date: dueOn ? longDay(dueOn) : "as soon as you can" });
  const { data: draft, error } = await sb
    .from("email_drafts")
    .insert({
      template_key: tpl?.key || null,
      to_emails: to,
      subject: fillTemplate((tpl || FALLBACK).subject, values),
      body: fillTemplate((tpl || FALLBACK).body, values),
      tenancy_id: ids.tenancy_id,
      property_id: ids.property_id,
    })
    .select("id")
    .single();
  if (error) return error.message;
  const { data: s } = await sb.auth.getSession();
  const res = await fetch(`/api/emails/${draft.id}/send`, { method: "POST", headers: { Authorization: `Bearer ${s?.session?.access_token || ""}` } }).catch(() => null);
  refreshStaffCounts();
  if (!res?.ok) return ((await res?.json().catch(() => ({}))) || {}).error || "The email didn't send. It's saved as a draft in Email → Drafts.";
  if (chargeId) await sb.from("rent_charges").update({ notified_at: new Date().toISOString() }).eq("id", chargeId).then(() => null, () => null);
  return null;
}

// "ENWIN utility bill (Oct 22–Nov 3), 3 of 5 shares" → "ENWIN utility bill (Oct 22–Nov 3)".
export const billName = (description) => String(description || "").split(/,\s*\d+\s+of\s+\d+/i)[0].replace(/\.\s*Due.*$/i, "").trim() || "utility bill";
