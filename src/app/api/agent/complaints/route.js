import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { OPEN, assignedToChuck, followUpAlert, loadForChuck } from "@/lib/complaint-chuck";
import { chuckPartnerId } from "@/lib/push";
import { PORTAL_CATEGORIES, SUBJECT_KINDS, clip, complaintAlert, currentTenancy, isUrgent, ownPhotos } from "@/lib/complaint-intake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const helperUnit = (label) => /^whole/i.test(label || "") || /^Other \(/.test(label || "");
const FROM_KINDS = { me: "other", tenant: "tenant", neighbour: "neighbour", landlord: "landlord", other: "other" };
const CHANNELS = ["in_person", "phone", "text", "email"];

// The signed-in partner, matched by email like my_partner_id().
async function partnerFor(sb, request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const { data, error } = await sb.auth.getUser(token);
  const email = String(data?.user?.email || "").trim().toLowerCase();
  if (error || !email) return null;
  const { data: partners } = await sb.from("partners").select("id, name, phone, email").eq("active", true).not("email", "is", null);
  const partner = (partners || []).find((p) => String(p.email).trim().toLowerCase() === email);
  return partner ? { ...partner, userId: data.user.id } : null;
}

async function assignedProperties(sb, partnerId) {
  const { data: links } = await sb.from("property_agents").select("property_id").eq("partner_id", partnerId);
  const ids = [...new Set((links || []).map((l) => l.property_id))];
  if (!ids.length) return [];
  const { data } = await sb.from("properties").select("id, address, units(id, label)").in("id", ids).eq("archived", false).order("address");
  return (data || []).map((p) => ({
    id: p.id,
    address: p.address,
    units: (p.units || [])
      .filter((u) => !helperUnit(u.label))
      .map((u) => ({ id: u.id, label: u.label }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label), "en-CA", { numeric: true })),
  }));
}

// GET: his properties and units, and the complaints he's logged (status only).
export async function GET(request) {
  const sb = getSupabaseAdmin();
  const partner = await partnerFor(sb, request);
  if (!partner) return NextResponse.json({ error: "Partner sign-in required." }, { status: 401 });
  const [properties, { data: mine }] = await Promise.all([
    assignedProperties(sb, partner.id),
    sb
      .from("complaints")
      .select("id, received_at, category, status, property:properties(address), unit:units!complaints_unit_id_fkey(label)")
      .eq("partner_id", partner.id)
      .order("received_at", { ascending: false })
      .limit(30),
  ]);
  const isChuck = (await chuckPartnerId(sb)) === partner.id;
  return NextResponse.json({
    assigned: isChuck ? await assignedToChuck(sb) : [],
    properties,
    mine: (mine || []).map((c) => ({ id: c.id, received_at: c.received_at, category: c.category, status: c.status, where: [c.property?.address, helperUnit(c.unit?.label) ? "" : c.unit?.label].filter(Boolean).join(", ") })),
  });
}

