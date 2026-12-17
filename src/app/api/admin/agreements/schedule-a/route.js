import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { readScheduleA } from "@/lib/signatures-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff: read Schedule A (fees as signed) from a completed PM contract and keep it on the request.
//   POST { request_id }  →  { schedule_a }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffFromRequest(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const { request_id } = await request.json().catch(() => ({}));
  const { data: row } = await sb.from("signature_requests").select("id, kind, status, envelope_id, terms").eq("id", String(request_id || "")).maybeSingle();
  if (!row || row.kind !== "pm_contract") return NextResponse.json({ error: "Not a PM contract." }, { status: 404 });
  let sched = null;
  try {
    sched = await readScheduleA(row.envelope_id);
  } catch (err) {
    return NextResponse.json({ error: `DocuSign: ${err.message}` }, { status: 502 });
  }
  if (!sched) return NextResponse.json({ error: "Schedule A values weren't found on that envelope." }, { status: 404 });
  await sb.from("signature_requests").update({ terms: { ...(row.terms || {}), schedule_a: sched } }).eq("id", row.id);
  return NextResponse.json({ schedule_a: sched });
}
