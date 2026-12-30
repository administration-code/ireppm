import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { userFromRequest } from "@/lib/server-auth";
import { ownerBankingStatus, prepareUpload, recordBanking } from "@/lib/banking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Owner portal: payout banking details (void cheque or direct deposit form), stored as Sensitive (0137).
//   GET → { status: "none" | "received" | "active", at }
//   POST { action: "prepare", file_name, type, size } → { upload_url, path }
//   POST { action: "save", path, type, size }        → files it, emails and pushes staff, confirms to the landlord
async function owners(sb, request) {
  const who = await userFromRequest(sb, request);
  if (!who) return { who: null, list: [] };
  const { data } = await sb.from("owners").select("id, name, email, archived_at").eq("profile_id", who.user.id);
  return { who, list: (data || []).filter((o) => !o.archived_at) };
}

export async function GET(request) {
  const sb = getSupabaseAdmin();
  const { who, list } = await owners(sb, request);
  if (!who) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  if (!list.length) return NextResponse.json({ status: "none", owner: false });
  return NextResponse.json({ ...(await ownerBankingStatus(sb, list.map((o) => o.id))), owner: true });
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const { who, list } = await owners(sb, request);
  if (!who) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  if (!list.length) return NextResponse.json({ error: "This page is for landlords we manage for." }, { status: 403 });
  const owner = list[0];
  const b = await request.json().catch(() => ({}));
  let out;
  if (b.action === "prepare") out = await prepareUpload(sb, { kind: "payout", partyId: owner.id, fileName: b.file_name, type: b.type, size: b.size });
  else if (b.action === "save")
    out = await recordBanking(sb, {
      kind: "payout",
      ownerId: owner.id,
      path: String(b.path || ""),
      type: b.type,
      size: b.size,
      user: who.user,
      senderName: owner.name,
      senderEmail: who.user.email || owner.email,
    });
  else out = { error: "Unknown action." };
  return NextResponse.json(out, { status: out?.error ? 400 : 200 });
}
