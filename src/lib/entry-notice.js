import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { renderEmail, renderText } from "@/lib/staff-alerts";
import { SITE } from "@/lib/site";
import { torontoDate, whenText } from "@/lib/inspection-visits";

// Chuck's "Give 24-Hour Notice" for a maintenance visit (Ontario RTA s. 27): written notice at least
// 24 hours ahead, entry between 8 a.m. and 8 p.m., with the reason and the time. Each tenant on the unit
// gets their own email from administration@ (no CC/BCC), logged on Communications as a notice. Tenants
// without an email get a printed notice posted at the unit.

const TZ = "America/Toronto";
const FROM = `IRep Property Management <${SITE.email}>`;
const emailOk = (e) => /^\S+@\S+\.\S+$/.test(String(e || "").trim());
const hourOf = (d) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(d));
const minuteOf = (d) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, minute: "2-digit" }).format(d));
const timeText = (d) => new Date(d).toLocaleTimeString("en-CA", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(":00", "");
export const windowText = (start, end) => `${whenText(start).replace(/ at .*$/, "")}, between ${timeText(start)} and ${timeText(end)}`;

const JOB_COLS =
  "id, title, category, status, urgency, partner_id, permission_to_enter, scheduled_for, entry_window_end, entry_notice_served_at, entry_notice_to, entry_notice_method, entry_notice_count, unit_id, tenancy_id, unit:units(id, label, property_id, property:properties(address, city))";

async function jobFor(sb, partner, id) {
  let { data: job, error } = await sb.from("maintenance_requests").select(JOB_COLS).eq("id", id).maybeSingle();
  if (error) return { error: "This isn't switched on yet. Tell Rosie." };
  if (!job) return { error: "That job wasn't found." };
  if (job.partner_id !== partner.id) {
    const { data: link } = await sb.from("property_agents").select("property_id").eq("partner_id", partner.id).eq("property_id", job.unit?.property_id).limit(1);
    if (!link?.length) return { error: "That job isn't one of yours." };
  }
  return { job };
}

const placeOf = (job) => [job.unit?.property?.address, job.unit?.label].filter(Boolean).join(", ");

async function tenantsOf(sb, job) {
  const { data } = await sb
    .from("tenancy_tenants")
    .select("id, full_name, email, tenancy:tenancies!inner(id, status, unit_id)")
    .eq("tenancy.unit_id", job.unit_id)
    .in("tenancy.status", ["active", "notice"]);
  return (data || []).map((t) => ({ id: t.id, tenancy_id: t.tenancy.id, name: t.full_name || "", email: emailOk(t.email) ? t.email.trim().toLowerCase() : null }));
}

export function windowProblem(start, end, now = new Date()) {
  if (!start || !end) return "Pick a day and a time.";
  if (start.getTime() - now.getTime() < 24 * 3600000) return "Tenants need at least 24 hours' notice. Pick a later time.";
  if (end <= start) return "The end time has to be after the start time.";
  if (end.getTime() - start.getTime() > 6 * 3600000) return "Keep the window to 6 hours or less.";
  if (hourOf(start) < 8) return "Entry has to be between 8 a.m. and 8 p.m.";
  const eh = hourOf(end);
  if (eh > 20 || (eh === 20 && minuteOf(end) > 0)) return "Entry has to be between 8 a.m. and 8 p.m.";
  if (start.getTime() - now.getTime() > 60 * 86400000) return "Pick a day within the next 2 months.";
  return null;
}

function noticeEmail(kind, { job, partner, start, end, oldStart, oldEnd, name }) {
  const place = placeOf(job);
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const when = windowText(start, end);
  const heading = kind === "cancelled" ? "Visit Cancelled" : kind === "moved" ? "Notice of Entry: New Date and Time" : "Notice of Entry";
  const intro =
    kind === "cancelled"
      ? `Hi ${first}, the maintenance visit to ${place} planned for ${windowText(oldStart, oldEnd)} is cancelled. We'll send a new notice before anyone comes by.`
      : `Hi ${first}, this is written notice that IRep Property Management will enter ${place} on ${when}${
          kind === "moved" && oldStart ? ` (moved from ${windowText(oldStart, oldEnd)})` : ""
        }, to do maintenance work.`;
  const rows =
    kind === "cancelled"
      ? [["Unit", place]]
      : [
          ["Unit", place],
          ["When", when],
          ["Who", `${partner.name || "Chuck"}, IRep's maintenance contractor`],
          ["Why", job.title || "Maintenance"],
        ];
  const extra =
    kind === "cancelled"
      ? "Questions? Reply to this email or call us."
      : [
          "You don't need to be home. If you'd like to be there, or the time is a problem, reply to this email and we'll do our best to work around it.",
          "Please let anyone else living in the unit know about this visit.",
          `This notice is given under section 27 of the Residential Tenancies Act, 2006. Questions? Reply to this email or call ${SITE.phone}.`,
        ].join("\n\n");
  const extraHtml = extra
    .split("\n\n")
    .map((p) => `<p style="margin:12px 0 0;font-size:14px;line-height:1.5;">${p.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`)
    .join("");
  const subject = kind === "cancelled" ? `Visit cancelled: ${place}` : `${kind === "moved" ? "New time: " : ""}Notice of entry, ${when}`;
  const link = { href: `${SITE.url}/account`, label: "Open My Tenant Portal" };
  return {
    subject,
    html: renderEmail({ heading, intro, rows, extraHtml, link }),
    text: renderText({ heading, rows, extra: `${intro}\n\n${extra}`, link }),
  };
}

async function logNotice(sb, job, t, msg) {
  const row = {
    message_id: `pre-entry-${job.id}-${t.id}-${Date.now()}`,
    direction: "out",
    from_name: "IRep Property Management",
    from_email: SITE.email,
    to_emails: [t.email],
    subject: msg.subject.slice(0, 300),
    snippet: msg.text.slice(0, 1500),
    body: msg.text.slice(0, 8000),
    received_at: new Date().toISOString(),
    status: "handled",
    via_portal: true,
    party_kind: "tenant",
    party_name: t.name || null,
    tenancy_id: t.tenancy_id,
    unit_id: job.unit_id,
    property_id: job.unit?.property_id || null,
    maintenance_request_ids: [job.id],
    category: "notices",
    label_source: "rule",
  };
  let { error } = await sb.from("inbound_emails").insert(row);
  if (error) {
    delete row.maintenance_request_ids;
    ({ error } = await sb.from("inbound_emails").insert(row));
  }
  if (error) {
    delete row.via_portal;
    delete row.party_name;
    await sb.from("inbound_emails").insert(row);
  }
}

async function tellStaff(kind, { job, partner, start, end, emailed, noEmail }) {
  if (!mailConfigured()) return;
  const place = placeOf(job);
  const heading = kind === "cancelled" ? "Maintenance Visit Cancelled" : "Entry Notice Given";
  const rows = [
    ["Unit", place],
    ["Job", job.title || "Maintenance"],
    ...(kind === "cancelled" ? [] : [["When", windowText(start, end)]]),
    ["Emailed", emailed.length ? emailed.map((t) => `${t.name} <${t.email}>`).join("\n") : "Nobody (no email on file)"],
    ...(noEmail.length ? [["No email on file", `${noEmail.map((t) => t.name).join(", ")}: ${partner.name || "Chuck"} is posting a written notice`]] : []),
  ];
  await mailer()
    .emails.send({
      from: FROM,
      to: [SITE.email],
      subject: `${kind === "cancelled" ? "Visit cancelled" : "Entry notice"}: ${place}`,
      html: renderEmail({
        heading,
        intro: kind === "cancelled" ? `${partner.name || "Chuck"} cancelled the visit and the tenants were told.` : `${partner.name || "Chuck"} gave the tenants 24-hour written notice of entry.`,
        rows,
        link: { href: `${SITE.url}/admin/maintenance/${job.id}`, label: "Open the job" },
      }),
      text: renderText({ heading, rows, link: { href: `${SITE.url}/admin/maintenance/${job.id}`, label: "Open the job" } }),
    })
    .catch(() => {});
}

// Notice status for a partner's open jobs: { [jobId]: {...} }. Only jobs that are theirs.
export async function entryStatus(sb, partner, jobIds) {
  const ids = (jobIds || []).filter(Boolean).slice(0, 200);
  if (!ids.length) return {};
  const { data, error } = await sb
    .from("maintenance_requests")
    .select("id, partner_id, scheduled_for, entry_window_end, entry_notice_served_at, entry_notice_to, entry_notice_method, unit_id, unit:units(property_id)")
    .in("id", ids);
  if (error) return { _off: true };
  const { data: links } = await sb.from("property_agents").select("property_id").eq("partner_id", partner.id);
  const mine = new Set((links || []).map((l) => l.property_id));
  const rows = (data || []).filter((r) => r.partner_id === partner.id || mine.has(r.unit?.property_id));
  const unitIds = [...new Set(rows.map((r) => r.unit_id).filter(Boolean))];
  const { data: ts } = unitIds.length
    ? await sb
        .from("tenancy_tenants")
        .select("full_name, email, tenancy:tenancies!inner(status, unit_id)")
        .in("tenancy.unit_id", unitIds)
        .in("tenancy.status", ["active", "notice"])
    : { data: [] };
  const out = {};
  for (const r of rows) {
    out[r.id] = {
      start: r.scheduled_for,
      end: r.entry_window_end,
      served_at: r.entry_notice_served_at,
      to: r.entry_notice_to || [],
      method: r.entry_notice_method,
      tenants: (ts || []).filter((t) => t.tenancy?.unit_id === r.unit_id).map((t) => ({ name: t.full_name, hasEmail: emailOk(t.email) })),
    };
  }
  return out;
}

// Send (or move) the notice. input: { id, date: "YYYY-MM-DD", start: "HH:MM", end: "HH:MM" }
export async function giveEntryNotice(sb, partner, input) {
  const { job, error } = await jobFor(sb, partner, String(input?.id || ""));
  if (error) return { error };
  if (job.status === "completed" || job.status === "cancelled") return { error: "That job is closed." };
  if (job.unit?.label === "Whole property") return { error: "Outside and shared-area work doesn't need an entry notice." };
  const start = torontoDate(`${input?.date}T${input?.start}`);
  const end = torontoDate(`${input?.date}T${input?.end}`);
  const problem = windowProblem(start, end);
  if (problem) return { error: problem };
  if (!mailConfigured()) return { error: "Email isn't set up. Tell Rosie." };
  const tenants = await tenantsOf(sb, job);
  if (!tenants.length) return { error: "Nobody is living in this unit right now, so no notice is needed." };
  const moved = Boolean(job.entry_notice_served_at && job.scheduled_for);
  const emailed = [];
  const failed = [];
  for (const t of tenants.filter((x) => x.email)) {
    const msg = noticeEmail(moved ? "moved" : "new", { job, partner, start, end, oldStart: job.scheduled_for, oldEnd: job.entry_window_end || job.scheduled_for, name: t.name });
    const { error: sendErr } = await mailer().emails.send({ from: FROM, to: [t.email], replyTo: SITE.email, subject: msg.subject, html: msg.html, text: msg.text });
    if (sendErr) {
      failed.push(t);
      continue;
    }
    emailed.push(t);
    await logNotice(sb, job, t, msg);
  }
  const noEmail = tenants.filter((t) => !t.email);
  if (failed.length && !emailed.length) return { error: "The notice didn't send. Try again." };
  const now = new Date().toISOString();
  const { error: upErr } = await sb
    .from("maintenance_requests")
    .update({
      scheduled_for: start.toISOString(),
      entry_window_end: end.toISOString(),
      entry_notice_served_at: emailed.length && !noEmail.length ? now : null,
      entry_notice_to: emailed.map((t) => t.email),
      entry_notice_method: emailed.length ? "email" : null,
      entry_notice_count: (job.entry_notice_count || 0) + 1,
      status: job.status === "triaged" ? "scheduled" : job.status,
    })
    .eq("id", job.id);
  if (upErr) {
    // The status may not allow "scheduled" (or the columns may be missing): keep the time anyway.
    await sb.from("maintenance_requests").update({ scheduled_for: start.toISOString(), entry_notice_served_at: emailed.length && !noEmail.length ? now : null }).eq("id", job.id);
  }
  await tellStaff("new", { job, partner, start, end, emailed, noEmail });
  return {
    ok: true,
    when: windowText(start, end),
    emailed: emailed.map((t) => t.name || t.email),
    failed: failed.map((t) => t.name || t.email),
    noEmail: noEmail.map((t) => t.name || "A tenant"),
  };
}

// Chuck posted a printed notice at the unit (for tenants with no email on file).
export async function markPosted(sb, partner, input) {
  const { job, error } = await jobFor(sb, partner, String(input?.id || ""));
  if (error) return { error };
  if (!job.scheduled_for) return { error: "Pick the visit time first." };
  const start = new Date(job.scheduled_for);
  if (start.getTime() - Date.now() < 24 * 3600000) return { error: "It's less than 24 hours before the visit now, so a posted notice is too late. Pick a later time." };
  const { error: upErr } = await sb
    .from("maintenance_requests")
    .update({ entry_notice_served_at: new Date().toISOString(), entry_notice_method: job.entry_notice_method === "email" ? "email_and_posted" : "posted" })
    .eq("id", job.id);
  return upErr ? { error: "That didn't save. Try again." } : { ok: true };
}

export async function cancelEntry(sb, partner, input) {
  const { job, error } = await jobFor(sb, partner, String(input?.id || ""));
  if (error) return { error };
  if (!job.scheduled_for) return { error: "There's no visit to cancel." };
  const tenants = (await tenantsOf(sb, job)).filter((t) => t.email && (job.entry_notice_to || []).includes(t.email));
  const emailed = [];
  for (const t of tenants) {
    const msg = noticeEmail("cancelled", { job, partner, oldStart: job.scheduled_for, oldEnd: job.entry_window_end || job.scheduled_for, name: t.name });
    const { error: sendErr } = await mailer().emails.send({ from: FROM, to: [t.email], replyTo: SITE.email, subject: msg.subject, html: msg.html, text: msg.text });
    if (!sendErr) {
      emailed.push(t);
      await logNotice(sb, job, t, msg);
    }
  }
  await sb
    .from("maintenance_requests")
    .update({ scheduled_for: null, entry_window_end: null, entry_notice_served_at: null, entry_notice_to: null, entry_notice_method: null })
    .eq("id", job.id);
  await tellStaff("cancelled", { job, partner, emailed, noEmail: [] });
  return { ok: true, emailed: emailed.length };
}

// For the printable notice.
export async function printableNotice(sb, partner, id) {
  const { job, error } = await jobFor(sb, partner, String(id || ""));
  if (error) return { error };
  if (!job.scheduled_for) return { error: "Pick the visit time first." };
  const tenants = await tenantsOf(sb, job);
  return {
    place: placeOf(job),
    city: job.unit?.property?.city || "",
    tenants: tenants.map((t) => t.name).filter(Boolean),
    when: windowText(job.scheduled_for, job.entry_window_end || new Date(new Date(job.scheduled_for).getTime() + 2 * 3600000)),
    why: job.title || "Maintenance",
    who: `${partner.name || "Chuck"}, IRep's maintenance contractor`,
    given: new Date().toLocaleDateString("en-CA", { timeZone: TZ, month: "long", day: "numeric", year: "numeric" }),
  };
}
