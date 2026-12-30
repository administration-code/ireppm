import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { bankingFor, bankingViewLink, deleteBankingFile, markSetUp, markTenancyPad } from "@/lib/banking";
import { startPad } from "@/lib/pad";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f-]{36}$/i;

// Staff: banking details from the portals (0137).
//   GET ?owner=<id> | ?tenancy=<id>   → files (no paths), who viewed them, setup status
//   GET ?view=<id>                    → a one-minute link (logged)
//   POST { action: "set_up", id }     → "Set up in PayProp" / "PAD set up"
//   POST { action: "delete", id }     → delete the file (after setup)
//   POST { action: "pad_on" | "pad_off", tenancy_id }   → mark a tenancy as on PAD (or not) by hand
//   POST { action: "start_pad", tenancy_id, tenancy_tenant_id?, send } → PayProp's PAD form in DocuSign for a tenant
export async function GET(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const q = new URL(request.url).searchParams;
  let out;
  if (UUID.test(q.get("view") || "")) out = await bankingViewLink(sb, staff, q.get("view"), request);
  else if (UUID.test(q.get("owner") || "")) out = await bankingFor(sb, { ownerId: q.get("owner") });
  else if (UUID.test(q.get("tenancy") || "")) out = await bankingFor(sb, { tenancyId: q.get("tenancy") });
  else out = { error: "Missing id." };
  return NextResponse.json(out, { status: out?.error ? 400 : 200 });
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  let out;
  if (b.action === "set_up" && UUID.test(b.id || "")) out = await markSetUp(sb, staff, b.id);
  else if (b.action === "delete" && UUID.test(b.id || "")) out = await deleteBankingFile(sb, b.id);
  else if ((b.action === "pad_on" || b.action === "pad_off") && UUID.test(b.tenancy_id || "")) out = await markTenancyPad(sb, staff, b.tenancy_id, b.action === "pad_on");
  else if (b.action === "start_pad" && UUID.test(b.tenancy_id || ""))
    out = await startPad(sb, { tenancyId: b.tenancy_id, tenancyTenantId: UUID.test(b.tenancy_tenant_id || "") ? b.tenancy_tenant_id : null, createdBy: staff.id, send: b.send === true });
  else out = { error: "Unknown action." };
  return NextResponse.json(out, { status: out?.error ? 400 : 200 });
}
