import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { renderEmail, renderText } from "@/lib/staff-alerts";
import { DEFAULT_DELIVERER } from "@/lib/lease-defaults";
import { SITE } from "@/lib/site";
import { chuckPartnerId, pushTo } from "@/lib/push";
import { PORTAL_CATEGORIES } from "@/lib/complaint-intake";

// Complaints assigned to Chuck (migration 0123). He sees only what he needs to handle it: where,
// who's involved (names and units), the category, what happened and the follow-ups. Never internal
// notes, the complainant's email or phone, emails, or complaints not assigned to him.

const FROM = "IRep Property Management <alerts@ireppm.ca>";
export const OPEN = ["open", "in_progress", "escalated"];
const helperUnit = (label) => /^whole/i.test(label || "") || /^Other \(/.test(label || "");
const unitPlace = (u) => (u ? [u.property?.address, helperUnit(u.label) ? "" : u.label].filter(Boolean).join(", ") : "");
const names = (t) =>
  (t?.tenancy_tenants || [])
    .slice()
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
    .map((p) => p.full_name)
    .filter(Boolean)
    .join(" & ");

const SELECT =
  "id, received_at, category, severity, status, assignee, complainant_kind, complainant_name, subject_kind, subject_name, description, attachments, chuck_notified_at, property:properties(address), unit:units!complaints_unit_id_fkey(label, property:properties(address)), subject_unit:units!complaints_subject_unit_id_fkey(label, property:properties(address)), complainant:tenancies!complaints_complainant_tenancy_id_fkey(tenancy_tenants(full_name, is_primary)), subject:tenancies!complaints_subject_tenancy_id_fkey(tenancy_tenants(full_name, is_primary))";
const ABOUT = { neighbour: "A neighbour", landlord: "The landlord", staff: "IRep staff", other: "Someone else" };

// The view of one complaint Chuck gets.
export function chuckView(c, updates = []) {
  const fromUnit = c.unit && !helperUnit(c.unit.label) ? c.unit.label : "";
  const from = [c.complainant_name || names(c.complainant) || (c.complainant_kind === "tenant" ? "A tenant" : "Someone"), fromUnit ? `(${fromUnit})` : ""].filter(Boolean).join(" ");
  const about =
    c.subject_kind === "tenant"
      ? [c.subject_name || names(c.subject) || "A tenant", c.subject_unit && !helperUnit(c.subject_unit.label) ? `(${c.subject_unit.label})` : ""].filter(Boolean).join(" ")
      : [ABOUT[c.subject_kind] || "Someone", c.subject_name].filter(Boolean).join(": ");
  return {
    id: c.id,
    received_at: c.received_at,
    category: c.category,
    urgent: c.severity === "urgent",
    status: c.status,
    where: unitPlace(c.unit) || c.property?.address || unitPlace(c.subject_unit) || "",
    from,
    about,
    description: c.description || "",
    updates: updates.filter((u) => u.kind === "follow_up").map((u) => ({ on: u.happened_on, by: u.by_name || "", text: u.body })),
  };
}

export async function loadForChuck(sb, id) {
  const { data: c } = await sb.from("complaints").select(SELECT).eq("id", id).maybeSingle();
  return c || null;
}

export async function assignedToChuck(sb) {
  const { data } = await sb.from("complaints").select(SELECT).eq("assignee", "chuck").in("status", OPEN).order("received_at", { ascending: false }).limit(50);
  const list = data || [];
  if (!list.length) return [];
  const { data: ups } = await sb
    .from("complaint_updates")
    .select("complaint_id, happened_on, by_name, kind, body, created_at")
    .in("complaint_id", list.map((c) => c.id))
    .eq("kind", "follow_up")
    .order("happened_on")
    .order("created_at");
  return list.map((c) => chuckView(c, (ups || []).filter((u) => u.complaint_id === c.id)));
}

// Phone notification and email to Chuck about a complaint assigned to him. Records when.
export async function notifyChuck(sb, id) {
  const c = await loadForChuck(sb, id);
  if (!c) return { error: "Complaint not found." };
  if (c.assignee !== "chuck") return { error: "This complaint isn't assigned to Chuck." };
  if (!OPEN.includes(c.status)) return { error: "This complaint is closed." };
  const v = chuckView(c);
  const cat = PORTAL_CATEGORIES[v.category] || v.category;
  const title = `${v.urgent ? "URGENT complaint" : "Complaint"} for you: ${v.where}`;
  const result = { push: 0, email: false };
  const partnerId = await chuckPartnerId(sb);
  if (partnerId) {
    const r = await pushTo(sb, { partnerId }, { title, body: `${cat}. About ${v.about}. Open it to see what happened and add what you did.`, url: "/agent/complaint", urgent: v.urgent, tag: `complaint-${c.id}` });
    result.push = r.sent || 0;
  }
  if (mailConfigured() && DEFAULT_DELIVERER.email) {
    const rows = [
      ["Where", v.where || "—"],
      ["Category", `${cat}${v.urgent ? " (urgent)" : ""}`],
      ["Who complained", v.from],
      ["About", v.about],
      ["Received", new Date(v.received_at).toLocaleString("en-CA", { timeZone: "America/Toronto", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })],
    ];
    const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const link = { href: "https://ireppm.ca/agent/complaint", label: "Open it in the Agent Portal" };
    const note = "Please don't tell the tenant it's about who made the complaint. When you've spoken to them, add what you did in the Agent Portal.";
    const { error } = await mailer().emails.send({
      from: FROM,
      to: [DEFAULT_DELIVERER.email],
      replyTo: SITE.email,
      subject: title,
      html: renderEmail({
        heading: v.urgent ? "Urgent Complaint Assigned to You" : "Complaint Assigned to You",
        intro: "Hi Chuck, the office has assigned you this complaint.",
        rows,
        link,
        extraHtml: `<p style="margin:16px 0 0;font-size:14px;line-height:1.5;white-space:pre-wrap;">${esc(v.description.slice(0, 1500))}</p><p style="margin:12px 0 0;font-size:14px;"><b>${esc(note)}</b></p>`,
      }),
      text: renderText({ heading: "Complaint Assigned to You", rows, link, extra: `${v.description.slice(0, 1500)}\n\n${note}` }),
    });
    if (error) console.error("[complaint-chuck] email failed:", error.message || error.name);
    result.email = !error;
  }
  await sb.from("complaints").update({ chuck_notified_at: new Date().toISOString() }).eq("id", c.id);
  return result;
}

// Tells staff Chuck added a follow-up.
export async function followUpAlert(id, where, text) {
  const to = (process.env.STAFF_ALERT_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!mailConfigured() || !to.length) return;
  const link = `https://ireppm.ca/admin/complaints/${id}`;
  const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  try {
    await mailer().emails.send({
      from: FROM,
      to,
      subject: `Chuck's follow-up on a complaint: ${where || "a property"}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#161616"><p style="margin:0 0 10px;white-space:pre-wrap">${esc(text)}</p><p style="margin:16px 0 0"><a href="${link}" style="color:#B41710">Open the complaint</a></p></div>`,
      text: `${text}\n\n${link}`,
    });
  } catch (err) {
    console.error("[complaint-chuck] staff alert failed:", err?.message || err);
  }
}
