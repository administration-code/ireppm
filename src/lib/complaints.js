import { getBrowserClient } from "@/lib/supabase";
import { refreshStaffCounts } from "@/lib/admin-nav";
import { fillTemplate, mergeContext } from "@/lib/email-merge";

// Tenant Complaints (migration 0121). Staff only; landlords see a complaint only when staff tick
// "Share with landlord", and never who complained.

export const CATEGORIES = {
  noise: "Noise",
  harassment: "Harassment or threats",
  safety: "Safety",
  cleanliness: "Cleanliness",
  guests: "Guests",
  parking: "Parking",
  smoking: "Smoking",
  pets: "Pets",
  damage: "Damage",
  other: "Other",
};
// What the letter to the subject says the complaint is about (it never names who complained).
export const CONCERN = {
  noise: "noise",
  harassment: "behaviour toward other residents, including threatening or harassing behaviour",
  safety: "a safety issue",
  cleanliness: "cleanliness in shared or outside areas",
  guests: "guests",
  parking: "parking",
  smoking: "smoking",
  pets: "a pet",
  damage: "damage to the property",
  other: "an issue",
};
export const STATUSES = {
  open: "Open",
  in_progress: "In Progress",
  resolved: "Resolved",
  escalated: "Escalated to N5/LTB",
  closed_no_action: "Closed: No Action",
};
export const OPEN_STATUSES = ["open", "in_progress", "escalated"];
export const ASSIGNEES = { rosie: "Rosie", rishi: "Rishi", chuck: "Chuck" };
export const CHANNELS = { email: "Email", phone: "Phone", text: "Text", in_person: "In person", portal: "Portal" };
export const VIA = { tenant_portal: "Tenant portal", agent_portal: "Logged by Chuck" };
export const COMPLAINANT_KINDS = { tenant: "A tenant", neighbour: "A neighbour", landlord: "The landlord", other: "Someone else" };
export const SUBJECT_KINDS = { tenant: "Another tenant or unit", neighbour: "A neighbour", landlord: "The landlord", staff: "IRep staff", other: "Other" };
export const UPDATE_KINDS = { follow_up: "Follow-up", note: "Internal note", email: "Email", status: "Status" };

export const COMPLAINT_SELECT =
  "*, complainant:tenancies!complaints_complainant_tenancy_id_fkey(id, unit:units(id, label, property:properties(address)), tenancy_tenants(full_name, email, is_primary)), subject:tenancies!complaints_subject_tenancy_id_fkey(id, status, unit:units(id, label, property:properties(address)), tenancy_tenants(full_name, email, is_primary)), unit:units!complaints_unit_id_fkey(id, label, property:properties(id, address)), subject_unit:units!complaints_subject_unit_id_fkey(id, label, property:properties(id, address)), property:properties(id, address)";

const isWhole = (label) => !label || /^whole/i.test(label);
export const unitText = (u) => (u ? [u.property?.address, isWhole(u.label) ? "" : u.label].filter(Boolean).join(", ") : "");
const tenantNames = (t) =>
  (t?.tenancy_tenants || [])
    .slice()
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
    .map((p) => p.full_name)
    .filter(Boolean)
    .join(" & ");

