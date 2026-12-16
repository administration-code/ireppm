import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { ownerIdsFromRequest, staffFromRequest } from "@/lib/server-auth";
import { SIGNED_BUCKET } from "@/lib/signatures-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed contract for one Agreement History term: a short-lived download link.
// Staff: any term. Landlords: their own properties' terms that staff have checked.  GET ?id=<agreement id>
export async function GET(request) {
  const sb = getSupabaseAdmin();
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const { data: a } = await sb
    .from("property_agreements")
    .select("id, contract_path, checked_at, term_no, property:properties(owner_id, address, archived), sig:signature_requests(status, signed_file_path)")
    .eq("id", id)
    .maybeSingle();
  if (!a) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const staff = await staffFromRequest(sb, request);
  if (!staff) {
    const owners = await ownerIdsFromRequest(sb, request);
    if (!owners.length) return NextResponse.json({ error: "Sign in to see this contract." }, { status: 401 });
    if (!owners.includes(a.property?.owner_id) || a.property?.archived || !a.checked_at) return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const path = a.contract_path || (a.sig?.status === "completed" ? a.sig.signed_file_path : null);
  if (!path) return NextResponse.json({ error: "No signed contract is attached to this term yet." }, { status: 404 });
  const { data, error } = await sb.storage.from(SIGNED_BUCKET).createSignedUrl(path, 600);
  if (error) return NextResponse.json({ error: "Couldn't open the contract." }, { status: 500 });
  return NextResponse.json({ url: data.signedUrl });
}
