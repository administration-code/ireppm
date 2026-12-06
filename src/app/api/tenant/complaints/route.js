import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { PORTAL_CATEGORIES, SUBJECT_KINDS, clip, complaintAlert, currentTenancy, isUrgent, ownPhotos } from "@/lib/complaint-intake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const helperUnit = (label) => /^whole/i.test(label || "") || /^Other \(/.test(label || "");
const place = (address, label) => [address, label && !helperUnit(label) ? label : ""].filter(Boolean).join(", ");

async function signedIn(sb, request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const { data, error } = await sb.auth.getUser(token);
  return error ? null : data?.user || null;
}

// The tenant's current homes, with the other units at each property (labels only) for "who it's about".
async function homesFor(sb, userId) {
  const { data: links } = await sb.from("tenancy_tenants").select("tenancy_id, full_name").eq("profile_id", userId);
  const ids = [...new Set((links || []).map((l) => l.tenancy_id))];
  if (!ids.length) return [];
  const { data: ts } = await sb
    .from("tenancies")
    .select("id, status, unit:units(id, label, property:properties(id, address, units(id, label)))")
    .in("id", ids)
    .in("status", ["active", "notice", "upcoming"]);
  return (ts || []).map((t) => ({
    tenancy_id: t.id,
    name: (links || []).find((l) => l.tenancy_id === t.id)?.full_name || "",
    unit_id: t.unit?.id,
    property_id: t.unit?.property?.id,
    address: t.unit?.property?.address || "",
    label: helperUnit(t.unit?.label) ? "" : t.unit?.label || "",
    others: (t.unit?.property?.units || [])
      .filter((u) => u.id !== t.unit?.id && !helperUnit(u.label))
      .map((u) => ({ id: u.id, label: u.label }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label), "en-CA", { numeric: true })),
  }));
}

export async function GET(request) {
  const sb = getSupabaseAdmin();
  const user = await signedIn(sb, request);
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const homes = await homesFor(sb, user.id);
  return NextResponse.json({ homes: homes.map(({ name, ...h }) => h) });
}

// POST { tenancy_id, category, about_kind, about_unit_id?, about_text?, description, unsafe?, photos? }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const user = await signedIn(sb, request);
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const homes = await homesFor(sb, user.id);
  const home = homes.find((h) => h.tenancy_id === body?.tenancy_id);
  if (!home) return NextResponse.json({ error: "Choose your home." }, { status: 403 });
  const category = PORTAL_CATEGORIES[body?.category] ? body.category : null;
  if (!category) return NextResponse.json({ error: "Choose what it's about." }, { status: 400 });
  const description = clip(body?.description, 4000);
  if (!description) return NextResponse.json({ error: "Tell us what happened." }, { status: 400 });
  const aboutKind = SUBJECT_KINDS.includes(body?.about_kind) ? body.about_kind : "other";
  const aboutUnit = aboutKind === "tenant" && UUID.test(String(body?.about_unit_id || "")) ? home.others.find((u) => u.id === body.about_unit_id) : null;
  const aboutText = clip(body?.about_text, 200);
  const urgent = isUrgent(category, body?.unsafe);
  const subjectTenancy = aboutUnit ? await currentTenancy(sb, aboutUnit.id) : null;

  const { data: created, error } = await sb
    .from("complaints")
    .insert({
      received_at: new Date().toISOString(),
      channel: "portal",
      submitted_via: "tenant_portal",
      submitted_by: user.id,
      complainant_kind: "tenant",
      complainant_tenancy_id: home.tenancy_id,
      complainant_name: home.name || null,
      complainant_email: user.email || null,
      property_id: home.property_id,
      unit_id: home.unit_id,
      subject_kind: aboutKind,
      subject_unit_id: aboutUnit?.id || null,
      subject_tenancy_id: subjectTenancy,
      subject_name: aboutText,
      category,
      description,
      severity: urgent ? "urgent" : "normal",
      status: "open",
      attachments: ownPhotos(body?.photos, user.id),
      internal_notes: body?.unsafe === true ? "The tenant ticked “I feel unsafe or was threatened”." : null,
    })
    .select("id")
    .single();
  if (error) {
    console.error("[tenant/complaints] insert failed:", error.message);
    return NextResponse.json({ error: "We couldn't send that. Try again, or email administration@ireppm.ca." }, { status: 500 });
  }
  await complaintAlert({
    id: created.id,
    urgent,
    via: "tenant_portal",
    where: place(home.address, home.label),
    category,
    from: [home.name, user.email].filter(Boolean).join(", "),
    about: aboutUnit ? `Unit ${aboutUnit.label}${aboutText ? ` (${aboutText})` : ""}` : [aboutKind, aboutText].filter(Boolean).join(": "),
    description,
  });
  return NextResponse.json({ id: created.id, urgent });
}