export function whoComplained(c) {
  if (c.complainant_name) return c.complainant_name;
  if (c.complainant) return tenantNames(c.complainant) || "A tenant";
  return COMPLAINANT_KINDS[c.complainant_kind] || "Someone";
}
export function whereText(c) {
  return unitText(c.unit) || c.property?.address || "";
}
export function aboutText(c) {
  const kind = c.subject_kind;
  if (kind === "tenant") {
    const place = unitText(c.subject_unit) || unitText(c.subject?.unit);
    const names = c.subject_name || tenantNames(c.subject);
    return [names, place].filter(Boolean).join(", ") || "Another tenant";
  }
  return [SUBJECT_KINDS[kind] || "Other", c.subject_name].filter(Boolean).join(": ");
}
export const when = (iso) =>
  iso
    ? new Date(iso).toLocaleString("en-CA", { timeZone: "America/Toronto", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
export const dayText = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "");

// Toronto wall time <-> ISO for a datetime-local input.
export function toLocalInput(iso) {
  const d = iso ? new Date(iso) : new Date();
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d)
    .reduce((a, x) => ({ ...a, [x.type]: x.value }), {});
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function fromLocalInput(value) {
  if (!value) return new Date().toISOString();
  // Try both Toronto offsets and keep the one that reads back as the same wall time.
  for (const off of ["-05:00", "-04:00"]) {
    const iso = new Date(`${value}:00${off}`).toISOString();
    if (toLocalInput(iso) === value) return iso;
  }
  return new Date(`${value}:00-05:00`).toISOString();
}

// Repeat: the same unit is the subject of 2+ complaints in 90 days.
export const REPEAT_DAYS = 90;
export function repeatUnits(list, now = Date.now()) {
  const since = now - REPEAT_DAYS * 86400000;
  const n = new Map();
  for (const c of list || []) {
    if (!c.subject_unit_id || Date.parse(c.received_at) < since) continue;
    n.set(c.subject_unit_id, (n.get(c.subject_unit_id) || 0) + 1);
  }
  return new Map([...n].filter(([, v]) => v >= 2));
}
// Loads the subject-unit counts needed for repeat flags (last 90 days, all complaints).
export async function loadRepeatUnits() {
  const since = new Date(Date.now() - REPEAT_DAYS * 86400000).toISOString();
  const { data } = await getBrowserClient().from("complaints").select("id, subject_unit_id, received_at").gte("received_at", since).not("subject_unit_id", "is", null);
  return repeatUnits(data || []);
}

export async function staffName() {
  const { data } = await getBrowserClient().auth.getSession();
  const email = String(data?.session?.user?.email || "").toLowerCase();
  if (email.includes("rishi")) return "Rishi";
  if (email.includes("chuck")) return "Chuck";
  return "Rosie";
}

export async function addUpdate(complaintId, { kind = "follow_up", body, by_name, happened_on }) {
  const row = { complaint_id: complaintId, kind, body: String(body || "").trim(), by_name: by_name || (await staffName()) };
  if (happened_on) row.happened_on = happened_on;
  if (!row.body) return "Write what was done.";
  const { error } = await getBrowserClient().from("complaint_updates").insert(row);
  return error ? error.message : null;
}

export async function saveComplaint(id, changes) {
  const { data, error } = await getBrowserClient().from("complaints").update(changes).eq("id", id).select("id");
  refreshStaffCounts();
  if (error) return error.message;
  if (!data?.length) return "That didn't save. Try again.";
  return null;
}

// ---- Files ----
export const COMPLAINT_BUCKET = "complaint-files";
const MAX = 25 * 1024 * 1024;
export async function uploadComplaintFiles(complaint, files) {
  const sb = getBrowserClient();
  const added = [];
  for (const file of files || []) {
    if (file.size > MAX) return { error: `${file.name} is over 25 MB.` };
    const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-100) || "file";
    const path = `${complaint.id}/${Date.now()}-${safe}`;
    const up = await sb.storage.from(COMPLAINT_BUCKET).upload(path, file, { contentType: file.type || undefined, upsert: false });
    if (up.error) return { error: `${file.name} didn't upload: ${up.error.message}` };
    added.push({ bucket: COMPLAINT_BUCKET, path, name: file.name, type: file.type || "", size: file.size });
  }
  const attachments = [...(complaint.attachments || []), ...added];
  const { error } = await sb.from("complaints").update({ attachments }).eq("id", complaint.id);
  if (error) {
    await sb.storage.from(COMPLAINT_BUCKET).remove(added.map((a) => a.path));
    return { error: `The files didn't save: ${error.message}` };
  }
  return { attachments };
}
export async function removeComplaintFile(complaint, path) {
  const sb = getBrowserClient();
  const attachments = (complaint.attachments || []).filter((a) => a.path !== path);
  const { error } = await sb.from("complaints").update({ attachments }).eq("id", complaint.id);
  if (error) return { error: error.message };
  // Files linked from an email stay where they are; only our own uploads are deleted.
  const own = (complaint.attachments || []).find((a) => a.path === path && a.bucket === COMPLAINT_BUCKET);
  if (own) await sb.storage.from(COMPLAINT_BUCKET).remove([path]);
  return { attachments };
}
export async function openComplaintFile(a) {
  const win = window.open("", "_blank");
  const { data, error } = await getBrowserClient().storage.from(a.bucket || COMPLAINT_BUCKET).createSignedUrl(a.path, 60);
  if (error || !data?.signedUrl) {
    if (win) win.close();
    return "We couldn't open that file.";
  }
  if (win) win.location.href = data.signedUrl;
  else window.location.href = data.signedUrl;
  return null;
}

