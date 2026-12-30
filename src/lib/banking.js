import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { escapeHtml } from "@/lib/staff-alerts";
import { SITE } from "@/lib/site";
import { pushConfigured } from "@/lib/push";
import { SENSITIVE_BUCKET, staffName } from "@/lib/sensitive";

// Banking details through the portals (0137): a landlord's void cheque / direct deposit form for payouts
// ("payout", on the owner) and a tenant's PayProp PAD form ("pad", on the tenancy).
//
// Rules: the file lives in the private applicant-docs bucket; staff open it only through a one-minute link
// that's logged. It's never emailed or attached to anything, and no account or transit numbers are kept as
// data. Every receipt: an email to administration@ (no file, no numbers), a push to staff phones, a line on
// the owner's or tenancy's Communications, a Today item until staff tap "Set up in PayProp" / "PAD set up",
// and a confirmation to the landlord or tenant.

export const BANKING_TYPES = /^(image\/(jpeg|png|webp|heic)|application\/pdf)$/;
export const BANKING_MAX_BYTES = 10 * 1024 * 1024;
const ADMIN = `${SITE.url}/admin`;
const STAFF_FROM = `IRep Portal <alerts@ireppm.ca>`;
const CLIENT_FROM = `IRep Property Management <${SITE.email}>`;
const UUID = /^[0-9a-f-]{36}$/i;

export const folderFor = (kind, id) => (kind === "payout" ? `sensitive/owner-${id}/banking/` : `sensitive/tenancy-${id}/pad/`);

