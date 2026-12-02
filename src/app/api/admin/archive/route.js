import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { setOwnerArchived, setPropertyArchived } from "@/lib/archive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff: archive or reinstate a landlord (with their properties) or a single property.
//   POST { kind: "owner"|"property", id, archive: true|false, note? }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffFromRequest(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const { kind, id, archive, note } = await request.json().catch(() => ({}));
  const out =
    kind === "owner" ? await setOwnerArchived(sb, String(id || ""), Boolean(archive), note) : kind === "property" ? await setPropertyArchived(sb, String(id || ""), Boolean(archive)) : { error: "Unknown kind." };
  return NextResponse.json(out, { status: out.error ? 400 : 200 });
}