// ---- Emails (drafts only; staff review and click Send) ----
// kind "ack": to the person who complained. kind "subject": to the tenancy it's about, never naming who complained.
export async function draftComplaintEmail(c, kind) {
  const sb = getBrowserClient();
  const key = kind === "ack" ? "complaint_ack" : "complaint_subject";
  const { data: tpl } = await sb.from("email_templates").select("key, subject, body").eq("key", key).maybeSingle();
  if (!tpl) return { error: "The complaint email templates aren't there yet. Run migration 0121." };
  const tenancyId = kind === "ack" ? c.complainant_tenancy_id : c.subject_tenancy_id;
  let values = {};
  let to = [];
  let ids = { tenancy_id: null, owner_id: null, property_id: c.property_id || null };
  if (tenancyId) ({ values, to, ids } = await mergeContext({ tenancyId }));
  else {
    const m = await mergeContext({});
    values = m.values;
  }
  if (kind === "ack" && !tenancyId) {
    const first = String(c.complainant_name || "").trim().split(/\s+/)[0];
    values.first_names = first || "there";
    values.first_name = values.first_names;
    to = c.complainant_email ? [c.complainant_email] : [];
  }
  values.received_date = new Date(c.received_at).toLocaleDateString("en-CA", { timeZone: "America/Toronto", month: "long", day: "numeric", year: "numeric" });
  values.category = (CATEGORIES[c.category] || "").toLowerCase();
  values.concern = CONCERN[c.category] || "an issue";
  if (!values.address) values.address = c.subject_unit?.property?.address || c.property?.address || c.unit?.property?.address || "";
  const row = {
    template_key: tpl.key,
    to_emails: to,
    subject: fillTemplate(tpl.subject, values),
    body: fillTemplate(tpl.body, values),
    tenancy_id: ids.tenancy_id || null,
    owner_id: null,
    property_id: ids.property_id || c.property_id || null,
    complaint_id: c.id,
  };
  let { data, error } = await sb.from("email_drafts").insert(row).select("id").single();
  if (error && /complaint_id/.test(error.message || "")) {
    delete row.complaint_id;
    ({ data, error } = await sb.from("email_drafts").insert(row).select("id").single());
  }
  if (error) return { error: error.message };
  refreshStaffCounts();
  return { id: data.id };
}

// Short text of the email body for the description (drops quoted replies).
export function emailText(e) {
  const body = String(e?.body || e?.snippet || "");
  const cut = body.search(/\n\s*On .{5,120} wrote:|\n-{2,}\s*Original Message|\n>/);
  return (cut > 0 ? body.slice(0, cut) : body).replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

// Phone notification and email to Chuck about a complaint assigned to him (migration 0123).
export async function notifyChuck(id) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/admin/complaints/notify", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: JSON.stringify({ id }),
  }).catch(() => null);
  const json = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok) return { error: json.error || "Chuck couldn't be notified. Try Notify Chuck again." };
  const how = [json.push ? "a phone notification" : "", json.email ? "an email" : ""].filter(Boolean);
  return { message: how.length ? `Chuck was sent ${how.join(" and ")}.` : "Chuck couldn't be reached (no phone notifications or email set up)." };
}
