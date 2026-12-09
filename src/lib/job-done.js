import "server-only";
import { mailer, mailConfigured } from "@/lib/mailer";
import { renderEmail, renderText } from "@/lib/staff-alerts";
import { SITE } from "@/lib/site";
import { money } from "@/lib/format";
import { pushTo } from "@/lib/push";
const DEFAULT_HST_PERCENT = 13; // Ontario HST, as in admin-properties

// "Job done" from the Agent Portal (0086): the partner reports the date, what they did, their price before HST
// and after photos. Staff review it and complete the job (which puts the charge on the landlord's statement).

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const torontoToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

// What the landlord is charged for a partner's price: HST added unless IRep pays for it.
export const billedFor = (price, chargeTo, hst = true) =>
  Number(price) > 0 ? (chargeTo === "irep" || !hst ? Number(price) : Math.round(Number(price) * (100 + DEFAULT_HST_PERCENT)) / 100) : 0;

export async function partnerDoneJobs(sb, partnerId) {
  const { data } = await sb.from("maintenance_requests").select("id, vendor_done_at").eq("partner_id", partnerId).not("vendor_done_at", "is", null).neq("status", "completed");
  return (data || []).map((r) => r.id);
}

export async function markJobDone(sb, partner, input) {
  const id = String(input?.id || "");
  const doneOn = String(input?.done_on || "");
  const notes = String(input?.notes || "").trim().slice(0, 2000);
  const noCharge = Boolean(input?.no_charge);
  const price = noCharge ? 0 : Number(input?.price);
  if (!ISO.test(doneOn) || doneOn > torontoToday()) return { error: "Choose the date you finished it." };
  if (notes.length < 5) return { error: "Say what you did." };
  if (!noCharge && !(price > 0 && price < 100000)) return { error: "Enter your price before HST, or tick No charge." };
  const { data: job } = await sb
    .from("maintenance_requests")
    .select("id, title, status, partner_id, photos, vendor_done_at, unit:units(label, property:properties(address))")
    .eq("id", id)
    .maybeSingle();
  if (!job || job.partner_id !== partner.id) return { error: "That job wasn't found." };
  if (["completed", "cancelled"].includes(job.status)) return { error: "That job is already closed." };
  if (job.vendor_done_at) return { error: "You already marked that job done. IRep is reviewing it." };
  const own = `${partner.userId}/`;
  const after = (Array.isArray(input?.photos) ? input.photos : [])
    .filter((p) => typeof p?.path === "string" && p.path.startsWith(own))
    .slice(0, 12)
    .map((p) => ({ path: p.path, name: String(p.name || "").slice(0, 120), stage: "after" }));
  const { data: pt } = await sb.from("partners").select("charges_hst").eq("id", partner.id).maybeSingle();
  const { error } = await sb
    .from("maintenance_requests")
    .update({
      vendor_done_at: new Date().toISOString(),
      vendor_done_on: doneOn,
      vendor_notes: notes,
      vendor_price: noCharge ? 0 : price,
      vendor_hst: noCharge ? false : pt?.charges_hst !== false,
      photos: [...(job.photos || []), ...after],
    })
    .eq("id", id);
  if (error) return { error: "That didn't save. Try again, or tell Rosie." };
  await sb.from("maintenance_requests").update({ vendor_outcome: "fixed" }).eq("id", id).then(() => null, () => null);

  const place = [job.unit?.property?.address, job.unit?.label].filter(Boolean).join(", ");
  await jobDoneAlert(partner, { id, title: job.title, where: place, doneOn, notes, price: noCharge ? 0 : price, photos: after.length });
  // His own confirmation, phone and email, with what he submitted.
  await notifyPartner(sb, partner.id, {
    title: "Job done: sent to the office",
    body: `${job.title} · ${place} · ${noCharge ? "no charge" : `${money(price)} before HST`}. You can still change it under Work Orders until IRep reviews it.`,
    url: "/agent/work-orders",
    tag: `done-${id}`,
    heading: "Job Done: Sent for Review",
    intro: "Thanks. IRep has your job and will review it. Until then you can change the price, date or notes under Work Orders in your portal.",
    rows: [["Job", job.title], ["Where", place], ["Finished", doneOn], ["What you did", notes], ["Your price before HST", noCharge ? "No charge" : money(price)]],
  });
  return { ok: true };
}

