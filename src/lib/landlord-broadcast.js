import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { escapeHtml } from "@/lib/staff-alerts";
import { SITE } from "@/lib/site";

// "Notice to Landlords" (0137): like Notice to Tenants. One email, an individual copy to each landlord
// (no CC/BCC), from administration@, logged on the owner's Communications as a notice. Owners who share
// one email (e.g. a couple) get one copy addressed to both. Archived landlords and test accounts are left
// out; leasing-only owners only when asked.

const FROM = `IRep Property Management <${SITE.email}>`;
const BATCH = 6;
const isTestEmail = (e) => /@ireppm\.ca$/i.test(e) || /@ireprealty\.com$/i.test(e) || /@(example|mailinator)\./i.test(e);
const clean = (e) => String(e || "").trim().toLowerCase();
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// "Saurabh Bhatia & Anjali Chhabra" → ["Saurabh", "Anjali"]. Corporations have no first name.
function firstNames(o) {
  if (o.entity_type === "corporation" || /\b(inc|ltd|limited|corp|corporation|holding|holdings|investments?)\b\.?/i.test(o.name || "")) return [];
  return String(o.name || "")
    .split(/\s*(?:&|\band\b|\/|,)\s*/i)
    .map((part) => part.replace(/^(dr|mr|mrs|ms)\.?\s+/i, "").trim().split(/\s+/)[0])
    .filter(Boolean);
}
const joinNames = (list) => (list.length <= 1 ? list[0] || "" : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);