// POST { property_id, from_kind, from_unit_id?, from_name?, about_kind, about_unit_id?, about_name?, channel, category, description, unsafe?, photos? }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const partner = await partnerFor(sb, request);
  if (!partner) return NextResponse.json({ error: "Partner sign-in required." }, { status: 401 });
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  // Chuck adds what he did on a complaint assigned to him.
  if (body?.action === "follow_up") {
    if ((await chuckPartnerId(sb)) !== partner.id) return NextResponse.json({ error: "Only complaints assigned to you." }, { status: 403 });
    const c = UUID.test(String(body?.complaint_id || "")) ? await loadForChuck(sb, body.complaint_id) : null;
    if (!c || c.assignee !== "chuck" || !OPEN.includes(c.status)) return NextResponse.json({ error: "That complaint isn't assigned to you any more." }, { status: 403 });
    const text = clip(body?.text, 2000);
    if (!text) return NextResponse.json({ error: "Write what you did." }, { status: 400 });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
    const on = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.on || "")) && body.on <= today ? body.on : today;
    const { error } = await sb.from("complaint_updates").insert({ complaint_id: c.id, happened_on: on, by_name: "Chuck", kind: "follow_up", body: text, created_by: partner.userId });
    if (error) return NextResponse.json({ error: "That didn't save. Try again." }, { status: 500 });
    if (c.status === "open") await sb.from("complaints").update({ status: "in_progress" }).eq("id", c.id);
    const where = [c.unit?.property?.address || c.property?.address, c.unit?.label && !helperUnit(c.unit.label) ? c.unit.label : ""].filter(Boolean).join(", ");
    await followUpAlert(c.id, where, `Chuck added a follow-up:\n\n${text}`);
    return NextResponse.json({ ok: true });
  }

  const props = await assignedProperties(sb, partner.id);
  const property = props.find((p) => p.id === body?.property_id);
  if (!property) return NextResponse.json({ error: "Choose one of your properties." }, { status: 400 });
  const unitAt = (id) => (UUID.test(String(id || "")) ? property.units.find((u) => u.id === id) || null : null);

  const fromKey = FROM_KINDS[body?.from_kind] ? body.from_kind : null;
  if (!fromKey) return NextResponse.json({ error: "Choose who complained." }, { status: 400 });
  const fromUnit = fromKey === "tenant" ? unitAt(body?.from_unit_id) : null;
  if (fromKey === "tenant" && !fromUnit) return NextResponse.json({ error: "Choose the unit of the tenant who complained." }, { status: 400 });
  const fromName = fromKey === "me" ? `${partner.name} (IRep)` : clip(body?.from_name, 200);

  const aboutKind = SUBJECT_KINDS.includes(body?.about_kind) ? body.about_kind : null;
  if (!aboutKind) return NextResponse.json({ error: "Choose who it's about." }, { status: 400 });
  const aboutUnit = aboutKind === "tenant" ? unitAt(body?.about_unit_id) : null;
  const category = PORTAL_CATEGORIES[body?.category] ? body.category : null;
  if (!category) return NextResponse.json({ error: "Choose what it's about." }, { status: 400 });
  const description = clip(body?.description, 4000);
  if (!description) return NextResponse.json({ error: "Describe what happened." }, { status: 400 });
  const channel = CHANNELS.includes(body?.channel) ? body.channel : "in_person";
  const urgent = isUrgent(category, body?.unsafe);

  const [fromTenancy, aboutTenancy] = await Promise.all([currentTenancy(sb, fromUnit?.id), currentTenancy(sb, aboutUnit?.id)]);
  const { data: created, error } = await sb
    .from("complaints")
    .insert({
      received_at: new Date().toISOString(),
      channel,
      submitted_via: "agent_portal",
      submitted_by: partner.userId,
      partner_id: partner.id,
      complainant_kind: FROM_KINDS[fromKey],
      complainant_tenancy_id: fromTenancy,
      complainant_name: fromName,
      property_id: property.id,
      unit_id: fromUnit?.id || null,
      subject_kind: aboutKind,
      subject_unit_id: aboutUnit?.id || null,
      subject_tenancy_id: aboutTenancy,
      subject_name: clip(body?.about_name, 200),
      category,
      description,
      severity: urgent ? "urgent" : "normal",
      status: "open",
      attachments: ownPhotos(body?.photos, partner.userId),
      internal_notes: `Logged by ${partner.name} through the Agent Portal.${body?.unsafe === true ? " He ticked “someone was threatened or unsafe”." : ""}`,
    })
    .select("id")
    .single();
  if (error) {
    console.error("[agent/complaints] insert failed:", error.message);
    return NextResponse.json({ error: "We couldn't save that. Try again." }, { status: 500 });
  }
  await complaintAlert({
    id: created.id,
    urgent,
    via: "agent_portal",
    where: [property.address, fromUnit?.label].filter(Boolean).join(", "),
    category,
    from: fromKey === "tenant" ? `Tenant in ${fromUnit.label}${fromName ? ` (${fromName})` : ""}` : fromName || fromKey,
    about: aboutUnit ? `Unit ${aboutUnit.label}${body?.about_name ? ` (${clip(body.about_name, 200)})` : ""}` : [aboutKind, clip(body?.about_name, 200)].filter(Boolean).join(": "),
    description,
  });
  return NextResponse.json({ id: created.id, urgent });
}
