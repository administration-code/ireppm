import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { jobApprovedNotice } from "@/lib/job-done";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Staff completed a partner's job (Jobs Done): tell the partner it's approved and what went on his pay.
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const { id } = await request.json().catch(() => ({}));
  if (!UUID.test(String(id || ""))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return NextResponse.json(await jobApprovedNotice(sb, id));
}
