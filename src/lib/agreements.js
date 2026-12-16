// Management agreement terms (Agreement History). Shared by staff and landlord views.

export const AGREEMENT_OPTION = { locked: "Locked 1-year", standard: "Standard", custom: "Custom" };
export const termLabel = (n) => (Number(n) === 0 ? "Initial" : `Renewal ${n}`);
// Today flags a term this many days before it ends.
export const RENEWAL_REVIEW_DAYS = 60;

const todayISO = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

// The term in force: the latest one that has started (a backfilled term with no start counts as started).
export function termInForce(rows, today = todayISO()) {
  const started = (rows || []).filter((r) => !r.term_start || r.term_start <= today);
  return started.sort((a, b) => b.term_no - a.term_no)[0] || null;
}
// "In force", "Upcoming" or "Ended".
export function termStatus(row, rows, today = todayISO()) {
  if (row.term_start && row.term_start > today) return "upcoming";
  return termInForce(rows, today)?.id === row.id ? "in_force" : "ended";
}

export const addonsText = (addons) =>
  (Array.isArray(addons) ? addons : [])
    .map((a) => `${a.name || a.key}${a.price != null && a.price !== "" ? ` $${Number(a.price).toLocaleString("en-CA", { maximumFractionDigits: 2 })}` : ""}`)
    .join(", ");

export const day = (iso) =>
  iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "";
