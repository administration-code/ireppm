import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { userFromRequest } from "@/lib/server-auth";
import { prepareUpload, recordBanking } from "@/lib/banking";
import { startPad } from "@/lib/pad";
import { PAD_CUTOFF, PAD_START, firstPaymentDate } from "@/lib/pad-form";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Tenant portal: pay rent automatically (PayProp pre-authorized debit), 0137.
//   GET → { start, homes: [{ tenancy_id, status: "none" | "waiting" | "submitted" | "active", first_payment }] }
//   POST { action: "sign_up", tenancy_id }                 → DocuSign emails them PayProp's PAD form to fill in and sign
//   POST { action: "prepare" | "save", tenancy_id, ... }   → upload a completed PAD form instead (fallback)
async function myTenancies(sb, request) {
  const who = await userFromRequest(sb, request);
  if (!who) return { who: null, rows: [] };
  const { data } = await sb
    .from("tenancy_tenants")
    .select("id, full_name, email, tenancy:tenancies!inner(id, status, rent_due_day, collects_rent, pad_status)")
    .eq("profile_id", who.user.id);
  return { who, rows: (data || []).filter((r) => ["active", "notice", "upcoming"].includes(r.tenancy?.status)) };
}

export async function GET(request) {
  const sb = getSupabaseAdmin();
  const { who, rows } = await myTenancies(sb, request);
  if (!who) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const ids = rows.map((r) => r.tenancy.id);
  const [{ data: open }, { data: docs }] = ids.length
    ? await Promise.all([
        sb.from("signature_requests").select("tenancy_id").eq("kind", "PAD").in("tenancy_id", ids).in("status", ["sent", "delivered"]),
        sb.from("banking_documents").select("tenancy_id, set_up_at").eq("kind", "pad").in("tenancy_id", ids),
      ])
    : [{ data: [] }, { data: [] }];
  const homes = rows
    .filter((r) => r.tenancy.collects_rent !== false)
    .map((r) => {
      const t = r.tenancy;
      const status =
        t.pad_status === "active"
          ? "active"
          : t.pad_status === "submitted" || (docs || []).some((d) => d.tenancy_id === t.id && !d.set_up_at)
            ? "submitted"
            : (open || []).some((o) => o.tenancy_id === t.id)
              ? "waiting"
              : "none";
      return { tenancy_id: t.id, status, first_payment: firstPaymentDate(t.rent_due_day) };
    });
  return NextResponse.json({ start: PAD_START, cutoff: PAD_CUTOFF, homes });
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const { who, rows } = await myTenancies(sb, request);
  if (!who) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  const mine = rows.find((r) => r.tenancy.id === b.tenancy_id);
  if (!mine) return NextResponse.json({ error: "This isn't your home." }, { status: 403 });
  if (mine.tenancy.collects_rent === false) return NextResponse.json({ error: "Your rent is paid to your landlord directly." }, { status: 400 });
  let out;
  if (b.action === "sign_up") out = await startPad(sb, { tenancyId: mine.tenancy.id, tenancyTenantId: mine.id, profileId: who.user.id, createdBy: null, send: true });
  else if (b.action === "prepare") out = await prepareUpload(sb, { kind: "pad", partyId: mine.tenancy.id, fileName: b.file_name, type: b.type, size: b.size });
  else if (b.action === "save")
    out = await recordBanking(sb, {
      kind: "pad",
      tenancyId: mine.tenancy.id,
      source: "portal",
      path: String(b.path || ""),
      type: b.type,
      size: b.size,
      user: who.user,
      senderName: mine.full_name,
      senderEmail: mine.email || who.user.email,
    });
  else out = { error: "Unknown action." };
  if (out?.existing) return NextResponse.json({ ok: true, status: "waiting" });
  return NextResponse.json(out, { status: out?.error ? 400 : 200 });
}