// A partner's phone notification and email (partners.email).
export async function notifyPartner(sb, partnerId, { title, body, url, tag, heading, intro, rows }) {
  await pushTo(sb, { partnerId }, { title, body, url, tag }).catch(() => null);
  const { data: p } = await sb.from("partners").select("name, email").eq("id", partnerId).maybeSingle();
  if (!p?.email || !mailConfigured()) return;
  const link = { href: `${SITE.url}${url}`, label: "Open Work Orders" };
  await mailer()
    .emails.send({
      from: "IRep Property Management <alerts@ireppm.ca>",
      to: [p.email],
      replyTo: SITE.email,
      subject: `${title}`.slice(0, 150),
      html: renderEmail({ heading, intro: `Hi ${String(p.name || "").split(" ")[0] || "there"}, ${intro.charAt(0).toLowerCase()}${intro.slice(1)}`, rows, link }),
      text: renderText({ heading, rows, link }),
    })
    .catch((err) => console.error("[job-done] partner email failed:", err?.message || err));
}

const placeOf = (j) => [j.unit?.property?.address, j.unit?.label && j.unit.label !== "Whole property" ? j.unit.label : ""].filter(Boolean).join(", ");

// His Work Orders page: jobs waiting for IRep's review (he can still change them), and finished ones.
export async function partnerWorkOrders(sb, partnerId) {
  const cols = "id, title, status, vendor_done_at, vendor_done_on, vendor_notes, vendor_price, vendor_hst, partner_pay, partner_hst, completed_at, unit:units(label, property:properties(address))";
  const since = new Date(Date.now() - 400 * 86400000).toISOString();
  const [{ data: waiting }, { data: done }] = await Promise.all([
    sb.from("maintenance_requests").select(cols).eq("partner_id", partnerId).not("vendor_done_at", "is", null).not("status", "in", "(completed,cancelled)").order("vendor_done_at", { ascending: false }),
    sb.from("maintenance_requests").select(cols).eq("partner_id", partnerId).eq("status", "completed").gte("completed_at", since).order("completed_at", { ascending: false }).limit(300),
  ]);
  const view = (j) => ({
    id: j.id,
    title: j.title,
    where: placeOf(j),
    done_on: j.vendor_done_on,
    notes: j.vendor_notes || "",
    price: j.vendor_price != null ? Number(j.vendor_price) : null,
    hst: Boolean(j.vendor_hst),
    pay: j.partner_pay != null ? Number(j.partner_pay) : null,
    pay_hst: Boolean(j.partner_hst),
    completed_at: j.completed_at,
  });
  return { waiting: (waiting || []).map(view), history: (done || []).map(view) };
}

// He changes a job he marked done, until IRep completes it. Staff are told what changed.
export async function updateJobDone(sb, partner, input) {
  const id = String(input?.id || "");
  const doneOn = String(input?.done_on || "");
  const notes = String(input?.notes || "").trim().slice(0, 2000);
  const noCharge = Boolean(input?.no_charge);
  const price = noCharge ? 0 : Number(input?.price);
  if (!ISO.test(doneOn) || doneOn > torontoToday()) return { error: "Choose the date you finished it." };
  if (notes.length < 5) return { error: "Say what you did." };
  if (!noCharge && !(price > 0 && price < 100000)) return { error: "Enter your price before HST, or tick No charge." };
  const { data: job } = await sb
    .from("maintenance_requests")
    .select("id, title, status, partner_id, vendor_done_at, vendor_done_on, vendor_notes, vendor_price, unit:units(label, property:properties(address))")
    .eq("id", id)
    .maybeSingle();
  if (!job || job.partner_id !== partner.id) return { error: "That job wasn't found." };
  if (job.status === "cancelled") return { error: "That job was cancelled." };
  if (job.status === "completed") return editCompletedJob(sb, partner, id, { notes, price: noCharge ? 0 : price });
  if (!job.vendor_done_at) return { error: "That job wasn't found." };
  const { data: pt } = await sb.from("partners").select("charges_hst").eq("id", partner.id).maybeSingle();
  const { error } = await sb
    .from("maintenance_requests")
    .update({ vendor_done_on: doneOn, vendor_notes: notes, vendor_price: noCharge ? 0 : price, vendor_hst: noCharge ? false : pt?.charges_hst !== false })
    .eq("id", id)
    .not("status", "in", "(completed,cancelled)");
  if (error) return { error: "That didn't save. Try again." };
  const changes = [
    Number(job.vendor_price || 0) !== (noCharge ? 0 : price) ? ["Price before HST", `${money(job.vendor_price || 0)} → ${noCharge ? "No charge" : money(price)}`] : null,
    job.vendor_done_on !== doneOn ? ["Finished", `${job.vendor_done_on} → ${doneOn}`] : null,
    (job.vendor_notes || "") !== notes ? ["What he did", notes] : null,
  ].filter(Boolean);
  if (changes.length)
    await staffAlert({
      subject: `${partner.name || "Chuck"} changed a job: ${job.title}`,
      heading: "Job Done Changed",
      intro: `${partner.name || "A partner"} changed a job he'd marked done. It's still waiting for your review.`,
      rows: [["Job", job.title], ["Where", placeOf(job)], ...changes],
      link: { href: "https://ireppm.ca/admin/maintenance/done", label: "Review and complete" },
    });
  return { ok: true };
}

