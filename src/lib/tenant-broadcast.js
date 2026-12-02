import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { escapeHtml } from "@/lib/staff-alerts";
import { SITE } from "@/lib/site";

// "Notice to Tenants": one email, an individual copy to each tenant (no CC/BCC), from administration@,
// logged on each tenancy's and unit's Communications as a notice. Recipients are saved before sending
// and sent in small batches, so a broadcast can resume without anyone getting it twice.

const FROM = `IRep Property Management <${SITE.email}>`;
const BATCH = 6;
const isTestEmail = (e) => /@ireppm\.ca$/i.test(e) || /@ireprealty\.com$/i.test(e) || /@(example|mailinator)\./i.test(e);
const clean = (e) => String(e || "").trim().toLowerCase();
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Who gets the notice, and who's left out (and why). scope: { mode: "all"|"properties"|"units",
// property_ids, unit_ids, include_upcoming, include_test }
export async function noticeRecipients(sb, scope = {}) {
  const mode = ["all", "properties", "units"].includes(scope.mode) ? scope.mode : "all";
  const statuses = ["active", "notice", ...(scope.include_upcoming ? ["upcoming"] : [])];
  const { data: rows, error } = await sb
    .from("tenancies")
    .select(
      "id, status, unit_id, unit:units!inner(id, label, management_type, property_id, property:properties!inner(id, address, archived, is_practice, management_package)), tenancy_tenants(id, full_name, email, is_primary)"
    )
    .in("status", statuses);
  if (error) return { error: "Tenants couldn't load. Try again." };
  const propIds = new Set(scope.property_ids || []);
  const unitIds = new Set(scope.unit_ids || []);
  const recipients = [];
  const excluded = { leasing_only: 0, test: 0, no_email: 0, duplicate: 0 };
  const seen = new Set();
  for (const t of rows || []) {
    const u = t.unit;
    const p = u?.property;
    if (!p || p.archived) continue;
    if (mode === "properties" && !propIds.has(p.id)) continue;
    if (mode === "units" && !unitIds.has(u.id)) continue;
    const people = t.tenancy_tenants || [];
    if (p.management_package === "leasing_only" || u.management_type === "leasing_only") {
      excluded.leasing_only += people.length;
      continue;
    }
    for (const person of people) {
      const email = clean(person.email);
      const test = p.is_practice || (email && isTestEmail(email));
      if (test && !scope.include_test) {
        excluded.test += 1;
        continue;
      }
      if (!email || !validEmail(email)) {
        excluded.no_email += 1;
        continue;
      }
      if (seen.has(email)) {
        excluded.duplicate += 1;
        continue;
      }
      seen.add(email);
      recipients.push({
        tenancy_tenant_id: person.id,
        tenancy_id: t.id,
        unit_id: u.id,
        property_id: p.id,
        name: person.full_name || "",
        email,
        place: [p.address, u.label].filter(Boolean).join(", "),
        upcoming: t.status === "upcoming",
        test: Boolean(test),
      });
    }
  }
  recipients.sort((a, b) => a.place.localeCompare(b.place, "en", { numeric: true }) || a.name.localeCompare(b.name));
  return { recipients, excluded };
}

// Placeholders: {first_name}, {name}, {address}.
function fill(text, r) {
  const first = String(r.name || "").trim().split(/\s+/)[0] || "there";
  return String(text || "")
    .replace(/\{first_name\}/gi, first)
    .replace(/\{name\}/gi, r.name || "there")
    .replace(/\{address\}/gi, r.place || "your home");
}

function render(subject, body, r) {
  const text = fill(body, r).trim();
  const signature = `IRep Property Management\n${SITE.email} | ${SITE.phone}`;
  const paras = text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px;white-space:pre-line">${escapeHtml(p)}</p>`);
  const html = `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#161616;max-width:600px">
${paras.join("\n")}
<p style="margin:20px 0 0;white-space:pre-line;color:#5e5852;font-size:13px">${escapeHtml(signature)}</p>
</div>`;
  return { subject: fill(subject, r).trim(), html, text: `${text}\n\n${signature}` };
}

