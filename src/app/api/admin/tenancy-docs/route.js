import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { staffName } from "@/lib/sensitive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUCKET = "tenancy-documents";
const UUID = /^[0-9a-f-]{36}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = ["signed_lease", "lease_amendment", "owner_lease", "notice", "move_in_out", "other"];
const TYPES = /^(application\/pdf|image\/(jpeg|png|webp|heic)|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|application\/msword|image\/heif)$/;
const MAX_MB = 25;
const notSetUp = (e) => /tenancy_documents/.test(e?.message || "") && /does not exist|schema cache/.test(e?.message || "");

// Staff: non-sensitive files kept on a unit (past signed leases, an owner's original lease…). Private bucket.
//   GET  ?unit=<id> → { docs }             GET ?view=<id> → a one-minute link
//   POST { action: "prepare", unit_id, file_name, type, size } → { upload_url, path }
//   POST { action: "save", unit_id, path, file_name, type, size, title, kind, tenancy_id?, doc_date?, notes? }
//   POST { action: "update", id, title, kind, tenancy_id, doc_date, notes }
//   POST { action: "delete", id }
export async function GET(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffFromRequest(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const q = new URL(request.url).searchParams;
  if (q.get("view")) {
    const { data: d } = await sb.from("tenancy_documents").select("file_path, file_name").eq("id", q.get("view")).maybeSingle();
    if (!d) return NextResponse.json({ error: "Not found." }, { status: 404 });
    const { data } = await sb.storage.from(BUCKET).createSignedUrl(d.file_path, 60, { download: q.get("download") ? d.file_name : undefined });
    if (!data?.signedUrl) return NextResponse.json({ error: "That file is no longer available." }, { status: 404 });
    return NextResponse.json({ url: data.signedUrl });
  }
  if (!UUID.test(String(q.get("unit") || ""))) return NextResponse.json({ error: "Missing unit." }, { status: 400 });
  const { data, error } = await sb
    .from("tenancy_documents")
    .select("id, tenancy_id, kind, title, doc_date, notes, file_name, mime_type, size_bytes, uploaded_by_name, uploaded_at")
    .eq("unit_id", q.get("unit"))
    .order("doc_date", { ascending: false, nullsFirst: false })
    .order("uploaded_at", { ascending: false });
  if (error) return NextResponse.json(notSetUp(error) ? { docs: [], notSetUp: true } : { error: "Couldn't load the documents." }, { status: notSetUp(error) ? 200 : 500 });
  return NextResponse.json({ docs: data || [] });
}

function clean(b) {
  return {
    title: String(b.title || "").replace(/\s+/g, " ").trim().slice(0, 160),
    kind: KINDS.includes(b.kind) ? b.kind : "other",
    tenancy_id: UUID.test(String(b.tenancy_id || "")) ? b.tenancy_id : null,
    doc_date: ISO.test(String(b.doc_date || "")) ? b.doc_date : null,
    notes: String(b.notes || "").trim().slice(0, 1000) || null,
  };
}

export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const b = await request.json().catch(() => ({}));

  if (b.action === "prepare" || b.action === "save") {
    if (!UUID.test(String(b.unit_id || ""))) return NextResponse.json({ error: "Missing unit." }, { status: 400 });
    if (!TYPES.test(String(b.type || ""))) return NextResponse.json({ error: "Use a PDF, Word, JPG, PNG, HEIC or WEBP file." }, { status: 400 });
    if (!(Number(b.size) > 0 && Number(b.size) <= MAX_MB * 1024 * 1024)) return NextResponse.json({ error: `Files can be up to ${MAX_MB} MB.` }, { status: 400 });
    const folder = `${b.unit_id}/`;
    if (b.action === "prepare") {
      const ext = String(b.file_name || "").split(".").pop().toLowerCase().replace(/[^a-z]/g, "").slice(0, 5) || "pdf";
      const path = `${folder}${crypto.randomUUID()}.${ext}`;
      const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data?.signedUrl) return NextResponse.json({ error: "Couldn't prepare the upload." }, { status: 500 });
      return NextResponse.json({ upload_url: data.signedUrl, path });
    }
    if (!String(b.path || "").startsWith(folder)) return NextResponse.json({ error: "Bad path." }, { status: 400 });
    const fields = clean(b);
    if (!fields.title) return NextResponse.json({ error: "Give the document a title." }, { status: 400 });
    if (fields.tenancy_id) {
      const { data: t } = await sb.from("tenancies").select("id").eq("id", fields.tenancy_id).eq("unit_id", b.unit_id).maybeSingle();
      if (!t) fields.tenancy_id = null;
    }
    const { data, error } = await sb
      .from("tenancy_documents")
      .insert({
        unit_id: b.unit_id,
        ...fields,
        file_path: b.path,
        file_name: String(b.file_name || "document").replace(/[^\w.\- ()]+/g, "_").slice(-160),
        mime_type: b.type,
        size_bytes: Number(b.size) || null,
        uploaded_by: staff.id,
        uploaded_by_name: await staffName(sb, staff.id),
      })
      .select("id")
      .single();
    if (error) {
      await sb.storage.from(BUCKET).remove([b.path]);
      return NextResponse.json({ error: notSetUp(error) ? "Tenancy Documents aren't set up yet (migration 0132)." : error.message }, { status: 400 });
    }
    return NextResponse.json({ ok: true, id: data.id });
  }

  if (b.action === "update") {
    const fields = clean(b);
    if (!fields.title) return NextResponse.json({ error: "Give the document a title." }, { status: 400 });
    const { error } = await sb.from("tenancy_documents").update(fields).eq("id", b.id || "");
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  if (b.action === "delete") {
    const { data: d } = await sb.from("tenancy_documents").select("id, file_path").eq("id", b.id || "").maybeSingle();
    if (!d) return NextResponse.json({ error: "Not found." }, { status: 404 });
    await sb.storage.from(BUCKET).remove([d.file_path]);
    await sb.from("tenancy_documents").delete().eq("id", d.id);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