// Staff completed (approved or closed) his job: tell him the amount that went on his pay.
export async function jobApprovedNotice(sb, id) {
  const { data: j } = await sb
    .from("maintenance_requests")
    .select("id, title, status, partner_id, vendor_price, partner_pay, partner_hst, unit:units(label, property:properties(address))")
    .eq("id", id)
    .maybeSingle();
  if (!j?.partner_id || j.status !== "completed") return { skipped: true };
  const pay = Number(j.partner_pay || 0);
  const changed = j.vendor_price != null && Math.round(Number(j.vendor_price) * 100) !== Math.round(pay * 100);
  const amount = pay > 0 ? `${money(pay)}${j.partner_hst ? " + HST" : ""}` : "no charge";
  await notifyPartner(sb, j.partner_id, {
    title: changed ? "Job approved, amount changed" : "Job approved",
    body: `${j.title} · ${placeOf(j)} · ${amount} on your pay${changed ? ` (you entered ${money(j.vendor_price)})` : ""}.`,
    url: "/agent/work-orders",
    tag: `approved-${j.id}`,
    heading: changed ? "Job Approved: Amount Changed" : "Job Approved",
    intro: changed
      ? `IRep approved your job and changed the amount from ${money(j.vendor_price)} to ${pay > 0 ? money(pay) : "no charge"}. Ask Rosie if you have questions.`
      : "IRep approved your job. It's on your pay.",
    rows: [["Job", j.title], ["Where", placeOf(j)], ["On your pay", amount], ...(changed ? [["You entered", money(j.vendor_price)]] : [])],
  });
  return { ok: true };
}

