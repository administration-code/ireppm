import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { placeCandidates, placeTenancy, unplaceTenancy } from "@/lib/placed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

// Staff: "Placed (leasing only)" tenancies (0138).
//   GET → leasing-only tenancies not placed yet, and whether each has a signed lease and a recorded leasing fee
//   POST { action: "place" | "unplace", tenancy_id }
export async function GET(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffFromRequest(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const out = await placeCandidates(sb);
  return NextResponse.json(out, { status: out.error ? 400 : 200 });
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  if (!UUID.test(String(b.tenancy_id || ""))) return NextResponse.json({ error: "Missing tenancy." }, { status: 400 });
  const out = b.action === "place" ? await placeTenancy(sb, staff, b.tenancy_id) : b.action === "unplace" ? await unplaceTenancy(sb, b.tenancy_id) : { error: "Unknown action." };
  return NextResponse.json(out, { status: out.error ? 400 : 200 });
}
