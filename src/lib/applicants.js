// Applicants added by staff (approved off-site, before a tenancy exists). Shared by the client and server.

export const APPLICANT_STATUS = {
  approved: "Approved",
  lease_out: "Lease out",
  lease_signed: "Lease signed",
  withdrawn: "Withdrawn",
  converted: "Converted to tenancy",
};
// Statuses staff pick by hand (Converted is set by Convert to Tenancy).
export const MANUAL_STATUSES = ["approved", "lease_out", "lease_signed", "withdrawn"];
export const OPEN_STATUSES = ["approved", "lease_out", "lease_signed"];
export const APPLICANT_SOURCE = { website: "Website", referral: "Referral", landlord: "Landlord-sourced" };
// Withdrawn applicants' documents are deleted by the daily privacy clean-up after this many days.
export const WITHDRAWN_DOC_DAYS = 30;

export const APPLICANT_COLS =
  "id, unit_id, people, rent, last_month_deposit, key_deposit, move_in_date, status, guarantor_name, guarantor_email, notes, source, application_id, first_received_on, lmr_received_on, documents, tenancy_id, converted_at, withdrawn_at, docs_deleted_at, created_at, updated_at";

export const peopleOf = (a) => (Array.isArray(a?.people) ? a.people : []).filter((p) => p && (p.full_name || p.email));
export const applicantNames = (a) => {
  const list = peopleOf(a).map((p) => String(p.full_name || "").trim()).filter(Boolean);
  if (list.length < 2) return list[0] || "Applicant";
  // "Norbert & Lydia Omoijuanfo" when they share a last name.
  const last = list.map((n) => n.split(/\s+/).slice(-1)[0]);
  if (list.length === 2 && last[0] === last[1] && list[0].split(/\s+/).length > 1)
    return `${list[0].split(/\s+/).slice(0, -1).join(" ")} & ${list[1]}`;
  return list.length === 2 ? list.join(" & ") : `${list.slice(0, -1).join(", ")} & ${list[list.length - 1]}`;
};
export const applicantEmails = (a) => [
  ...peopleOf(a).map((p) => String(p.email || "").trim().toLowerCase()).filter(Boolean),
  ...(a?.guarantor_email ? [String(a.guarantor_email).trim().toLowerCase()] : []),
];

export const shortDay = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "");

// Unit pill text while an applicant is pending.
export const pendingLabel = (a) => `Applicant pending${a?.move_in_date ? ` (move-in ${shortDay(a.move_in_date)})` : ""}`;

// The lease linked to an applicant: the newest one that isn't voided or declined.
export function currentLease(leases) {
  const live = (leases || []).filter((l) => !["voided", "declined"].includes(l.status));
  return live.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)))[0] || null;
}

// Who still has to sign (by role and name).
export function waitingOn(lease) {
  return (Array.isArray(lease?.recipients) ? lease.recipients : [])
    .filter((r) => !["completed", "signed"].includes(String(r.status || "").toLowerCase()))
    .filter((r) => !/^administration$/i.test(r.role || ""))
    .map((r) => (r.role && !/^tenant/i.test(r.role) ? `${String(r.role).toLowerCase()} ${r.name || ""}`.trim() : r.name || r.role))
    .filter(Boolean);
}

// What's still needed before Convert to Tenancy.
export function convertBlockers(a, lease) {
  const out = [];
  if (!OPEN_STATUSES.includes(a.status)) return [`It's ${APPLICANT_STATUS[a.status]?.toLowerCase() || a.status}.`];
  if (lease) {
    if (lease.status !== "completed") {
      const w = waitingOn(lease);
      out.push(`The lease isn't fully signed yet${w.length ? ` (waiting on ${w.join(", ")})` : ""}.`);
    }
  } else if (a.status !== "lease_signed") out.push("No signed lease: send one, link it, or set the status to Lease signed if it was signed outside the portal.");
  if (!a.first_received_on) out.push("First month's rent not received yet.");
  if (Number(a.last_month_deposit || 0) > 0 && !a.lmr_received_on) out.push("Last month's rent not received yet.");
  if (!peopleOf(a).length) out.push("Add the applicants' names.");
  if (!a.move_in_date) out.push("Add the move-in date.");
  return out;
}

// File names that look like ID, licences, SIN or pay documents are refused.
const NOT_ALLOWED = /(licen[cs]e|driver|passport|\bid\b|[_\- ]id[_\-. ]|photo.?id|health.?card|ohip|\bsin\b|social.?insurance|pr.?card|permanent.?resident|citizenship|birth.?cert|pay.?stub|pay.?slip|paystub|payslip|t4|void.?cheque|bank.?statement|credit.?report)/i;
export const refusedFile = (name) => NOT_ALLOWED.test(` ${String(name || "")} `);
// SIN-, licence- and account-shaped numbers in notes.
export const looksLikeIdNumber = (text) =>
  /\b\d{3}[- ]?\d{3}[- ]?\d{3}\b|\b[A-Z]\d{4}[- ]?\d{5}[- ]?\d{5}\b|\b(?:\d[ -]?){13,19}\b/i.test(String(text || ""));
