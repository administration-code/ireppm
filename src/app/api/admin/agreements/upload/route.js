import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { SIGNED_BUCKET } from "@/lib/signatures-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff: upload a signed management contract (PDF) for Agreement History. Returns its storage path.
//   POST multipart { file, property_id }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffFromRequest(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const propertyId = String(form?.get("property_id") || "");
  if (!/^[0-9a-f-]{36}$/i.test(propertyId)) return NextResponse.json({ error: "Missing property." }, { status: 400 });
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) return NextResponse.json({ error: "Choose the PDF." }, { status: 400 });
  if (!/\.pdf$/i.test(file.name || "") && file.type !== "application/pdf") return NextResponse.json({ error: "Upload the contract as a PDF." }, { status: 400 });
  if (file.size > 4 * 1024 * 1024) return NextResponse.json({ error: "The PDF is over 4 MB." }, { status: 400 });
  const safe = String(file.name || "contract.pdf").replace(/[^\w.\-]+/g, "_").slice(-100);
  const path = `agreements/${propertyId}/${Date.now()}-${safe}`;
  const { error } = await sb.storage.from(SIGNED_BUCKET).upload(path, Buffer.from(await file.arrayBuffer()), { contentType: "application/pdf", upsert: false });
  if (error) return NextResponse.json({ error: "The upload didn't work. Try again." }, { status: 500 });
  return NextResponse.json({ path, name: String(file.name || safe).slice(0, 160) });
}