// scope: { mode: "all" | "owners", owner_ids, include_leasing_only, include_test }
export async function landlordRecipients(sb, scope = {}) {
  const mode = scope.mode === "owners" ? "owners" : "all";
  const pick = new Set(scope.owner_ids || []);
  const { data: owners, error } = await sb
    .from("owners")
    .select("id, name, email, entity_type, archived_at, properties(id, address, archived, is_practice, management_package)")
    .order("name");
  if (error) return { error: "Landlords couldn't load. Try again." };
  const excluded = { archived: 0, leasing_only: 0, test: 0, no_email: 0, no_property: 0 };
  const byEmail = new Map();
  for (const o of owners || []) {
    if (mode === "owners" && !pick.has(o.id)) continue;
    if (o.archived_at) {
      excluded.archived += 1;
      continue;
    }
    const live = (o.properties || []).filter((p) => !p.archived);
    const practice = live.length > 0 && live.every((p) => p.is_practice);
    const email = clean(o.email);
    if (practice || (email && isTestEmail(email))) {
      if (!scope.include_test) {
        excluded.test += 1;
        continue;
      }
    }
    const props = live.filter((p) => scope.include_test || !p.is_practice);
    if (!props.length) {
      excluded.no_property += 1;
      continue;
    }
    const managed = props.filter((p) => p.management_package !== "leasing_only");
    if (!managed.length && !scope.include_leasing_only) {
      excluded.leasing_only += 1;
      continue;
    }
    if (!email || !validEmail(email)) {
      excluded.no_email += 1;
      continue;
    }
    const use = scope.include_leasing_only ? props : managed;
    const entry = byEmail.get(email) || { owner_ids: [], names: [], firsts: [], properties: [], email, test: false };
    entry.owner_ids.push(o.id);
    entry.names.push(o.name);
    for (const f of firstNames(o)) if (!entry.firsts.includes(f)) entry.firsts.push(f);
    for (const p of use) if (!entry.properties.includes(p.address)) entry.properties.push(p.address);
    entry.test = entry.test || practice || isTestEmail(email);
    byEmail.set(email, entry);
  }
  const recipients = [...byEmail.values()]
    .map((e) => ({
      owner_ids: e.owner_ids,
      name: e.names.join(" / "),
      first_names: joinNames(e.firsts),
      email: e.email,
      properties: e.properties.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join("; "),
      shared: e.owner_ids.length > 1 || e.firsts.length > 1,
      test: e.test,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { recipients, excluded };
}

// Placeholders: {first_name} (both first names for a couple), {name}, {properties}.
export function fillLandlord(text, r) {
  return String(text || "")
    .replace(/\{first_name\}/gi, r.first_names || "there")
    .replace(/\{name\}/gi, r.name || "there")
    .replace(/\{properties\}/gi, r.properties || "your property");
}

function render(subject, body, r) {
  const text = fillLandlord(body, r).trim();
  const signature = `IRep Property Management\n${SITE.email} | ${SITE.phone}`;
  const paras = text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px;white-space:pre-line">${escapeHtml(p)}</p>`);
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#161616;max-width:600px">
${paras.join("\n")}
<p style="margin:20px 0 0;white-space:pre-line;color:#5e5852;font-size:13px">${escapeHtml(signature)}</p>
</div>`;
  return { subject: fillLandlord(subject, r).trim(), html, text: `${text}\n\n${signature}` };
}

export async function createLandlordNotice(sb, staff, { subject, body, scope, expected_count }) {
  subject = String(subject || "").trim().slice(0, 200);
  body = String(body || "").trim().slice(0, 10000);
  if (!subject) return { error: "Add a subject." };
  if (!body) return { error: "Write the notice." };
  if (!mailConfigured()) return { error: "Email isn't set up." };
  const { recipients, error } = await landlordRecipients(sb, scope);
  if (error) return { error };
  if (!recipients.length) return { error: "Nobody to send to with those choices." };
  if (expected_count != null && Number(expected_count) !== recipients.length)
    return { error: `The recipient list changed (now ${recipients.length}, the preview showed ${expected_count}). Preview it again before sending.` };
  const { data: notice, error: nErr } = await sb
    .from("landlord_notices")
    .insert({ subject, body, scope: scope || {}, recipient_count: recipients.length, created_by: staff?.id || null })
    .select("id")
    .single();
  if (nErr) return { error: /landlord_notices/.test(nErr.message || "") ? "Run migration 0137 first." : "That didn't save. Try again." };
  const rows = recipients.map(({ shared, test, ...r }) => ({ ...r, notice_id: notice.id }));
  const { error: rErr } = await sb.from("landlord_notice_recipients").insert(rows);
  if (rErr) {
    await sb.from("landlord_notices").delete().eq("id", notice.id);
    return { error: "The recipient list didn't save. Nothing was sent. Try again." };
  }
  return { id: notice.id, count: rows.length };
}

export async function sendLandlordBatch(sb, noticeId) {
  const { data: notice } = await sb.from("landlord_notices").select("*").eq("id", noticeId).maybeSingle();
  if (!notice) return { error: "That notice wasn't found." };
  const { data: pending } = await sb.from("landlord_notice_recipients").select("id").eq("notice_id", noticeId).eq("status", "pending").limit(BATCH);
  const ids = (pending || []).map((r) => r.id);
  const { data: claimed } = ids.length
    ? await sb.from("landlord_notice_recipients").update({ status: "sending" }).in("id", ids).eq("status", "pending").select("*")
    : { data: [] };
  for (const r of claimed || []) {
    const msg = render(notice.subject, notice.body, r);
    const { error } = await mailer().emails.send({
      from: FROM,
      to: [r.email],
      replyTo: SITE.email,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      allowTest: Boolean(notice.scope?.include_test),
    });
    if (error) {
      await sb.from("landlord_notice_recipients").update({ status: "failed", error: String(error.message || "Failed").slice(0, 300) }).eq("id", r.id);
      continue;
    }
    await sb.from("landlord_notice_recipients").update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", r.id);
    // The owner's Communications (one line per owner record sharing this email).
    for (const ownerId of r.owner_ids || []) {
      const { error: logErr } = await sb.from("inbound_emails").insert({
        message_id: `pre-lnotice-${r.id}-${ownerId}`,
        direction: "out",
        from_name: "IRep Property Management",
        from_email: SITE.email,
        to_emails: [r.email],
        subject: msg.subject.slice(0, 300),
        snippet: msg.text.slice(0, 1500),
        body: msg.text.slice(0, 8000),
        received_at: new Date().toISOString(),
        status: "handled",
        via_portal: true,
        party_kind: "owner",
        party_name: r.name || null,
        owner_id: ownerId,
        category: "notices",
        label_source: "rule",
      });
      if (logErr) console.error("[landlord-notice] log failed:", logErr.message);
    }
  }
  return landlordProgress(sb, noticeId);
}

export async function landlordProgress(sb, noticeId) {
  const { data: rs } = await sb.from("landlord_notice_recipients").select("status").eq("notice_id", noticeId);
  const n = { pending: 0, sending: 0, sent: 0, failed: 0 };
  for (const r of rs || []) n[r.status] = (n[r.status] || 0) + 1;
  const done = n.pending === 0;
  await sb
    .from("landlord_notices")
    .update({ sent_count: n.sent, failed_count: n.failed, ...(done ? { status: n.failed ? "partial" : "sent", finished_at: new Date().toISOString() } : {}) })
    .eq("id", noticeId);
  return { ...n, total: (rs || []).length, done };
}

export async function retryLandlordNotice(sb, noticeId) {
  await sb.from("landlord_notice_recipients").update({ status: "pending", error: null }).eq("notice_id", noticeId).eq("status", "failed");
  await sb.from("landlord_notices").update({ status: "sending", finished_at: null }).eq("id", noticeId);
  return landlordProgress(sb, noticeId);
}
