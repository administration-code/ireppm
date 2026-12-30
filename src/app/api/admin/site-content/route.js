import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { staffName } from "@/lib/sensitive";
import { RESOURCE_KEYS } from "@/lib/resources-content";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff: edit the Resources page's text blocks.
//   GET → { blocks: { key: { body, updated_by_name, updated_at } } }
//   POST { key, body }  (empty body = back to the default)
export async function GET(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffFromRequest(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const { data, error } = await sb.from("site_content").select("key, body, updated_by_name, updated_at").in("key", RESOURCE_KEYS);
  if (error) return NextResponse.json({ error: /site_content/.test(error.message || "") ? "Run migration 0137 first." : "Couldn't load." }, { status: 400 });
  return NextResponse.json({ blocks: Object.fromEntries((data || []).map((r) => [r.key, r])) });
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  if (!RESOURCE_KEYS.includes(b.key)) return NextResponse.json({ error: "Unknown block." }, { status: 400 });
  const body = String(b.body || "").slice(0, 6000);
  const { error } = body.trim()
    ? await sb.from("site_content").upsert({ key: b.key, body, updated_by_name: await staffName(sb, staff.id), updated_at: new Date().toISOString() })
    : await sb.from("site_content").delete().eq("key", b.key);
  if (error) return NextResponse.json({ error: /site_content/.test(error.message || "") ? "Run migration 0137 first." : error.message }, { status: 400 });
  revalidatePath("/resources");
  return NextResponse.json({ ok: true });
}
