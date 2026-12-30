import "server-only";
import { olderThanBusinessDays } from "@/lib/comms";
import { emailEligibility } from "@/lib/serve-notice";
import { lateApplications } from "@/lib/application-turnaround";
import { lawnSnowBoard } from "@/lib/lawn-snow";
import { inspectionsDue, managedOf, needsInspection } from "@/lib/inspection-due";
import { applicantNames, currentLease, waitingOn } from "@/lib/applicants";
import { RENEWAL_REVIEW_DAYS, termLabel } from "@/lib/agreements";

// The start-of-day list: short plain lines, one page, for staff and the AI assistant.
const T = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};
const md = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "");
const $ = (v) => `$${Math.round(Number(v || 0)).toLocaleString("en-CA")}`;
const days = (from, to) => Math.max(0, Math.round((Date.parse(to) - Date.parse(String(from).slice(0, 10))) / 86400000));
const place = (u) => [u?.property?.address, u?.label && !/^whole/i.test(u.label) ? u.label : ""].filter(Boolean).join(" ");
const names = (t) =>
  (t?.tenancy_tenants || [])
    .slice()
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
    .map((p) => p.full_name)
    .filter(Boolean)
    .join(" & ");
const MAX = 12;
const cap = (lines, more) => (lines.length > MAX ? [...lines.slice(0, MAX), `…and ${lines.length - MAX} more (${more})`] : lines);