export async function createNotice(sb, staff, { subject, body, scope, expected_count }) {
  subject = String(subject || "").trim().slice(0, 200);
  body = String(body || "").trim().slice(0, 10000);
  if (!subject) return { error: "Add a subject." };
  if (!body) return { error: "Write the notice." };
  if (!mailConfigured()) return { error: "Email isn't set up." };
  const { recipients, error } = await noticeRecipients(sb, scope);
  if (error) return { error };
  if (!recipients.length) return { error: "Nobody to send to with those choices." };
  if (expected_count != null && Number(expected_count) !== recipients.length)
    return { error: `The recipient list changed (now ${recipients.length}, the preview showed ${expected_count}). Preview it again before sending.` };
  const { data: notice, error: nErr } = await sb
    .from("tenant_notices")
    .insert({ subject, body, scope: scope || {}, recipient_count: recipients.length, created_by: staff?.id || null })
    .select("id")
    .single();
  if (nErr) return { error: /tenant_notices/.test(nErr.message || "") ? "Run migration 0111 first." : "That didn't save. Try again." };
  const rows = recipients.map(({ upcoming, test, ...r }) => ({ ...r, notice_id: notice.id }));
  for (let i = 0; i < rows.length; i += 200) {
    const { error: rErr } = await sb.from("tenant_notice_recipients").insert(rows.slice(i, i + 200));
    if (rErr) {
      await sb.from("tenant_notices").delete().eq("id", notice.id);
      return { error: "The recipient list didn't save. Nothing was sent. Try again." };
    }
  }
  return { id: notice.id, count: rows.length };
}

// Sends the next few pending copies. Call repeatedly until done.
export async function sendNoticeBatch(sb, noticeId) {
  const { data: notice } = await sb.from("tenant_notices").select("*").eq("id", noticeId).maybeSingle();
  if (!notice) return { error: "That notice wasn't found." };
  // Claim a batch so two tabs can't send the same copy.
  const { data: pending } = await sb.from("tenant_notice_recipients").select("id").eq("notice_id", noticeId).eq("status", "pending").limit(BATCH);
  const ids = (pending || []).map((r) => r.id);
  const { data: claimed } = ids.length
    ? await sb.from("tenant_notice_recipients").update({ status: "sending" }).in("id", ids).eq("status", "pending").select("*")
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
      await sb.from("tenant_notice_recipients").update({ status: "failed", error: String(error.message || "Failed").slice(0, 300) }).eq("id", r.id);
      continue;
    }
    await sb.from("tenant_notice_recipients").update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", r.id);
    // Communications timeline (linked to its Gmail copy when the mail feed sees it).
    const row = {
      message_id: `pre-notice-${r.id}`,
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
      party_kind: "tenant",
      party_name: r.name || null,
      tenancy_id: r.tenancy_id,
      unit_id: r.unit_id,
      property_id: r.property_id,
      category: "notices",
      label_source: "rule",
    };
    const { error: logErr } = await sb.from("inbound_emails").insert(row);
    if (logErr && /via_portal|party_name/.test(logErr.message || "")) {
      delete row.via_portal;
      delete row.party_name;
      await sb.from("inbound_emails").insert(row);
    }
  }
  return noticeProgress(sb, noticeId);
}

export async function noticeProgress(sb, noticeId) {
  const { data: rs } = await sb.from("tenant_notice_recipients").select("status").eq("notice_id", noticeId);
  const n = { pending: 0, sending: 0, sent: 0, failed: 0 };
  for (const r of rs || []) n[r.status] = (n[r.status] || 0) + 1;
  const done = n.pending === 0;
  await sb
    .from("tenant_notices")
    .update({ sent_count: n.sent, failed_count: n.failed, ...(done ? { status: n.failed ? "partial" : "sent", finished_at: new Date().toISOString() } : {}) })
    .eq("id", noticeId);
  return { ...n, total: (rs || []).length, done };
}

// Put failed copies back in the queue. Copies stuck "sending" (a send that was cut off) are left alone,
// since they may have gone out; staff check Gmail's Sent folder for those.
export async function retryNotice(sb, noticeId) {
  await sb.from("tenant_notice_recipients").update({ status: "pending", error: null }).eq("notice_id", noticeId).eq("status", "failed");
  await sb.from("tenant_notices").update({ status: "sending", finished_at: null }).eq("id", noticeId);
  return noticeProgress(sb, noticeId);
}
