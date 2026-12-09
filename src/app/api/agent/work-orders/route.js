import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { partnerFromRequest } from "@/lib/server-auth";
import { partnerWorkOrders, updateJobDone } from "@/lib/job-done";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Agent portal Work Orders: GET → { waiting, history }; POST { id, done_on, notes, price, no_charge } changes a
// job he marked done, until IRep completes it.
export async function GET(request) {
  const sb = getSupabaseAdmin();
  const partner = await partnerFromRequest(sb, request);
  if (!partner) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  return NextResponse.json(await partnerWorkOrders(sb, partner.id));
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const partner = await partnerFromRequest(sb, request);
  if (!partner) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const r = await updateJobDone(sb, partner, body);
  return NextResponse.json(r, { status: r.error ? 400 : 200 });
}
