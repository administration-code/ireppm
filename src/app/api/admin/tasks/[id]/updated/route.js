import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { partnerTaskUpdated } from "@/lib/partner-tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff edited a task assigned to Chuck: tell him once (phone and email).
export async function POST(request, { params }) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const { id } = await params;
  return NextResponse.json(await partnerTaskUpdated(sb, id));
}