// After a visit: the job needs the landlord's OK first. His estimate (before HST) and the scope of
// work go on the request, which waits for staff to send it to the landlord ("Awaiting owner").
export async function submitEstimate(sb, partner, input) {
  const id = String(input?.id || "");
  const scope = String(input?.scope || "").trim().slice(0, 2000);
  const price = Math.round(Number(input?.price) * 100) / 100;
  if (scope.length < 10) return { error: "Describe the work that's needed." };
  if (!(price > 0 && price < 100000)) return { error: "Enter your estimate before HST." };
  const { data: job } = await sb
    .from("maintenance_requests")
    .select("id, title, status, partner_id, photos, staff_notes, vendor_done_at, unit:units(label, property:properties(address))")
    .eq("id", id)
    .maybeSingle();
  if (!job || job.partner_id !== partner.id) return { error: "That job wasn't found." };
  if (["completed", "cancelled"].includes(job.status)) return { error: "That job is already closed." };
  if (job.vendor_done_at) return { error: "You already marked that job done." };
  const own = `${partner.userId}/`;
  const before = (Array.isArray(input?.photos) ? input.photos : [])
    .filter((p) => typeof p?.path === "string" && p.path.startsWith(own))
    .slice(0, 12)
    .map((p) => ({ path: p.path, name: String(p.name || "").slice(0, 120), stage: "before" }));
  const { data: pt } = await sb.from("partners").select("charges_hst").eq("id", partner.id).maybeSingle();
  const now = new Date().toISOString();
  const { error } = await sb
    .from("maintenance_requests")
    .update({
      vendor_outcome: "estimate",
      vendor_estimate: price,
      vendor_estimate_notes: scope,
      vendor_estimate_at: now,
      estimated_cost: price,
      estimate_plus_hst: pt?.charges_hst !== false,
      owner_approval: "pending",
      status: "awaiting_owner",
      photos: [...(job.photos || []), ...before],
      staff_notes: [job.staff_notes, `${now.slice(0, 10)}: ${partner.name || "Chuck"}'s estimate ${money(price)} + HST: ${scope}`].filter(Boolean).join("\n"),
    })
    .eq("id", id);
  if (error) return { error: /vendor_/.test(error.message || "") ? "This isn't switched on yet. Tell Rosie." : "That didn't save. Try again, or tell Rosie." };
  const place = [job.unit?.property?.address, job.unit?.label].filter(Boolean).join(", ");
  await staffAlert({
    subject: `Estimate ready: ${job.title} (${place})`,
    heading: "Estimate Ready for the Landlord",
    intro: `${partner.name || "Chuck"} visited and says this job needs the landlord's OK first. Check the estimate, then tap Send Estimate to Landlord on the request.`,
    rows: [["Job", job.title], ["Where", place], ["Work needed", scope], ["Estimate", `${money(price)}${pt?.charges_hst !== false ? " + HST" : ""}`], ["Photos", String(before.length)]],
    link: { href: `${SITE.url}/admin/maintenance/${id}`, label: "Open the request" },
  });
  return { ok: true };
}

// After a visit: nothing needs repairing. Staff close it (no invoice).
export async function markNonIssue(sb, partner, input) {
  const id = String(input?.id || "");
  const notes = String(input?.notes || "").trim().slice(0, 2000);
  if (notes.length < 5) return { error: "Say what you found." };
  const { data: job } = await sb
    .from("maintenance_requests")
    .select("id, title, status, partner_id, photos, vendor_done_at, unit:units(label, property:properties(address))")
    .eq("id", id)
    .maybeSingle();
  if (!job || job.partner_id !== partner.id) return { error: "That job wasn't found." };
  if (["completed", "cancelled"].includes(job.status)) return { error: "That job is already closed." };
  if (job.vendor_done_at) return { error: "You already marked that job." };
  const own = `${partner.userId}/`;
  const pics = (Array.isArray(input?.photos) ? input.photos : [])
    .filter((p) => typeof p?.path === "string" && p.path.startsWith(own))
    .slice(0, 12)
    .map((p) => ({ path: p.path, name: String(p.name || "").slice(0, 120), stage: "after" }));
  const today = torontoToday();
  const { error } = await sb
    .from("maintenance_requests")
    .update({
      vendor_outcome: "non_issue",
      vendor_done_at: new Date().toISOString(),
      vendor_done_on: today,
      vendor_notes: `Not an issue: ${notes}`,
      vendor_price: 0,
      vendor_hst: false,
      photos: [...(job.photos || []), ...pics],
    })
    .eq("id", id);
  if (error) return { error: /vendor_outcome/.test(error.message || "") ? "This isn't switched on yet. Tell Rosie." : "That didn't save. Try again, or tell Rosie." };
  const place = [job.unit?.property?.address, job.unit?.label].filter(Boolean).join(", ");
  await staffAlert({
    subject: `Not an issue: ${job.title} (${place})`,
    heading: "Checked: Not an Issue",
    intro: `${partner.name || "Chuck"} visited and found nothing that needs repairing. Review it on Jobs Done and close it (no invoice).`,
    rows: [["Job", job.title], ["Where", place], ["What he found", notes], ["Photos", String(pics.length)]],
    link: { href: `${SITE.url}/admin/maintenance/done`, label: "Open Jobs Done" },
  });
  return { ok: true };
}