export async function buildToday(sb) {
  const today = T();
  const in14 = addDays(today, 14);
  const in7 = addDays(today, 7);
  const sections = [];

  // 1. Arrears: the same numbers as the Rent page (total balance owing, and what's left of this
  // month's rent), one line per tenancy with the last payment, N4 and payment-plan status.
  const period = `${today.slice(0, 7)}-01`;
  const [{ data: bals }, { data: month }] = await Promise.all([
    sb.from("tenancy_balances").select("tenancy_id, balance, last_paid_on").gt("balance", 0.005),
    // Rent due on the 1st isn't arrears until the 2nd.
    period < today
      ? sb.from("rent_collection").select("tenancy_id, outstanding, last_paid_on").eq("period", period).gt("outstanding", 0.005)
      : { data: [] },
  ]);
  const balOf = new Map((bals || []).map((b) => [b.tenancy_id, b]));
  const monthOf = new Map((month || []).map((m) => [m.tenancy_id, m]));
  const arrearsIds = [...new Set([...balOf.keys(), ...monthOf.keys()])];
  const { data: arrTen } = arrearsIds.length
    ? await sb
        .from("tenancies")
        .select("id, status, collects_rent, notes, unit:units(label, property:properties(address, archived, is_practice)), tenancy_tenants(full_name, is_primary)")
        .in("id", arrearsIds)
    : { data: [] };
  const owing = (arrTen || [])
    .filter((t) => t.collects_rent !== false && ["active", "notice", "ended"].includes(t.status) && !t.unit?.property?.archived && !t.unit?.property?.is_practice)
    .map((t) => ({ tenancy_id: t.id, tenancy: t, balance: Number(balOf.get(t.id)?.balance || 0), monthOwing: Number(monthOf.get(t.id)?.outstanding || 0), lastPaid: balOf.get(t.id)?.last_paid_on || monthOf.get(t.id)?.last_paid_on || null }))
    .filter((r) => r.balance > 0.5 || r.monthOwing > 0.5)
    .sort((x, y) => Math.max(y.balance, y.monthOwing) - Math.max(x.balance, x.monthOwing));
  const ids = owing.map((b) => b.tenancy_id);
  const [{ data: n4s }, { data: n4drafts }] = await Promise.all([
    ids.length ? sb.from("notices").select("tenancy_id, served_on, effective_date, status, notes").eq("form", "N4").in("tenancy_id", ids).order("served_on", { ascending: false }) : { data: [] },
    ids.length ? sb.from("signature_requests").select("tenancy_id, status, notice_id").eq("kind", "N4").in("tenancy_id", ids).in("status", ["draft", "sent", "delivered", "completed"]) : { data: [] },
  ]);
  // FrontLobby reports (credit reporting / collections). Before 0105 there's no kind or status.
  let { data: fl, error: flErr } = await sb.from("rent_reports").select("tenancy_id, reported_at, kind, status").order("reported_at", { ascending: false });
  if (flErr) ({ data: fl } = await sb.from("rent_reports").select("tenancy_id, reported_at").order("reported_at", { ascending: false }));
  const flOf = new Map();
  for (const r of fl || []) if (!flOf.has(r.tenancy_id)) flOf.set(r.tenancy_id, r);
  const flText = (id) => {
    const r = flOf.get(id);
    if (!r || ["removed", "paid"].includes(r.status)) return "";
    return `${r.kind === "collections" ? "In collections" : "Reported"} to FrontLobby ${md(String(r.reported_at).slice(0, 10))}${r.status === "payment_plan" ? " (payment plan)" : ""}`;
  };
  const lastN4 = new Map();
  for (const n of n4s || []) if (!lastN4.has(n.tenancy_id)) lastN4.set(n.tenancy_id, n);
  const n4State = new Map();
  for (const sr of n4drafts || []) {
    const label = sr.status === "completed" ? (sr.notice_id ? "" : "N4 signed, not served yet") : sr.status === "draft" ? "N4 draft" : "N4 out for signature";
    if (label && !n4State.has(sr.tenancy_id)) n4State.set(sr.tenancy_id, label);
  }
  // Payment plans are written in the tenancy's notes ("PAYMENT PLAN …").
  const planOf = (t) => {
    const m = String(t?.notes || "").match(/payment plan[^\n]*/i);
    if (!m) return "";
    const text = m[0].replace(/^payment plan\s*[:\-–]?\s*/i, "").trim();
    return `Plan: ${text.length > 110 ? `${text.slice(0, 107)}…` : text}`;
  };
  const n4Text = (id) => {
    const n = lastN4.get(id);
    if (n) {
      const conf = /not confirmed/i.test(n.notes || "") ? " (date not confirmed)" : "";
      return n.status === "resolved" ? `N4 resolved` : `N4 served ${md(n.served_on)}${conf}${n.effective_date ? `, ends ${md(n.effective_date)}` : ""}`;
    }
    return n4State.get(id) || "no N4";
  };
  sections.push({
    title: `Arrears (${owing.length})`,
    lines: cap(
      owing.map((b) =>
        [
          `${names(b.tenancy)}, ${place(b.tenancy?.unit)}${b.tenancy?.status === "ended" ? " (moved out)" : ""}: ${$(b.balance > 0.5 ? b.balance : b.monthOwing)} owing${b.monthOwing > 0.5 && Math.round(b.monthOwing) !== Math.round(b.balance) ? ` (${$(b.monthOwing)} of ${md(period).split(" ")[0]})` : ""}`,
          `last paid ${b.lastPaid ? md(b.lastPaid) : "never"}`,
          n4Text(b.tenancy_id),
          planOf(b.tenancy),
          flText(b.tenancy_id),
        ]
          .filter(Boolean)
          .join(" · ")
      ),
      "Rent page"
    ),
  });

  // 1b. Reported to FrontLobby but now paid up: update FrontLobby, then mark it Paid on the Rent page.
  const owingIds = new Set(owing.map((b) => b.tenancy_id));
  const flCand = [...flOf.values()].filter((r) => r.tenancy_id && !["paid", "removed"].includes(r.status || "reported") && !owingIds.has(r.tenancy_id));
  // Only tenancies whose rent the portal tracks (charges on file) can be called paid up.
  const { data: flBal } = flCand.length
    ? await sb.from("tenancy_balances").select("tenancy_id, charged").in("tenancy_id", flCand.map((r) => r.tenancy_id))
    : { data: [] };
  const flTracked = new Set((flBal || []).filter((b) => Number(b.charged || 0) > 0).map((b) => b.tenancy_id));
  const flPaid = flCand.filter((r) => flTracked.has(r.tenancy_id));
  if (flPaid.length) {
    const { data: flTen } = await sb
      .from("tenancies")
      .select("id, unit:units(label, property:properties(address)), tenancy_tenants(full_name, is_primary)")
      .in("id", flPaid.map((r) => r.tenancy_id));
    const tOf = new Map((flTen || []).map((t) => [t.id, t]));
    sections.push({
      title: `FrontLobby: paid up, update FrontLobby (${flPaid.length})`,
      lines: cap(
        flPaid.map((r) => {
          const t = tOf.get(r.tenancy_id);
          return `${names(t)}, ${place(t?.unit)}: nothing owing now. ${r.kind === "collections" ? "Collections" : "Late payment"} reported ${md(String(r.reported_at).slice(0, 10))}. Update FrontLobby, then tap Paid on the Rent page.`;
        }),
        "Rent page"
      ),
    });
  }

  // 2. Documents awaiting signature
  let { data: sigs, error: sigErr } = await sb.from("signature_requests").select("title, recipients, sent_at, applicant_id").in("status", ["sent", "delivered"]).order("sent_at");
  if (sigErr) ({ data: sigs } = await sb.from("signature_requests").select("title, recipients, sent_at").in("status", ["sent", "delivered"]).order("sent_at"));
  // Applicants added by staff (0128): name them on their lease line, and flag move-ins coming up.
  const { data: apps, error: appErr } = await sb
    .from("applicants")
    .select("id, people, move_in_date, status, rent, last_month_deposit, first_received_on, lmr_received_on, unit:units(label, property:properties(address))")
    .in("status", ["approved", "lease_out", "lease_signed"]);
  const appList = appErr ? [] : apps || [];
  const appName = (a) => applicantNames(a);
  sections.push({
    title: `Awaiting signature (${(sigs || []).length})`,
    lines: cap(
      (sigs || []).map((s) => {
        const waiting = (s.recipients || []).filter((r) => !["completed", "signed"].includes(String(r.status || "").toLowerCase())).map((r) => r.name).filter(Boolean);
        const ap = s.applicant_id ? appList.find((a) => a.id === s.applicant_id) : null;
        return `${s.title}${ap ? ` (applicant ${appName(ap)})` : ""}: ${waiting.join(", ") || "signers"}, ${days(s.sent_at || today, today)}d`;
      }),
      "Signatures"
    ),
  });

  // 2a. Applicants moving in within 14 days without a signed lease or without first and last.
  if (appList.length) {
    const ids = appList.map((a) => a.id);
    const { data: leases } = await sb.from("signature_requests").select("applicant_id, status, recipients, created_at").eq("kind", "lease").in("applicant_id", ids);
    const lines = [];
    const ready = [];
    for (const a of appList) {
      const lease = currentLease((leases || []).filter((l) => l.applicant_id === a.id));
      const signed = lease ? lease.status === "completed" : a.status === "lease_signed";
      const firstIn = Boolean(a.first_received_on);
      const lastIn = Number(a.last_month_deposit || 0) <= 0 || Boolean(a.lmr_received_on);
      const where = place(a.unit);
      if (signed && firstIn && lastIn) {
        ready.push(`${appName(a)}, ${where}: lease signed and first and last in. Convert to Tenancy${a.move_in_date ? ` (move-in ${md(a.move_in_date)})` : ""}.`);
        continue;
      }
      if (!a.move_in_date || a.move_in_date > in14) continue;
      const missing = [
        !signed ? (lease ? `lease not fully signed (waiting on ${waitingOn(lease).join(", ") || "signers"})` : "no lease sent") : "",
        !firstIn ? "first month not received" : "",
        !lastIn ? "last month's rent not received" : "",
      ].filter(Boolean);
      const d = days(today, a.move_in_date);
      lines.push(`${appName(a)}, ${where}: move-in ${md(a.move_in_date)} (${a.move_in_date < today ? "date passed" : `${d}d`}), ${missing.join("; ")}`);
    }
    if (lines.length) sections.push({ title: `Applicants moving in soon (${lines.length})`, lines: cap(lines, "Applications"), href: "/admin/requests?tab=applications" });
    if (ready.length) sections.push({ title: `Applicants ready to convert (${ready.length})`, lines: cap(ready, "Applications"), href: "/admin/requests?tab=applications" });
  }

  // 2b. Maintenance visits in the next 3 days that need a 24-hour entry notice, and whether it's been given.
  {
    const in3 = addDays(today, 3);
    let { data: visits, error: vErr } = await sb
      .from("maintenance_requests")
      .select("title, scheduled_for, entry_window_end, entry_notice_served_at, entry_notice_to, urgency, permission_to_enter, status, unit:units(label, property:properties(address))")
      .gte("scheduled_for", `${today}T00:00:00-05:00`)
      .lt("scheduled_for", `${in3}T00:00:00-05:00`)
      .not("status", "in", "(completed,cancelled)")
      .order("scheduled_for");
    if (vErr) visits = [];
    const lines = (visits || [])
      .filter((v) => v.unit?.label !== "Whole property")
      .map((v) => {
        const at = new Date(v.scheduled_for).toLocaleString("en-CA", { timeZone: "America/Toronto", weekday: "short", hour: "numeric", minute: "2-digit" });
        const notice =
          v.urgency === "emergency"
            ? "emergency"
            : v.entry_notice_served_at
              ? "notice given"
              : v.permission_to_enter
                ? "tenant said OK to enter"
                : v.entry_notice_to?.length
                  ? "emailed, printed notice still to post"
                  : "NO NOTICE YET";
        return `${at}: ${v.title}, ${place(v.unit)} (${notice})`;
      });
    if (lines.length) sections.push({ title: `Maintenance visits, next 3 days (${lines.length})`, lines: cap(lines, "Maintenance") });
  }

  // 2c. Move-ins that should have started but are still "upcoming" (the unit still has a current tenancy).
  {
    const { data: stuck } = await sb
      .from("tenancies")
      .select("id, unit_id, start_date, unit:units(label, property:properties(address, archived, is_practice)), tenancy_tenants(full_name, is_primary)")
      .eq("status", "upcoming")
      .lte("start_date", today);
    const live = (stuck || []).filter((t) => !t.unit?.property?.archived && !t.unit?.property?.is_practice);
    if (live.length) {
      const lines = [];
      for (const t of live) {
        const { data: cur } = await sb.from("tenancies").select("status, tenancy_tenants(full_name, is_primary)").eq("unit_id", t.unit_id).in("status", ["active", "notice"]).neq("id", t.id).limit(1);
        const who = cur?.[0] ? names(cur[0]) || "the current tenant" : "";
        lines.push(`${names(t)}, ${place(t.unit)}: was due to move in ${md(t.start_date)}${who ? `, but ${who} is still ${cur[0].status === "notice" ? "on notice" : "active"} there. End that tenancy (with the move-out date) and the new one starts automatically.` : ". It will start with the next daily run."}`);
      }
      sections.push({ title: `Move-ins waiting (${lines.length})`, lines: cap(lines, "Units") });
    }
  }

  // 2d. Landlord letters still in draft more than 2 days after they were prepared.
  {
    const { data: drafts } = await sb
      .from("owner_letters")
      .select("period, created_at, owner:owners(archived_at, properties(archived, is_practice))")
      .eq("status", "draft")
      .lt("created_at", new Date(Date.now() - 2 * 86400000).toISOString());
    const real = (drafts || []).filter((l) => !l.owner?.archived_at && (l.owner?.properties || []).some((p) => !p.archived && !p.is_practice));
    const byMonth = {};
    for (const l of real) byMonth[l.period] = (byMonth[l.period] || 0) + 1;
    for (const [period, n] of Object.entries(byMonth).sort())
      sections.push({ title: `Landlord letters for ${new Date(`${period.slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "long", year: "numeric" })} not sent yet (${n})`, lines: [`${n} draft letter${n === 1 ? "" : "s"}: check them on Landlord Letters, then Send All Drafts.`] });
  }

  // 3. Onboarding open
  const { data: onb } = await sb.from("lease_onboarding").select("details, needs_payprop, payprop_added, payprop_letter_sent, tenancy_id, kind").eq("status", "open");
  sections.push({
    title: `Onboarding open (${(onb || []).length})`,
    lines: cap(
      (onb || []).map((o) => {
        const d = o.details || {};
        const todo =
          o.kind === "amendment"
            ? "record amendment changes"
            : !o.tenancy_id
              ? "start the tenancy"
              : [o.needs_payprop && !o.payprop_added ? "add in PayProp" : "", o.needs_payprop && !o.payprop_letter_sent ? "send PayProp letter" : ""].filter(Boolean).join(", ") || "mark done";
        return `${[d.address, d.unit && !/^whole/i.test(d.unit) ? d.unit : ""].filter(Boolean).join(" ")}: ${todo}`;
      }),
      "Onboarding"
    ),
  });

  // 4. Maintenance: new, and open over 7 days or past the booked date
  const { data: maint } = await sb
    .from("maintenance_requests")
    .select("title, status, urgency, created_at, scheduled_for, unit:units(label, property:properties(address))")
    .not("status", "in", "(completed,cancelled)")
    .order("created_at");
  const weekAgo = addDays(today, -7);
  const mNew = (maint || []).filter((m) => m.status === "new");
  const mLate = (maint || []).filter(
    (m) => m.status !== "new" && (String(m.created_at).slice(0, 10) < weekAgo || (m.scheduled_for && String(m.scheduled_for).slice(0, 10) < today))
  );
  sections.push({
    title: `Maintenance (${mNew.length} new, ${mLate.length} overdue)`,
    lines: cap(
      [
        ...mNew.map((m) => `NEW${m.urgency === "emergency" ? " EMERGENCY" : ""}: ${m.title}, ${place(m.unit)}`),
        ...mLate.map((m) => `${m.status.replace(/_/g, " ")} ${days(m.created_at, today)}d: ${m.title}, ${place(m.unit)}`),
      ],
      "Maintenance"
    ),
  });

  // 5. Move-ins and move-outs in the next 14 days
  const [{ data: ins }, { data: outs }] = await Promise.all([
    sb.from("tenancies").select("start_date, unit:units(label, management_type, property:properties(address, archived, management_package)), tenancy_tenants(full_name, is_primary)").eq("status", "upcoming").gte("start_date", today).lte("start_date", in14).order("start_date"),
    sb.from("tenancies").select("move_out_date, unit:units(label, management_type, property:properties(address, archived, management_package)), tenancy_tenants(full_name, is_primary)").in("status", ["active", "notice"]).gte("move_out_date", today).lte("move_out_date", in14).order("move_out_date"),
  ]);
  // Archived properties never; leasing-only move-outs aren't IRep's to handle (0138).
  const leasingOnlyUnit = (u) => u?.management_type === "leasing_only" || u?.property?.management_package === "leasing_only";
  const insLive = (ins || []).filter((t) => !t.unit?.property?.archived);
  const outsLive = (outs || []).filter((t) => !t.unit?.property?.archived && !leasingOnlyUnit(t.unit));
  sections.push({
    title: "Move-ins / move-outs (14 days)",
    lines: cap(
      [...insLive.map((t) => `IN ${md(t.start_date)}: ${names(t)}, ${place(t.unit)}`), ...outsLive.map((t) => `OUT ${md(t.move_out_date)}: ${names(t)}, ${place(t.unit)}`)],
      "Properties"
    ),
  });

  // 6. Renewals and deadlines this week
  const [{ data: ends }, { data: n4ends }, { data: pm }, { data: invs }] = await Promise.all([
    sb.from("tenancies").select("end_date, renewal_choice, unit:units(label, management_type, property:properties(address, archived, management_package)), tenancy_tenants(full_name, is_primary)").in("status", ["active"]).gte("end_date", today).lte("end_date", addDays(today, 90)).is("renewal_choice", null).order("end_date"),
    sb.from("notices").select("effective_date, form, tenancy:tenancies(unit:units(label, property:properties(address)), tenancy_tenants(full_name, is_primary))").gte("effective_date", today).lte("effective_date", in7).eq("status", "served"),
    sb.from("properties").select("address, agreement_renewal").eq("archived", false).gte("agreement_renewal", today).lte("agreement_renewal", addDays(today, 30)),
    sb.from("invoices").select("invoice_no, bill_to_name, due_date").eq("status", "sent").lte("due_date", in7),
  ]);
  sections.push({
    title: "Renewals & deadlines",
    lines: cap(
      [
        ...(n4ends || []).map((n) => `${n.form} ends ${md(n.effective_date)}: ${names(n.tenancy)}, ${place(n.tenancy?.unit)}`),
        ...(ends || []).filter((t) => !t.unit?.property?.archived && !leasingOnlyUnit(t.unit)).map((t) => `Lease ends ${md(t.end_date)}, no renewal answer: ${names(t)}, ${place(t.unit)}`),
        ...(pm || []).map((p) => `PM contract renews ${md(p.agreement_renewal)}: ${p.address}`),
        ...(invs || []).map((i) => `Invoice INV-${String(i.invoice_no).padStart(5, "0")} due ${md(i.due_date)}: ${i.bill_to_name}`),
      ],
      "Dashboard"
    ),
  });

  // 6a. Agreement History (0129): the term in force ends within 60 days and no renewal is recorded yet.
  {
    const { data: terms, error: termErr } = await sb
      .from("property_agreements")
      .select("property_id, term_no, term_start, term_end, option, property:properties(address, archived, is_practice)");
    if (!termErr && terms?.length) {
      const latest = new Map();
      for (const t of terms) if (!latest.has(t.property_id) || t.term_no > latest.get(t.property_id).term_no) latest.set(t.property_id, t);
      const due = [...latest.values()]
        // From 60 days before the end until 30 days after (older ones are month to month).
        .filter((t) => t.term_end && !t.property?.archived && !t.property?.is_practice && t.term_end <= addDays(today, RENEWAL_REVIEW_DAYS) && t.term_end >= addDays(today, -30))
        .filter((t) => !t.term_start || t.term_start <= today)
        .sort((a, b) => a.term_end.localeCompare(b.term_end));
      if (due.length)
        sections.push({
          title: `Renewal review due (${due.length})`,
          lines: cap(
            due.map((t) => {
              const d = days(today, t.term_end);
              const when = t.term_end < today ? `ended ${md(t.term_end)}, no renewal recorded` : `ends ${md(t.term_end)} (${d}d)`;
              return `${t.property?.address}: ${termLabel(t.term_no)} ${when}. Offer another locked-in year at a discount, or move to standard terms.`;
            }),
            "Properties"
          ),
          href: "/admin/properties",
        });
    }
  }

  // 6a2. Auto-matched rent on a tenancy with an open N4 or L1 (0134): check before it changes the arrears.
  {
    const { data: flagged, error: flagErr } = await sb
      .from("payments")
      .select("id, amount, received_on, payer_name, tenancy:tenancies!payments_tenancy_id_fkey(unit:units(label, property:properties(address)))")
      .not("match_flag", "is", null)
      .is("match_flag_cleared_at", null)
      .eq("status", "matched")
      .order("received_on", { ascending: false })
      .limit(20);
    if (!flagErr && flagged?.length) {
      const lines = flagged.map(
        (p) =>
          `${p.payer_name || "A payment"} sent $${Number(p.amount).toFixed(2)} on ${p.received_on}, auto-matched as rent for ${p.tenancy?.unit?.property?.address || "a tenancy"}${p.tenancy?.unit?.label ? `, ${p.tenancy.unit.label}` : ""}, which has an open N4 or L1. Check it before it changes the arrears.`
      );
      sections.push({ title: `Payments to Check Against an N4 or L1 (${lines.length})`, lines: cap(lines, "Payments"), href: "/admin/rent/audit" });
    }
  }

  // 6a. Banking details from the portals waiting to be set up in PayProp (0137). Each stays until staff tap
  // "Set up in PayProp" / "PAD Set Up".
  {
    const { data: bank, error: bankErr } = await sb
      .from("banking_documents")
      .select("id, kind, submitted_at, submitted_by_name, owner:owners(id, name, properties(address, archived)), tenancy:tenancies(id, unit:units(id, label, property:properties(address, is_practice)), tenancy_tenants(full_name, is_primary))")
      .is("set_up_at", null)
      .order("submitted_at");
    if (!bankErr && (bank || []).length) {
      const rows = bank.filter((b) => !(b.kind === "pad" && b.tenancy?.unit?.property?.is_practice));
      const lines = rows.map((b) => {
        if (b.kind === "payout") {
          const props = (b.owner?.properties || []).filter((p) => !p.archived).map((p) => p.address).join("; ");
          return `Banking details received: ${b.owner?.name || "a landlord"}${props ? `, ${props}` : ""} (${md(b.submitted_at)}). Set up payouts in PayProp.`;
        }
        const t = b.tenancy;
        const who = b.submitted_by_name || (t?.tenancy_tenants || []).find((x) => x.is_primary)?.full_name || t?.tenancy_tenants?.[0]?.full_name || "a tenant";
        return `PAD form received: ${who}, ${[t?.unit?.property?.address, t?.unit?.label].filter(Boolean).join(", ")} (${md(b.submitted_at)}). Set up PAD in PayProp.`;
      });
      if (lines.length)
        sections.push({
          title: `Banking details to set up in PayProp (${lines.length})`,
          lines: cap(lines, "Owners"),
          actions: Object.fromEntries(rows.slice(0, MAX).map((b, i) => [i, { type: "banking_set_up", id: b.id, label: b.kind === "payout" ? "Set Up in PayProp" : "PAD Set Up" }])),
          urgent: Object.fromEntries(rows.slice(0, MAX).map((_, i) => [i, true])),
        });
    }
  }

  // 6b. Vacant units that can't take online applications: no live listing, or a live listing with no unit linked
  // (an application on it can't be sent to the landlord).
  {
    const [{ data: vac }, { data: live }] = await Promise.all([
      // Vacant units, and units being made ready once the turnover is marked Ready (not while still being prepared).
      sb.from("units").select("label, status, listing:listings(status), property:properties(address, archived, is_practice), turnovers(status, created_at)").in("status", ["vacant", "turnover"]),
      sb.from("listings").select("id, address, unit, units(id)").eq("status", "available"),
    ]);
    const lines = [
      ...(vac || [])
        .filter((u) => !u.property?.archived && !u.property?.is_practice && u.listing?.status !== "available")
        .filter((u) => u.status === "vacant" || [...(u.turnovers || [])].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.status === "ready")
        .map((u) => `${u.property?.address}, ${u.label} is ${u.status} but ${u.listing ? `its listing is ${u.listing.status}` : "has no listing"}, so renters can't apply online.`),
      ...(live || []).filter((l) => !l.units?.length).map((l) => `${l.address}${l.unit ? `, ${l.unit}` : ""} is listed but not linked to a unit, so its applications can't go to the landlord.`),
    ];
    if (lines.length) sections.push({ title: `Vacancies not open to applications (${lines.length})`, lines: cap(lines, "Listings"), href: "/admin/listings" });
  }

  // 7. Payments needing a match
  const [{ data: unmatched }, { data: pend }] = await Promise.all([
    sb.from("payments").select("amount, payer_name, received_on").eq("status", "unmatched").order("received_on"),
    sb.from("etransfer_pending").select("amount, payer_name").eq("status", "open"),
  ]);
  sections.push({
    title: `Payments to match (${(unmatched || []).length + (pend || []).length})`,
    lines: cap(
      [
        ...(unmatched || []).map((p) => `${$(p.amount)} from ${p.payer_name || "unknown"} (${md(p.received_on)})`),
        ...(pend || []).map((p) => `PENDING old address: ${$(p.amount)} from ${p.payer_name || "unknown"}`),
      ],
      "To Match"
    ),
  });

  // 6b. DocuSign plan usage (100 API sends per license year, renews Oct 28)
  const { docusignUsage, DOCUSIGN_WARN } = await import("@/lib/docusign-usage");
  const ds = await docusignUsage(sb).catch(() => null);
  if (ds) {
    const level = ds.used >= DOCUSIGN_WARN[1] ? "URGENT: " : ds.used >= DOCUSIGN_WARN[0] ? "WARNING: " : "";
    sections.push({
      title: `${level}DocuSign sends: ${ds.used}/${ds.limit} this license year`,
      lines: [
        `Since ${md(ds.start)} (renews Oct 28). ${Math.max(0, ds.limit - ds.used)} left.${ds.used >= DOCUSIGN_WARN[0] ? " Send only what's needed, and check the plan with DocuSign before it runs out." : ""}`,
      ],
    });
  }

  // 7a. N4s whose arrears are paid but whose Certificate of Service is still open
  const { paidN4Lines } = await import("@/lib/n4-paid");
  const paidLines = await paidN4Lines(sb).catch(() => []);
  if (paidLines.length) sections.push({ title: `N4s paid: void the Certificate of Service (${paidLines.length})`, lines: cap(paidLines, "Signatures") });

  // 7b. e-Transfers sent to the old address (ireppm@ireprealty.com) in the last 14 days
  const { oldAddressToday } = await import("@/lib/etransfer-reminders");
  const oldPaid = await oldAddressToday(sb).catch(() => []);
  sections.push({ title: `Paid to old address (${oldPaid.length})`, lines: cap(oldPaid, "To Match") });

  // 8. Tasks: open, and waiting on others
  const { data: tasks } = await sb.from("staff_tasks").select("title, status, waiting_on, waiting_since, due_date").in("status", ["open", "waiting"]).order("created_at");
  const waiting = (tasks || []).filter((t) => t.status === "waiting");
  const open = (tasks || []).filter((t) => t.status === "open");
  sections.push({
    title: `Tasks (${open.length} open, ${waiting.length} waiting)`,
    lines: cap(
      [
        ...open.map((t) => `${t.title}${t.due_date ? ` (due ${md(t.due_date)})` : ""}`),
        ...waiting.map((t) => `WAITING on ${t.waiting_on} since ${md(t.waiting_since)} (${days(t.waiting_since || today, today)}d): ${t.title}`),
      ],
      "Tasks"
    ),
  });

  // 9. Tenant and landlord emails with no reply after 1 business day
  const { data: inbox } = await sb
    .from("inbound_emails")
    .select("subject, received_at, party_kind, party_name, from_email, category, unit:units(label, property:properties(address))")
    .eq("direction", "in")
    .eq("status", "new")
    .is("answered_at", null)
    .in("party_kind", ["tenant", "landlord"])
    .order("received_at")
    .limit(200);
  const unanswered = (inbox || []).filter((e) => olderThanBusinessDays(e.received_at, 1));
  sections.push({
    title: `Unanswered emails, over 1 business day (${unanswered.length})`,
    lines: cap(
      unanswered.map(
        (e) => `${e.party_kind === "landlord" ? "Landlord" : "Tenant"} ${e.party_name || e.from_email}${e.unit ? ` (${place(e.unit)})` : ""}, ${md(e.received_at)}: ${e.subject || "(no subject)"}`
      ),
      "Inbox"
    ),
  });

  // 9a. Applications past the 2-business-day decision target, with what's holding each up
  const lateApps = await lateApplications(sb).catch(() => []);
  if (lateApps.length)
    sections.push({
      title: `Applications over 2 business days (${lateApps.length})`,
      lines: cap(lateApps.map((a) => `${a.applicant_name || "Applicant"}, ${a.place}: ${a.businessDays} business days, ${a.step}`), "Requests → Applications"),
    });

  // 9a2. Inspections (twice a year) overdue or never done, at managed properties
  const { data: allProps } = await sb.from("properties").select("id, address").eq("is_practice", false);
  const insp = await managedOf(sb, allProps || []).then((p) => inspectionsDue(sb, p)).catch(() => []);
  const openInsp = insp.filter(needsInspection);
  if (openInsp.length)
    sections.push({
      title: `Inspections not done for the season (${openInsp.length}, ${openInsp[0].season}, due by ${md(openInsp[0].due)})`,
      lines: cap(
        openInsp.map((x) => `${x.address}: ${x.state === "overdue" ? "MISSED last season" : x.visit ? `scheduled ${md(x.visit.at)}` : "not scheduled"}${x.last ? `, last ${md(x.last)}` : ""}`),
        "Inspection Reports"
      ),
    });

  // 9a3. Lawn and snow: included lawns past 40 days, and landlord requests not done
  const ls = await managedOf(sb, allProps || []).then((p) => lawnSnowBoard(sb, p)).catch(() => ({ included: [], alaCarte: [] }));
  const lawnLate = ls.included.filter((r) => r.lawnDue?.overdue);
  const lsAsks = ls.alaCarte.flatMap((r) => (r.requests || []).map((q) => `${r.address}: landlord asked for ${q.kind === "lawn" ? "a lawn cut" : "snow clearing"} ${md(q.on)}`));
  if (lawnLate.length || lsAsks.length)
    sections.push({
      title: `Lawn and snow (${lawnLate.length + lsAsks.length})`,
      lines: cap([...lawnLate.map((r) => `${r.address}: lawn cut overdue (due ${md(r.lawnDue.due)}, every 40 days)`), ...lsAsks], "Lawn and Snow Visits"),
    });

  // 9b. Cash Chuck logged but hasn't deposited after 3 days (table from 0084; skipped until it exists)
  const { data: held, error: heldErr } = await sb.from("cash_collections").select("amount, collected_on, tenancy:tenancies(tenancy_tenants(full_name, is_primary))").eq("status", "held").order("collected_on");
  const late = heldErr ? [] : (held || []).filter((c) => days(c.collected_on, today) > 3);
  if (late.length)
    sections.push({
      title: `Cash Chuck hasn't deposited, over 3 days (${late.length})`,
      lines: cap(late.map((c) => `$${Number(c.amount).toFixed(2)} from ${(c.tenancy?.tenancy_tenants || []).find((t) => t.is_primary)?.full_name || c.tenancy?.tenancy_tenants?.[0]?.full_name || "a tenant"}, got ${md(c.collected_on)}`), "Cash from Chuck"),
    });

  // 9c. Notices Chuck hasn't delivered within 2 days of the landlord signing, and certificates he hasn't signed
  const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
  const [{ data: unserved }, { data: unsignedCerts }] = await Promise.all([
    sb.from("signature_requests").select("id, kind, title, completed_at, tenancy_id").in("kind", ["N1", "N4", "N5"]).eq("status", "completed").is("notice_id", null).lt("completed_at", twoDaysAgo).gte("completed_at", new Date(Date.now() - 120 * 86400000).toISOString()).order("completed_at"),
    sb.from("signature_requests").select("title, sent_at, recipients").eq("kind", "certificate_of_service").in("status", ["sent", "delivered"]).lt("sent_at", twoDaysAgo).order("sent_at"),
  ]);
  const { data: certFor } = (unserved || []).length
    ? await sb.from("signature_requests").select("related_request_id").eq("kind", "certificate_of_service").in("status", ["sent", "delivered", "completed"]).in("related_request_id", unserved.map((r) => r.id))
    : { data: [] };
  const certDone = new Set((certFor || []).map((c) => c.related_request_id));
  const { noServiceNeeded } = await import("@/lib/serve-notice");
  const closedNotices = await noServiceNeeded(sb, (unserved || []).map((r) => r.id)).catch(() => new Set());
  const openNotices = (unserved || []).filter((r) => !certDone.has(r.id) && !closedNotices.has(r.id));
  const byEmail = await Promise.all(openNotices.map((r) => emailEligibility(sb, r.tenancy_id).then((e) => e.ok)));
  const notDelivered = openNotices.filter((r, i) => !byEmail[i]);
  const serveLines = [
    ...notDelivered.map((r) => `Not delivered yet: ${r.title} (signed ${md(r.completed_at)})`),
    ...(unsignedCerts || []).map((r) => `${/chuck/i.test(r.recipients?.[0]?.email || "") ? "Chuck" : r.recipients?.[0]?.name || "Staff"} hasn't signed: ${r.title} (sent ${md(r.sent_at)})`),
  ];
  const emailReady = openNotices.filter((r, i) => byEmail[i]);
  // "Not needed" buttons on the Today page (by line number; text and email copies ignore them).
  const notNeeded = (rows) => Object.fromEntries(rows.slice(0, MAX).map((r, i) => [i, { type: "notice_not_needed", id: r.id }]));
  if (emailReady.length)
    sections.push({
      title: `Notices to serve by email (${emailReady.length})`,
      lines: cap(emailReady.map((r) => `${r.title}: open it and click Email It to the Tenants (signed ${md(r.completed_at)})`), "Signatures"),
      actions: notNeeded(emailReady),
    });
  if (serveLines.length)
    sections.push({ title: `Notices waiting on a signature or delivery (${serveLines.length})`, lines: cap(serveLines, "Signatures"), actions: notNeeded(notDelivered) });

  // 10. Sensitive documents saved but the original still in an email or chat
  const { data: originals } = await sb.from("sensitive_documents").select("label, received_via, uploaded_at").is("original_deleted_at", null).order("uploaded_at");
  if ((originals || []).length)
    sections.push({
      title: `Delete originals of sensitive documents (${originals.length})`,
      lines: cap(originals.map((d) => `${d.label}: delete it from the ${d.received_via === "whatsapp" ? "WhatsApp chat" : d.received_via === "text" ? "text messages" : d.received_via} (saved ${md(d.uploaded_at)})`), "the applicant or tenant file"),
    });

  // 10b. Utilities past their due date (migration 0124): kept apart from rent arrears.
  {
    const { data: ut, error: uErr } = await sb.from("utility_collection").select("tenancy_id, amount, outstanding, due_on, description").gt("outstanding", 0.005).lt("due_on", today);
    if (!uErr && ut?.length) {
      const { data: uts } = await sb
        .from("tenancies")
        .select("id, unit:units(label, property:properties(address)), tenancy_tenants(full_name, is_primary)")
        .in("id", [...new Set(ut.map((u) => u.tenancy_id))]);
      const tOf = new Map((uts || []).map((t) => [t.id, t]));
      sections.push({
        title: `Utilities overdue (${ut.length})`,
        lines: cap(
          ut.map((u) => `${names(tOf.get(u.tenancy_id))}, ${place(tOf.get(u.tenancy_id)?.unit)}: ${$(u.outstanding)} utilities, due ${md(u.due_on)}${u.description ? ` (${u.description.split(",")[0]})` : ""}`),
          "Rent page, Utilities"
        ),
      });
    }
  }

  // 11. Open tenant complaints (staff only, migration 0121). Urgent ones (threats, violence, safety) go first, in red.
  {
    const { data: cs, error: cErr } = await sb
      .from("complaints")
      .select("id, received_at, category, severity, status, assignee, complainant_name, subject_kind, subject_name, unit:units!complaints_unit_id_fkey(label, property:properties(address)), subject_unit:units!complaints_subject_unit_id_fkey(label), property:properties(address), complainant:tenancies!complaints_complainant_tenancy_id_fkey(tenancy_tenants(full_name, is_primary))")
      .in("status", ["open", "in_progress", "escalated"])
      .order("received_at", { ascending: true });
    if (!cErr && cs?.length) {
      const CAT = { noise: "noise", harassment: "harassment or threats", safety: "safety", cleanliness: "cleanliness", guests: "guests", parking: "parking", smoking: "smoking", pets: "pets", damage: "damage", other: "other" };
      const WHO = { rosie: "Rosie", rishi: "Rishi", chuck: "Chuck" };
      const ST = { open: "open", in_progress: "in progress", escalated: "escalated to N5/LTB" };
      const list = cs.slice().sort((x, y) => Number(y.severity === "urgent") - Number(x.severity === "urgent"));
      const lines = list.map((c) => {
        const where = place(c.unit) || c.property?.address || "";
        const from = c.complainant_name || names(c.complainant) || "someone";
        const about = c.subject_kind === "tenant" ? c.subject_unit?.label || c.subject_name || "another tenant" : c.subject_name || c.subject_kind;
        return [
          `${c.severity === "urgent" ? "URGENT: " : ""}${CAT[c.category] || c.category} at ${where}, from ${from} about ${about}`,
          `received ${md(String(c.received_at).slice(0, 10))} (${days(c.received_at, today)}d)`,
          ST[c.status],
          c.assignee ? WHO[c.assignee] : "not assigned",
        ].join(" · ");
      });
      const urgentN = list.filter((c) => c.severity === "urgent").length;
      const sec = {
        title: `Open complaints (${cs.length}${urgentN ? `, ${urgentN} urgent` : ""})`,
        lines: cap(lines, "Complaints"),
        urgent: Object.fromEntries(list.map((c, i) => [i, c.severity === "urgent"]).filter(([i, u]) => u && i < MAX)),
        href: "/admin/complaints",
      };
      if (urgentN) sections.unshift(sec);
      else sections.push(sec);
    }
  }

  const head = `IRep Today: ${new Date(`${today}T12:00:00`).toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}`;
  const text = [head, ...sections.map((s) => [`\n${s.title}`, ...(s.lines.length ? s.lines.map((l) => `- ${l}`) : ["- none"])].join("\n"))].join("\n");
  return { date: today, head, sections, text };
}
