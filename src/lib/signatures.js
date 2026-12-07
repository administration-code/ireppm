import { getBrowserClient } from "@/lib/supabase";

export const SIG_STATUS = {
  draft: "Draft",
  sent: "Sent",
  delivered: "Viewed",
  completed: "Signed",
  declined: "Declined",
  voided: "Voided",
  error: "Error",
};

export const SIG_KIND = {
  lease: "Lease",
  pm_contract: "Management contract",
  N1: "N1",
  N4: "N4",
  N5: "N5",
  N9: "N9",
  N11: "N11",
  certificate_of_service: "Certificate of Service",
  other: "Consent forms and uploads",
};

// Label for a request: uploaded documents are stored as kind "other".
export const kindLabel = (r) =>
  r?.kind === "other" ? (r?.terms?.type === "upload" ? "Uploaded document" : r?.terms?.type === "draft" ? "Written document" : "Consent form") : SIG_KIND[r?.kind] || r?.kind || "";

export const AWAITING = ["draft", "sent", "delivered"];

export const SIG_FILTERS = [
  { key: "awaiting", label: "Awaiting signature", statuses: AWAITING },
  { key: "completed", label: "Signed", statuses: ["completed"] },
  { key: "closed", label: "Declined/Voided", statuses: ["declined", "voided"] },
  { key: "errors", label: "Errors", statuses: ["error"] },
];

export const SIG_LIST_SELECT =
  "id, kind, title, status, envelope_id, recipients, terms, sent_at, completed_at, created_at, tenancy_id, property_id, application_id, unit_id, notice_id";

export function statusTone(status) {
  if (status === "completed") return "ok";
  if (status === "declined" || status === "voided" || status === "error") return "bad";
  return "wait";
}

// Who still has to act: names of signers who haven't completed.
export function outTo(row) {
  const list = Array.isArray(row.recipients) ? row.recipients : [];
  const pending = list.filter((r) => r.status !== "completed" && r.type !== "cc");
  const names = (pending.length ? pending : list).map((r) => r.name).filter(Boolean);
  return [...new Set(names)].join(", ");
}

// Who a document is waiting on: the signers whose turn it is now (and whether they've opened it),
// and the ones who sign after them. Copies (cc) and people who've signed are left out.
const isCopy = (r) => r.type === "cc" || r.type === "carboncopy" || /^administration$/i.test(r.role || "");
export function waitingFor(row) {
  const list = (Array.isArray(row?.recipients) ? row.recipients : []).filter((r) => !isCopy(r));
  const pending = list.filter((r) => !["completed", "signed", "declined"].includes(r.status));
  if (!pending.length) return { now: [], later: [] };
  const turn = Math.min(...pending.map((r) => Number(r.routing_order) || 1));
  return {
    now: pending.filter((r) => (Number(r.routing_order) || 1) === turn).map((r) => ({ name: r.name, opened: r.status === "delivered" || Boolean(r.delivered_at) })),
    later: [...new Set(pending.filter((r) => (Number(r.routing_order) || 1) > turn).map((r) => r.name))],
  };
}

async function token() {
  const { data } = await getBrowserClient().auth.getSession();
  return data?.session?.access_token || "";
}

export async function docusignApi(path, { method = "POST", body } = {}) {
  const res = await fetch(`/api/docusign${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error || "Something went wrong. Try again.");
    err.id = json.id;
    err.consentRequired = json.consentRequired;
    throw err;
  }
  return json;
}

// Opens a blank tab synchronously (so pop-up blockers allow it), then points it at the URL once we have it.
export async function openInTab(getUrl) {
  const tab = window.open("", "_blank");
  try {
    const url = await getUrl();
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    throw err;
  }
}

export const shortDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "";

export const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

export function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  return Math.round((new Date(`${toIso}T12:00:00`) - new Date(`${fromIso}T12:00:00`)) / 86400000);
}

// DocuSign's automatic reminders (2 days after sending, then every 2 days, set by the site on every
// envelope out for signature). DocuSign doesn't report these back, so the dates are worked out from
// the schedule: the last one that should have gone out, and the next one.
export function autoReminder(r, now = Date.now()) {
  if (!["sent", "delivered"].includes(r?.status) || !r.envelope_id || !r.sent_at || !r.terms?.auto_reminders) return null;
  const [after, every] = String(r.terms.auto_reminders).split("/").map(Number);
  if (!after || !every) return null;
  const DAY = 86400000;
  const first = new Date(r.sent_at).getTime() + after * DAY;
  if (now < first) return { last: null, next: new Date(first).toISOString(), every };
  const n = Math.floor((now - first) / (every * DAY));
  const last = first + n * every * DAY;
  return { last: new Date(last).toISOString(), next: new Date(last + every * DAY).toISOString(), every };
}

// N4 "Rent Owing" rows from the rent ledger: RENT charges only (an N4 can only claim rent, so
// utilities, deposits, fees and other charges are left out). Matched rent payments pay the oldest
// month first. Up to 3 rows (the form's limit); earlier months are combined into the first row.
export async function n4RentPeriods(tenancyId) {
  const sb = getBrowserClient();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const [{ data: charges }, { data: pays }, { data: refunds }] = await Promise.all([
    sb.from("rent_charges").select("period, amount").eq("tenancy_id", tenancyId).eq("kind", "rent").lte("period", today).order("period"),
    sb.from("payments").select("amount").eq("tenancy_id", tenancyId).eq("status", "matched").eq("kind", "rent"),
    sb.from("refunds").select("amount, reason, rent_period").eq("tenancy_id", tenancyId).eq("recipient", "tenant").in("reason", ["overpaid", "rent"]),
  ]);
  const c = (v) => Math.round(Number(v || 0) * 100);
  const refundFor = (period) => (refunds || []).filter((r) => r.reason === "rent" && r.rent_period === period).reduce((s, r) => s + c(r.amount), 0);
  let pool = (pays || []).reduce((s, p) => s + c(p.amount), 0) - (refunds || []).reduce((s, r) => s + c(r.amount), 0);
  const rows = [];
  for (const ch of charges || []) {
    const due = c(ch.amount) - refundFor(ch.period);
    const paid = Math.max(0, Math.min(pool, due));
    pool -= paid;
    if (due - paid > 0) {
      const end = new Date(`${ch.period}T12:00:00`);
      end.setMonth(end.getMonth() + 1);
      end.setDate(0);
      rows.push({ from: ch.period, to: end.toISOString().slice(0, 10), charged: due, paid, owing: due - paid });
    }
  }
  while (rows.length > 3) {
    const [a, b, ...rest] = rows;
    rows.splice(0, rows.length, { from: a.from, to: b.to, charged: a.charged + b.charged, paid: a.paid + b.paid, owing: a.owing + b.owing }, ...rest);
  }
  const money = (n) => String(Math.round(n) / 100);
  return rows.map((r) => ({ from: r.from, to: r.to, charged: money(r.charged), paid: money(r.paid), owing: money(r.owing) }));
}