// Jobs waiting on the landlord after his estimate: { [job id]: { at, approval } }.
export async function partnerEstimates(sb, partnerId) {
  const { data, error } = await sb
    .from("maintenance_requests")
    .select("id, vendor_estimate_at, vendor_estimate, owner_approval, estimate_sent_at")
    .eq("partner_id", partnerId)
    .not("vendor_estimate_at", "is", null)
    .is("vendor_done_at", null)
    .not("status", "in", "(completed,cancelled)");
  if (error) return {};
  return Object.fromEntries((data || []).map((r) => [r.id, { at: r.vendor_estimate_at, price: r.vendor_estimate, approval: r.owner_approval, sent: r.estimate_sent_at }]));
}

async function staffAlert({ subject, heading, intro, rows, link }) {
  const to = (process.env.STAFF_ALERT_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!mailConfigured() || !to.length) return;
  await mailer()
    .emails.send({
      from: "IRep Property Management <alerts@ireppm.ca>",
      to,
      replyTo: SITE.email,
      subject: subject.slice(0, 150),
      html: renderEmail({ heading, intro, rows, link }),
      text: renderText({ heading, rows, link }),
    })
    .catch(() => null);
}

// Tells staff a partner finished a job, with a link to Jobs Done.
export async function jobDoneAlert(partner, j) {
  const to = (process.env.STAFF_ALERT_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!mailConfigured() || !to.length) return;
  const rows = [
    ["Job", j.title],
    ["Where", j.where],
    ["Done", j.doneOn],
    ["What he did", j.notes],
    ["Price before HST", Number(j.price) > 0 ? `$${Number(j.price).toFixed(2)}` : "No charge"],
    ["Photos", String(j.photos || 0)],
  ];
  const link = { href: "https://ireppm.ca/admin/maintenance/done", label: "Review and complete" };
  await mailer()
    .emails.send({
      from: "IRep Property Management <alerts@ireppm.ca>",
      to,
      replyTo: SITE.email,
      subject: `Job done: ${j.title} (${j.where})`.slice(0, 150),
      html: renderEmail({ heading: "Job Done", intro: `${partner.name || "A partner"} marked a job done in the Agent Portal.`, rows, link }),
      text: renderText({ heading: "Job Done", rows, link }),
    })
    .catch((err) => console.error("[job-done] alert failed:", err?.message || err));
}

