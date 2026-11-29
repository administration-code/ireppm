import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffUser } from "@/lib/signatures-server";
import { ds, resolveTemplateId } from "@/lib/docusign";
import { TEMPLATES } from "@/lib/docusign-templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff: a blank PDF of one of the DocuSign templates (e.g. the management contract).
//   GET ?kind=pm_contract  (Authorization: Bearer <staff token>)
// Reads the template's documents only; nothing is created or sent, so it doesn't count toward the plan.
export async function GET(request) {
  const sb = getSupabaseAdmin();
  if (!(await staffUser(sb, request))) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const kind = new URL(request.url).searchParams.get("kind") || "";
  if (!TEMPLATES[kind]) return NextResponse.json({ error: "Unknown template." }, { status: 400 });
  const id = await resolveTemplateId(kind);
  if (!id) return NextResponse.json({ error: "That template wasn't found in DocuSign." }, { status: 404 });
  try {
    const pdf = await ds(`/templates/${id}/documents/combined`, { binary: true, accept: "application/pdf" });
    const name = `${(TEMPLATES[kind].names?.[0] || kind).replace(/[^\w -]+/g, "").trim()} (blank).pdf`;
    return new NextResponse(pdf, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: `DocuSign: ${err?.message || err}` }, { status: 502 });
  }
}
