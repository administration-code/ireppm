// Shared (browser and server): has a tenant's email changed since their PayProp letter was emailed?
const clean = (e) => String(e || "").trim().toLowerCase();

export function letterPeople(letter, people) {
  return letter.for_all ? people : people.filter((p) => (letter.tenant_ids || []).includes(p.id));
}

// The tenants (on this letter) whose current email wasn't one it was sent to.
export function emailChangedSince(letter, people) {
  if (!letter?.sent_at || !(letter.sent_to || []).length) return [];
  const sent = new Set(letter.sent_to.map(clean));
  return letterPeople(letter, people).filter((p) => clean(p.email) && !sent.has(clean(p.email)));
}
