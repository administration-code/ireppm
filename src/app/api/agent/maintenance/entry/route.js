import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { partnerFromRequest } from "@/lib/server-auth";
import { cancelEntry, entryStatus, giveEntryNotice, markPosted, printableNotice } from "@/lib/entry-notice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Chuck's 24-hour entry notices for maintenance visits.
//   GET ?ids=a,b,c  → notice status per job
//   GET ?print=<id> → details for the printable notice
//   POST { action: "send", id, date, start, end } | { action: "posted", id } | { action: "cancel", id }
export async function GET(request) {
  const sb = getSupabaseAdmin();
  const partner = await partnerFromRequest(sb, request);
  if (!partner) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const url = new URL(request.url);
  const print = url.searchParams.get("print");
  if (print) {
    const out = await printableNotice(sb, partner, print);
    return NextResponse.json(out, { status: out.error ? 400 : 200 });
  }
  const ids = String(url.searchParams.get("ids") || "").split(",").filter(Boolean);
  return NextResponse.json({ status: await entryStatus(sb, partner, ids) });
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const partner = await partnerFromRequest(sb, request);
  if (!partner) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const input = await request.json().catch(() => ({}));
  const out =
    input.action === "send"
      ? await giveEntryNotice(sb, partner, input)
      : input.action === "posted"
        ? await markPosted(sb, partner, input)
        : input.action === "cancel"
          ? await cancelEntry(sb, partner, input)
          : { error: "Unknown action." };
  return NextResponse.json(out, { status: out.error ? 400 : 200 });
}
