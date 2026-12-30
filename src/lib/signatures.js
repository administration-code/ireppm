import { getBrowserClient } from "@/lib/supabase";
import { N4_KINDS, allocateRentLedger } from "@/lib/rent-allocation";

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
  PAD: "PAD (pre-authorized debit)",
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

// N4 "Rent Owing" rows from the rent ledger, using the same oldest-first allocation as the ledger's
// "Owing" line (allocateRentLedger). Only rent (and rent arrears carried over as an opening balance) can be
// claimed; fees and other charges are reported as excluded. Up to 3 rows (the form's limit); earlier
// months are combined into the first row.
// Returns { rows, n4Owing, ledgerOwing, excluded } (dollars).
export async function n4RentPeriods(tenancyId) {
  const sb = getBrowserClient();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const [{ data: charges }, { data: pays }, { data: refunds }] = await Promise.all([
    sb.from("rent_charges").select("period, amount, kind, description").eq("tenancy_id", tenancyId),
    sb.from("payments").select("amount, kind, status").eq("tenancy_id", tenancyId).eq("status", "matched").eq("kind", "rent"),
    sb.from("refunds").select("amount, reason, rent_period").eq("tenancy_id", tenancyId).eq("recipient", "tenant").in("reason", ["overpaid", "rent"]),
  ]);
  const alloc = allocateRentLedger(charges || [], pays || [], refunds || [], { asOf: today });
  const rows = [];
  let excluded = 0;
  for (const x of alloc) {
    if (x.left <= 0) continue;
    if (!N4_KINDS.has(x.charge.kind)) {
      excluded += x.left;
      continue;
    }
    const end = new Date(`${x.charge.period}T12:00:00`);
    end.setMonth(end.getMonth() + 1);
    end.setDate(0);
    const to = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
    rows.push({ from: x.charge.period, to, charged: x.due, paid: x.paid, owing: x.left });
  }
  while (rows.length > 3) {
    const [a, b, ...rest] = rows;
    rows.splice(0, rows.length, { from: a.from, to: b.to, charged: a.charged + b.charged, paid: a.paid + b.paid, owing: a.owing + b.owing }, ...rest);
  }
  const dollars = (n) => Math.round(n) / 100;
  const n4Owing = rows.reduce((s, r) => s + r.owing, 0);
  return {
    rows: rows.map((r) => ({ from: r.from, to: r.to, charged: String(dollars(r.charged)), paid: String(dollars(r.paid)), owing: String(dollars(r.owing)) })),
    n4Owing: dollars(n4Owing),
    ledgerOwing: dollars(n4Owing + excluded),
    excluded: dollars(excluded),
  };
}