const torontoTime = (iso) =>
  new Date(iso || Date.now()).toLocaleString("en-CA", { timeZone: "America/Toronto", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

// A signed upload link for the portal's file picker. The path has no names or numbers in it.
export async function prepareUpload(sb, { kind, partyId, fileName, type, size }) {
  if (!BANKING_TYPES.test(String(type || ""))) return { error: "Use a PDF or a photo (JPG, PNG, HEIC or WEBP)." };
  if (!(Number(size) > 0 && Number(size) <= BANKING_MAX_BYTES)) return { error: "Files can be up to 10 MB." };
  const ext = String(fileName || "").split(".").pop().toLowerCase().replace(/[^a-z]/g, "").slice(0, 5) || "bin";
  const path = `${folderFor(kind, partyId)}${crypto.randomUUID()}.${ext}`;
  const { data, error } = await sb.storage.from(SENSITIVE_BUCKET).createSignedUploadUrl(path);
  if (error || !data?.signedUrl) return { error: "Couldn't prepare the upload. Try again." };
  return { upload_url: data.signedUrl, token: data.token, path };
}

// Who and where, for the emails and the Today list.
export async function ownerSummary(sb, ownerId) {
  const { data: o } = await sb.from("owners").select("id, name, email, properties(address, archived)").eq("id", ownerId).maybeSingle();
  if (!o) return null;
  const addresses = (o.properties || []).filter((p) => !p.archived).map((p) => p.address);
  return { id: o.id, name: o.name, email: o.email, addresses, where: addresses.join("; ") || "no active property" };
}

export async function tenancySummary(sb, tenancyId) {
  const { data: t } = await sb
    .from("tenancies")
    .select("id, unit_id, status, rent, rent_due_day, pad_status, unit:units(label, property_id, property:properties(id, address, city, postal_code, is_practice)), tenancy_tenants(id, full_name, email, profile_id, is_primary)")
    .eq("id", tenancyId)
    .maybeSingle();
  if (!t) return null;
  const p = t.unit?.property;
  return {
    ...t,
    propertyId: p?.id || null,
    where: [p?.address, t.unit?.label].filter(Boolean).join(", "),
    city: p?.city || "Windsor",
    postal: p?.postal_code || "",
    practice: Boolean(p?.is_practice),
  };
}

// Staff phones: every push subscription that belongs to a staff or admin account.
async function pushStaff(sb, message) {
  if (!pushConfigured()) return 0;
  try {
    const { data: staff } = await sb.from("profiles").select("id").in("role", ["staff", "admin"]);
    const ids = (staff || []).map((s) => s.id);
    if (!ids.length) return 0;
    const { pushTo } = await import("@/lib/push");
    let n = 0;
    for (const id of ids) n += (await pushTo(sb, { userId: id }, message)).sent || 0;
    return n;
  } catch {
    return 0;
  }
}

function staffEmailHtml(lines, link) {
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#161616">
${lines.map((l) => `<p style="margin:0 0 10px">${escapeHtml(l)}</p>`).join("")}
<p style="margin:16px 0 0"><a href="${link}" style="color:#B41710">Open the staff page</a> (the file is there, on a secure link)</p>
<p style="margin:16px 0 0;color:#5e5852;font-size:13px">The file isn't attached and no banking numbers are in this email, on purpose.</p></div>`;
}

async function logComms(sb, row) {
  const base = {
    message_id: `portal-banking-${row.ref}`,
    direction: "in",
    from_name: row.fromName || null,
    from_email: row.fromEmail || SITE.email,
    to_emails: [SITE.email],
    subject: "Banking details received via portal",
    snippet: row.text.slice(0, 1500),
    body: row.text.slice(0, 8000),
    received_at: new Date().toISOString(),
    status: "handled",
    via_portal: true,
    party_kind: row.partyKind,
    party_name: row.fromName || null,
    owner_id: row.ownerId || null,
    tenancy_id: row.tenancyId || null,
    unit_id: row.unitId || null,
    property_id: row.propertyId || null,
    category: row.partyKind === "owner" ? "landlord" : "rent",
    label_source: "rule",
  };
  const { error } = await sb.from("inbound_emails").insert(base);
  if (error) console.error("[banking] communications log failed:", error.message);
}

async function sendClient(to, name, subject, lines, allowTest) {
  if (!mailConfigured() || !to) return false;
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const body = [`Hi ${first},`, ...lines, `IRep Property Management\n${SITE.email} | ${SITE.phone}`];
  const { error } = await mailer().emails.send({
    from: CLIENT_FROM,
    to: [to],
    replyTo: SITE.email,
    subject,
    html: `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#161616;max-width:600px">${body
      .map((p) => `<p style="margin:0 0 12px;white-space:pre-line">${escapeHtml(p)}</p>`)
      .join("")}</div>`,
    text: body.join("\n\n"),
    allowTest,
  });
  return !error;
}

// Record a file that came in, then tell everyone who needs to know.
//   kind "payout": { ownerId }   kind "pad": { tenancyId, tenancyTenantId? }
export async function recordBanking(sb, { kind, ownerId = null, tenancyId = null, source = "portal", path, fileName, type, size, signatureRequestId = null, user = null, senderName = null, senderEmail = null }) {
  const partyId = kind === "payout" ? ownerId : tenancyId;
  if (!UUID.test(String(partyId || ""))) return { error: "Missing who this is for." };
  if (path && !String(path).startsWith(folderFor(kind, partyId))) return { error: "Bad path." };

  const row = {
    kind,
    owner_id: kind === "payout" ? ownerId : null,
    tenancy_id: kind === "pad" ? tenancyId : null,
    source,
    file_path: path || null,
    file_name: kind === "payout" ? "Payout banking details" : "PAD agreement",
    mime_type: type || "application/pdf",
    size_bytes: Number(size) || null,
    signature_request_id: signatureRequestId,
    submitted_by: user?.id || null,
    submitted_by_name: senderName || null,
  };
  const { data: saved, error } = await sb.from("banking_documents").insert(row).select("id, submitted_at").single();
  if (error) return { error: /banking_documents/.test(error.message || "") ? "Banking uploads aren't set up yet (migration 0137)." : "That didn't save. Try again." };

  const when = torontoTime(saved.submitted_at);
  if (kind === "payout") {
    const o = await ownerSummary(sb, ownerId);
    const who = senderName || o?.name || "A landlord";
    const link = `${ADMIN}/owners/${ownerId}#banking`;
    const lines = [
      `${who} uploaded payout banking details (a void cheque or direct deposit form) through the owner portal.`,
      `Landlord: ${o?.name || "—"}`,
      `Properties: ${o?.where || "—"}`,
      `Received: ${when}`,
      "Next: set up their payouts in PayProp, then tap Set up in PayProp on their page (or on Today).",
    ];
    const subject = `Banking details received: ${o?.name || who}, ${o?.addresses?.join("; ") || "no active property"}`.slice(0, 200);
    await sendStaff(subject, lines, link);
    await pushStaff(sb, { title: "Banking details received", body: `${o?.name || who}: set up payouts in PayProp`, url: `/admin/owners/${ownerId}#banking`, tag: `bank-${saved.id}` });
    await logComms(sb, { ref: saved.id, partyKind: "owner", ownerId, fromName: who, fromEmail: senderEmail || o?.email, text: `Banking details received via portal (${when}). Payout banking details uploaded by ${who}. The file is on the landlord's page (Payout Banking Details).` });
    const confirmTo = senderEmail || o?.email;
    await sendClient(confirmTo, o?.name || who, "We've received your banking details", [
      "We've received your banking details and will confirm once payouts are set up.",
      "For your security, the file is kept on a private, staff-only part of our portal. Please don't email banking details to us.",
    ]);
  } else {
    const t = await tenancySummary(sb, tenancyId);
    const who = senderName || (t?.tenancy_tenants || []).find((x) => x.is_primary)?.full_name || t?.tenancy_tenants?.[0]?.full_name || "A tenant";
    const link = `${ADMIN}/units/${t?.unit_id}#pad`;
    const lines = [
      `${who} ${source === "docusign" ? "signed the PayProp PAD agreement in DocuSign" : "uploaded a PAD form"} through the tenant portal.`,
      `Tenancy: ${t?.where || "—"}`,
      `Received: ${when}`,
      "Next: set up the pre-authorized debit in PayProp, then tap PAD Set Up on the unit page (or on Today).",
    ];
    await sb.from("tenancies").update({ pad_status: "submitted" }).eq("id", tenancyId).neq("pad_status", "active");
    await sb.from("tenancies").update({ pad_status: "submitted" }).eq("id", tenancyId).is("pad_status", null);
    await sendStaff(`PAD form received: ${who}, ${t?.where || "unknown unit"}`.slice(0, 200), lines, link);
    await pushStaff(sb, { title: "PAD form received", body: `${who}, ${t?.where || ""}: set up PAD in PayProp`, url: `/admin/units/${t?.unit_id}#pad`, tag: `pad-${saved.id}` });
    await logComms(sb, {
      ref: saved.id,
      partyKind: "tenant",
      tenancyId,
      unitId: t?.unit_id,
      propertyId: t?.propertyId,
      fromName: who,
      fromEmail: senderEmail,
      text: `Banking details received via portal (${when}). PAD agreement from ${who}. The file is on the unit page (Pre-Authorized Debit).`,
    });
    await sendClient(senderEmail, who, "We've received your PAD form", [
      "We've received your banking details and will confirm once PAD is set up.",
      "Your rent will then come out of your account automatically on the day it's due. Until we confirm, keep paying the way you do now.",
      "For your security, the form is kept on a private, staff-only part of our portal. Please don't email banking details to us.",
    ], t?.practice);
  }
  return { ok: true, id: saved.id };
}

async function sendStaff(subject, lines, link) {
  if (!mailConfigured()) return false;
  try {
    const { error } = await mailer().emails.send({
      from: STAFF_FROM,
      to: [SITE.email],
      subject,
      html: staffEmailHtml(lines, link),
      text: `${lines.join("\n\n")}\n\nOpen the staff page (the file is there, on a secure link): ${link}\n\nThe file isn't attached and no banking numbers are in this email, on purpose.`,
    });
    return !error;
  } catch (err) {
    console.error("[banking] staff email failed:", err?.message || err);
    return false;
  }
}

// Staff: "Set up in PayProp" / "PAD set up". Clears the Today item and tells the landlord or tenant.
export async function markSetUp(sb, staff, id) {
  const { data: d } = await sb.from("banking_documents").select("*").eq("id", id).maybeSingle();
  if (!d) return { error: "Not found." };
  const name = await staffName(sb, staff.id);
  const now = new Date().toISOString();
  await sb.from("banking_documents").update({ set_up_at: now, set_up_by: staff.id, set_up_by_name: name }).eq(d.kind === "payout" ? "owner_id" : "tenancy_id", d.owner_id || d.tenancy_id).is("set_up_at", null);
  if (d.kind === "payout") {
    await sb.from("owners").update({ payouts_set_up_at: now, payouts_set_up_by_name: name }).eq("id", d.owner_id);
    const o = await ownerSummary(sb, d.owner_id);
    await sendClient(o?.email, o?.name, "Your payouts are set up", [
      "Your payouts are now set up through PayProp, using the banking details you uploaded. Your monthly statements will show each payout.",
    ]);
  } else {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
    await sb.from("tenancies").update({ pad_status: "active", pad_active_since: today, pad_set_up_by_name: name }).eq("id", d.tenancy_id);
    const t = await tenancySummary(sb, d.tenancy_id);
    const person = (t?.tenancy_tenants || []).find((x) => x.profile_id && x.profile_id === d.submitted_by) || (t?.tenancy_tenants || []).find((x) => x.is_primary);
    await sendClient(person?.email, person?.full_name, "Your pre-authorized debit is set up", [
      `Pre-authorized debit (PAD) is now set up through PayProp for ${t?.where || "your home"}. Your rent will come out of your account automatically on the day it's due, starting with the date on your PAD form.`,
      "Please stop any other rent payments you've set up, so you don't pay twice. If anything changes with your bank account, let us know through your portal.",
    ], t?.practice);
  }
  return { ok: true };
}

// Staff: mark a tenancy as on PAD without a form in the portal (e.g. set up in PayProp before the portal).
export async function markTenancyPad(sb, staff, tenancyId, on) {
  const name = await staffName(sb, staff.id);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const { error } = await sb
    .from("tenancies")
    .update(on ? { pad_status: "active", pad_active_since: today, pad_set_up_by_name: name } : { pad_status: null, pad_active_since: null, pad_set_up_by_name: null })
    .eq("id", tenancyId);
  if (error) return { error: /pad_status/.test(error.message || "") ? "Run migration 0137 first." : error.message };
  if (on) await sb.from("banking_documents").update({ set_up_at: new Date().toISOString(), set_up_by: staff.id, set_up_by_name: name }).eq("tenancy_id", tenancyId).is("set_up_at", null);
  return { ok: true };
}

// Staff: delete the file once set up (the record of when it came in and who set it up stays).
export async function deleteBankingFile(sb, id) {
  const { data: d } = await sb.from("banking_documents").select("id, file_path").eq("id", id).maybeSingle();
  if (!d) return { error: "Not found." };
  if (d.file_path) {
    const { error } = await sb.storage.from(SENSITIVE_BUCKET).remove([d.file_path]);
    if (error) return { error: "The file couldn't be deleted. Try again." };
  }
  await sb.from("banking_documents").update({ file_path: null, file_deleted_at: new Date().toISOString() }).eq("id", id);
  await sb.from("document_deletions").insert({ files_deleted: d.file_path ? 1 : 0, reason: "Banking details file deleted by staff after setup" });
  return { ok: true };
}

// Staff: a one-minute link to the file, logged.
export async function bankingViewLink(sb, staff, id, request) {
  const { data: d } = await sb.from("banking_documents").select("*").eq("id", id).maybeSingle();
  if (!d?.file_path) return { error: "That file is no longer available." };
  const { data } = await sb.storage.from(SENSITIVE_BUCKET).createSignedUrl(d.file_path, 60);
  if (!data?.signedUrl) return { error: "That file is no longer available." };
  const row = {
    tenancy_id: d.tenancy_id,
    owner_id: d.owner_id,
    banking_document_id: d.id,
    doc_type: d.kind === "payout" ? "payout_banking" : "pad",
    viewer_id: staff.id,
    viewer_role: "staff",
    viewer_name: await staffName(sb, staff.id),
    ip: (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null,
    user_agent: (request.headers.get("user-agent") || "").slice(0, 300) || null,
  };
  const { error } = await sb.from("sensitive_doc_views").insert(row);
  if (error) console.error("[banking] view log failed:", error.message);
  return { url: data.signedUrl };
}

// Staff: the files and views for one owner or tenancy.
export async function bankingFor(sb, { ownerId, tenancyId }) {
  const col = ownerId ? "owner_id" : "tenancy_id";
  const id = ownerId || tenancyId;
  const [docs, views, party] = await Promise.all([
    sb.from("banking_documents").select("id, kind, source, file_name, file_path, submitted_by_name, submitted_at, set_up_at, set_up_by_name, file_deleted_at, signature_request_id").eq(col, id).order("submitted_at", { ascending: false }),
    sb.from("sensitive_doc_views").select("viewed_at, viewer_name, doc_type").eq(col, id).in("doc_type", ["payout_banking", "pad"]).order("viewed_at", { ascending: false }).limit(20),
    ownerId
      ? sb.from("owners").select("payouts_set_up_at, payouts_set_up_by_name").eq("id", ownerId).maybeSingle()
      : sb.from("tenancies").select("pad_status, pad_active_since, pad_set_up_by_name").eq("id", tenancyId).maybeSingle(),
  ]);
  if (docs.error) return { error: /banking_documents/.test(docs.error.message || "") ? "Run migration 0137 first." : "Couldn't load." };
  return {
    docs: (docs.data || []).map(({ file_path, ...d }) => ({ ...d, has_file: Boolean(file_path) })),
    views: views.data || [],
    party: party.data || null,
  };
}

// What the landlord sees: Not provided / Received, being set up / Payouts set up through PayProp.
export async function ownerBankingStatus(sb, ownerIds) {
  if (!ownerIds.length) return { status: "none" };
  const [{ data: owners }, { data: docs, error }] = await Promise.all([
    sb.from("owners").select("id, payouts_set_up_at").in("id", ownerIds),
    sb.from("banking_documents").select("owner_id, submitted_at, set_up_at").eq("kind", "payout").in("owner_id", ownerIds).order("submitted_at", { ascending: false }),
  ]);
  if (error) return { status: "unavailable" };
  const latest = (docs || [])[0];
  if (latest && !latest.set_up_at) return { status: "received", at: latest.submitted_at };
  const setUp = (owners || []).map((o) => o.payouts_set_up_at).filter(Boolean).sort().pop();
  if (setUp) return { status: "active", at: setUp };
  return { status: "none" };
}
