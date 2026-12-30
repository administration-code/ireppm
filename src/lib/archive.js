import "server-only";

// Archived landlords and properties (0114).

// Emails that must not get portal email: archived landlords, and tenants whose only homes are at
// archived properties. Anyone who's also an active landlord or a tenant somewhere live still gets mail.
let cache = { at: 0, set: new Set(), test: new Set() };
async function loadBlocked(sb) {
  if (Date.now() - cache.at < 5 * 60000) return cache;
  const clean = (e) => String(e || "").trim().toLowerCase();
  const set = new Set();
  const test = new Set();
  try {
    const [{ data: owners, error: oErr }, { data: tenants }, { data: props }] = await Promise.all([
      sb.from("owners").select("id, email, archived_at"),
      sb.from("tenancy_tenants").select("email, tenancy:tenancies(status, unit:units(property:properties(archived, is_practice)))").not("email", "is", null),
      sb.from("properties").select("owner_id, archived, is_practice"),
    ]);
    const live = new Set();
    const liveTest = new Set();
    // Landlords whose only properties are practice (test) properties.
    const realOwner = new Set((props || []).filter((p) => !p.is_practice).map((p) => p.owner_id));
    const testOwner = new Set((props || []).filter((p) => p.is_practice && !realOwner.has(p.owner_id)).map((p) => p.owner_id));
    for (const o of oErr ? [] : owners || []) {
      const e = clean(o.email);
      if (!e) continue;
      if (o.archived_at) set.add(e);
      else live.add(e);
      if (testOwner.has(o.id)) test.add(e);
      else liveTest.add(e);
    }
    for (const t of tenants || []) {
      const e = clean(t.email);
      if (!e) continue;
      const p = t.tenancy?.unit?.property;
      // Archived property, or a placed (leasing-only) tenancy: IRep's part is done (0138).
      if (p?.archived === true || t.tenancy?.status === "placed") set.add(e);
      else if (t.tenancy && ["active", "notice", "upcoming"].includes(t.tenancy.status)) live.add(e);
      if (p?.is_practice) test.add(e);
      else if (t.tenancy) liveTest.add(e);
    }
    for (const e of live) set.delete(e);
    for (const e of [...set]) if (/@ireppm\.ca$/i.test(e)) set.delete(e); // staff addresses always get mail
    for (const e of liveTest) test.delete(e);
  } catch {
    // Never block mail because this check failed.
  }
  cache = { at: Date.now(), set, test };
  return cache;
}

// Emails that must not get portal email: archived landlords, and tenants whose only homes are at
// archived properties. Anyone who's also an active landlord or a tenant somewhere live still gets mail.
export async function archivedEmails(sb) {
  return (await loadBlocked(sb)).set;
}
// Test accounts (practice landlord and practice tenants): no portal email unless a send says it's a test.
export async function testEmails(sb) {
  return (await loadBlocked(sb)).test;
}
export const clearArchivedCache = () => (cache = { at: 0, set: new Set(), test: new Set() });

export async function setOwnerArchived(sb, ownerId, archive, note) {
  const now = new Date().toISOString();
  const { data: owner, error } = await sb.from("owners").select("id, name, archived_at").eq("id", ownerId).maybeSingle();
  if (error) return { error: /archived_at/.test(error.message || "") ? "Run migration 0114 first." : "That landlord wasn't found." };
  if (!owner) return { error: "That landlord wasn't found." };
  if (archive) {
    await sb.from("owners").update({ archived_at: now, archive_note: String(note || "").trim().slice(0, 500) || null }).eq("id", ownerId);
    await sb.from("properties").update({ archived: true, archived_at: now, archived_with_owner: true }).eq("owner_id", ownerId).eq("archived", false);
  } else {
    await sb.from("owners").update({ archived_at: null, archive_note: null }).eq("id", ownerId);
    await sb.from("properties").update({ archived: false, archived_at: null, archived_with_owner: false }).eq("owner_id", ownerId).eq("archived_with_owner", true);
  }
  clearArchivedCache();
  return { ok: true };
}

export async function setPropertyArchived(sb, propertyId, archive) {
  const now = new Date().toISOString();
  const { data: p, error } = await sb.from("properties").select("id, owner_id, archived").eq("id", propertyId).maybeSingle();
  if (error || !p) return { error: "That property wasn't found." };
  const changes = archive ? { archived: true, archived_at: now, archived_with_owner: false } : { archived: false, archived_at: null, archived_with_owner: false };
  let { error: upErr } = await sb.from("properties").update(changes).eq("id", propertyId);
  if (upErr) ({ error: upErr } = await sb.from("properties").update({ archived: archive }).eq("id", propertyId));
  if (upErr) return { error: "That didn't save. Try again." };
  // Reinstating a property of an archived landlord brings the landlord back too (they'll need to hear from us).
  if (!archive && p.owner_id) await sb.from("owners").update({ archived_at: null, archive_note: null }).eq("id", p.owner_id).not("archived_at", "is", null);
  clearArchivedCache();
  return { ok: true };
}
