import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { createLandlordNotice, landlordProgress, landlordRecipients, retryLandlordNotice, sendLandlordBatch } from "@/lib/landlord-broadcast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Staff: "Notice to Landlords". Same actions as Notice to Tenants: preview, create, send, retry, status.
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const input = await request.json().catch(() => ({}));
  let out;
  if (input.action === "preview") out = await landlordRecipients(sb, input.scope || {});
  else if (input.action === "create") out = await createLandlordNotice(sb, staff, input);
  else if (input.action === "send") out = await sendLandlordBatch(sb, String(input.id || ""));
  else if (input.action === "retry") out = await retryLandlordNotice(sb, String(input.id || ""));
  else if (input.action === "status") out = await landlordProgress(sb, String(input.id || ""));
  else out = { error: "Unknown action." };
  return NextResponse.json(out, { status: out?.error ? 400 : 200 });
}
