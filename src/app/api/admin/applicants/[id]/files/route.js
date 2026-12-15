import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { SENSITIVE_BUCKET } from "@/lib/sensitive";
import { refusedFile } from "@/lib/applicants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX = 4 * 1024 * 1024; // the upload goes through the server, which takes about 4.5 MB per request
const OK_TYPE = /^(application\/pdf|image\/(jpeg|png|webp|heic)|application\/(msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document))$/;
const prefix = (id) => `manual-applicants/${id}/`;

async function setup(request, params) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return { res: NextResponse.json({ error: "Staff sign-in required." }, { status: 401 }) };
  const { id } = await params;
  const { data: a } = await sb.from("applicants").select("id, documents, status").eq("id", id).maybeSingle();
  if (!a) return { res: NextResponse.json({ error: "Applicant not found." }, { status: 404 }) };
  return { sb, staff, a };
}

// Staff: documents on an applicant added by hand (private applicant-docs bucket).
//   POST multipart files[]  ·  GET ?path= → short-lived link  ·  DELETE ?path=
export async function POST(request, { params }) {
  const { res, sb, a } = await setup(request, params);
  if (res) return res;
  const form = await request.formData().catch(() => null);
  const files = form ? form.getAll("files").filter((f) => f && typeof f === "object" && "arrayBuffer" in f) : [];
  if (!files.length) return NextResponse.json({ error: "Choose a file." }, { status: 400 });
  const added = [];
  for (const file of files.slice(0, 6)) {
    if (refusedFile(file.name)) return NextResponse.json({ error: `${file.name}: ID, licences, SIN, payslips and bank statements aren't kept.` }, { status: 400 });
    if (file.size > MAX) return NextResponse.json({ error: `${file.name} is over 4 MB.` }, { status: 400 });
    if (file.type && !OK_TYPE.test(file.type)) return NextResponse.json({ error: `${file.name}: upload a PDF, photo or Word file.` }, { status: 400 });
    const safe = String(file.name || "file").replace(/[^\w.\-]+/g, "_").slice(-100) || "file";
    const path = `${prefix(a.id)}${Date.now()}-${safe}`;
    const { error } = await sb.storage.from(SENSITIVE_BUCKET).upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type || undefined, upsert: false });
    if (error) {
      if (added.length) await sb.storage.from(SENSITIVE_BUCKET).remove(added.map((d) => d.path));
      return NextResponse.json({ error: `${file.name} didn't upload.` }, { status: 500 });
    }
    added.push({ path, name: String(file.name || safe).slice(0, 160), size: file.size, uploaded_at: new Date().toISOString() });
  }
  const documents = [...(Array.isArray(a.documents) ? a.documents : []), ...added];
  const { error } = await sb.from("applicants").update({ documents, docs_deleted_at: null }).eq("id", a.id);
  if (error) {
    await sb.storage.from(SENSITIVE_BUCKET).remove(added.map((d) => d.path));
    return NextResponse.json({ error: "The files didn't save." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, documents });
}

export async function GET(request, { params }) {
  const { res, sb, a } = await setup(request, params);
  if (res) return res;
  const path = new URL(request.url).searchParams.get("path") || "";
  if (!path.startsWith(prefix(a.id)) || !(a.documents || []).some((d) => d.path === path)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const { data, error } = await sb.storage.from(SENSITIVE_BUCKET).createSignedUrl(path, 120);
  if (error) return NextResponse.json({ error: "Couldn't open it." }, { status: 500 });
  return NextResponse.json({ url: data.signedUrl });
}

export async function DELETE(request, { params }) {
  const { res, sb, a } = await setup(request, params);
  if (res) return res;
  const path = new URL(request.url).searchParams.get("path") || "";
  if (!path.startsWith(prefix(a.id))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const { error: rmErr } = await sb.storage.from(SENSITIVE_BUCKET).remove([path]);
  if (rmErr) return NextResponse.json({ error: "Couldn't delete it." }, { status: 500 });
  const documents = (a.documents || []).filter((d) => d.path !== path);
  await sb.from("applicants").update({ documents }).eq("id", a.id);
  return NextResponse.json({ ok: true, documents });
}