// Approved inspection work (billed on a separate invoice): the landlord's email and a ready-made
// booking email for each of the vendor's open jobs. Returns { [jobId]: { name, email, subject, body } }.
export async function landlordBookings(sb, partnerId, partnerName = "") {
  const { data: jobs } = await sb
    .from("maintenance_requests")
    .select("id, title, estimated_cost, unit:units(label, property:properties(address, owner:owners(name, email)))")
    .eq("partner_id", partnerId)
    .eq("charge_to", "owner_invoice")
    .not("status", "in", "(completed,cancelled)");
  const out = {};
  const byPlace = {};
  for (const j of jobs || []) {
    const owner = j.unit?.property?.owner;
    if (!owner?.email) continue;
    const address = j.unit?.property?.address || "your property";
    (byPlace[address] ||= { owner, jobs: [] }).jobs.push(j);
  }
  const money = (n) => `$${Number(n).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  for (const [address, { owner, jobs: list }] of Object.entries(byPlace)) {
    const first = String(owner.name || "").split(" ")[0] || "there";
    const lines = list.map((j) => {
      const where = j.unit?.label && j.unit.label !== "Whole property" ? ` (${j.unit.label})` : "";
      return `- ${j.title}${where}${j.estimated_cost != null ? `: ${money(j.estimated_cost)} + HST` : ""}`;
    });
    const body = [
      `Hi ${first},`,
      "",
      `Thank you for approving the work at ${address}:`,
      ...lines,
      "",
      "I'd like to book a time to get it done. Would any of these work for you?",
      "- ",
      "- ",
      "",
      "The amounts above are estimates; I'll let you know before anything changes.",
      "",
      "Thank you,",
      partnerName || "Chuck",
      "IRep Property Management",
    ].join("\n");
    for (const j of list) out[j.id] = { name: owner.name || "", email: owner.email, subject: `Booking the approved work at ${address}`, body };
  }
  return out;
}

// He changes a job IRep already completed: his notes and his price (his pay). The landlord's charge
// follows his new price (plus HST) only when it's safe: billed on the statement, at the standard markup,
// and that statement month isn't fully paid out or locked. Otherwise only his pay changes and staff are
// told to sort out the landlord's side. Staff are always emailed what changed.
async function editCompletedJob(sb, partner, id, { notes, price }) {
  const { data: job } = await sb
    .from("maintenance_requests")
    .select("id, title, partner_id, charge_to, vendor_notes, vendor_price, partner_pay, partner_hst, actual_cost, statement_period, unit:units(label, property_id, property:properties(address))")
    .eq("id", id)
    .maybeSingle();
  if (!job || job.partner_id !== partner.id) return { error: "That job wasn't found." };
  const oldPay = Number(job.partner_pay ?? job.vendor_price ?? 0);
  const payChanged = Math.round(oldPay * 100) !== Math.round(price * 100);
  const notesChanged = (job.vendor_notes || "") !== notes;
  if (!payChanged && !notesChanged) return { ok: true };

  let landlord = "No change to the landlord's charge.";
  let newCost = null;
  if (payChanged) {
    const standard = job.charge_to === "owner" && Math.round(Number(job.actual_cost || 0) * 100) === Math.round(billedFor(oldPay, job.charge_to, job.partner_hst !== false) * 100);
    let paidOut = false;
    if (job.statement_period && job.unit?.property_id) {
      const [{ data: t }, { data: po }] = await Promise.all([
        sb.from("owner_statement_totals").select("to_pay").eq("property_id", job.unit.property_id).eq("period", job.statement_period).maybeSingle(),
        sb.from("owner_payouts").select("id").eq("property_id", job.unit.property_id).eq("period", job.statement_period).limit(1),
      ]);
      paidOut = (po || []).length > 0 && Number(t?.to_pay || 0) <= 0.005;
    }
    if (job.charge_to === "irep") landlord = "IRep pays for this job, so there's no landlord charge to change.";
    else if (job.charge_to !== "owner") landlord = "The landlord was billed separately (invoice): check the invoice.";
    else if (!standard) landlord = `The landlord's charge (${money(job.actual_cost || 0)}) was set by staff, so it wasn't changed. Check it.`;
    else if (paidOut) landlord = `That statement month is already paid out, so the landlord's charge (${money(job.actual_cost || 0)}) wasn't changed. Adjust it on the next statement if needed.`;
    else newCost = billedFor(price, job.charge_to, job.partner_hst !== false);
  }

  const base = { vendor_notes: notes, ...(payChanged ? { vendor_price: price, partner_pay: price } : {}) };
  let { error } = await sb.from("maintenance_requests").update(newCost != null ? { ...base, actual_cost: newCost } : base).eq("id", id);
  if (error && newCost != null) {
    // The statement month is locked: change his pay only.
    ({ error } = await sb.from("maintenance_requests").update(base).eq("id", id));
    landlord = `The landlord's statement month is locked, so their charge (${money(job.actual_cost || 0)}) wasn't changed. Adjust it if needed.`;
    newCost = null;
  }
  if (error) return { error: /locked/i.test(error.message || "") ? "That month is locked, so it can't be changed. Ask Rosie." : "That didn't save. Try again." };
  if (newCost != null) landlord = `The landlord's charge changed from ${money(job.actual_cost || 0)} to ${money(newCost)}.`;

  await staffAlert({
    subject: `${partner.name || "Chuck"} changed a finished job: ${job.title}`,
    heading: "Finished Job Changed",
    intro: `${partner.name || "A partner"} changed a job IRep had already completed.`,
    rows: [
      ["Job", job.title],
      ["Where", placeOf(job)],
      ...(payChanged ? [["His pay (before HST)", `${money(oldPay)} → ${price > 0 ? money(price) : "No charge"}`]] : []),
      ...(notesChanged ? [["What he did", notes]] : []),
      ["Landlord", landlord],
    ],
    link: { href: `https://ireppm.ca/admin/maintenance/${id}`, label: "Open the request" },
  });
  return { ok: true, landlord };
}
