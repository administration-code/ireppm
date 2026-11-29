import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffUser } from "@/lib/signatures-server";
import { getDocument } from "@/lib/docusign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff: a document for signature as a PDF, straight from DocuSign (drafts included), to check it
// before sending.   GET ?id=<signature request id>
export async function GET(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffUser(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") || "";
  const { data: row } = await sb.from("signature_requests").select("envelope_id, title").eq("id", id).maybeSingle();
  if (!row?.envelope_id) return NextResponse.json({ error: "There's no DocuSign document for this yet." }, { status: 404 });
  try {
    const pdf = await getDocument(row.envelope_id, "combined");
    return new NextResponse(pdf, {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${String(row.title || "document").replace(/[^\w ,.-]+/g, "")}.pdf"`, "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json({ error: `DocuSign: ${err?.message || err}` }, { status: 502 });
  }
}
