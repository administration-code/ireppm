import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { createEnvelope, moveFilledTabsToPrefill, removeEmptyRecipients, resolveTemplates, sendDraftEnvelope } from "@/lib/docusign";
import { staffUser } from "@/lib/signatures-server";
import { KIND_TEMPLATES, buildN9 } from "@/lib/docusign-templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Staff prepare a tenant's N9 (the LTB's official Tenant's Notice to End the Tenancy) from the tenancy:
// landlord "<owner> c/o IRep Property Management", the tenants' names, the unit's address with postal code,
// the termination date, and the Tenant box ticked. Only the tenants sign (signature, date and an editable
// phone number on page 3, in the form's own boxes). No landlord signer. IRep gets a copy.
// When everyone has signed, apply_signed_document puts the tenancy on notice, the same as a portal N9.
//
// POST { tenancy_id, termination_date: "YYYY-MM-DD", phone?, send? }  with  Authorization: Bearer <staff token>
// Saved as a DocuSign draft to check, unless send is true.
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffUser(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const tenancyId = String(body?.tenancy_id || "");
  const date = String(body?.termination_date || "");
  if (!tenancyId) return NextResponse.json({ error: "Choose the tenancy." }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "Choose the termination date." }, { status: 400 });
  const sendNow = body?.send === true;

  // Same checks as a tenant's own N9: an active tenancy, no other notice waiting, at least the notice
  // period, and the last day of a rental period (or the end of the fixed term).
  const { data: prep, error: prepError } = await sb.rpc("n9_prepare", { p_tenancy_id: tenancyId, p_termination: date });
  if (prepError) return NextResponse.json({ error: prepError.message }, { status: 400 });
  if (!prep?.ok) {
    const msg = String(prep?.error || "Notice can't be given for this tenancy right now.").replace(
      "Check your email from DocuSign.",
      "Check the Signatures page."
    );
    return NextResponse.json({ error: msg, earliest: prep?.earliest }, { status: 400 });
  }
  const signing = (prep.tenants || []).filter((t) => String(t.full_name || "").trim() && String(t.email || "").trim());
  if (!signing.length) return NextResponse.json({ error: "No tenant on this tenancy has an email. Add one on the tenancy first." }, { status: 400 });

  let ids;
  try {
    ids = await resolveTemplates(KIND_TEMPLATES.N9);
  } catch (err) {
    return NextResponse.json({ error: err.message, consentRequired: err.consentRequired }, { status: 502 });
  }
  if (!ids.N9) return NextResponse.json({ error: "DocuSign template not found: N9." }, { status: 400 });

  const built = buildN9(prep, date, ids, String(body?.phone || "").trim());
  const place = [prep.property_address, prep.unit_label].filter(Boolean).join(", ");
  const title = `N9: ${place}`;
  const emailSubject = `Please sign: Notice to end your tenancy (${place})`.slice(0, 100);

  const { data: row, error: insertError } = await sb
    .from("signature_requests")
    .insert({
      kind: "N9",
      title,
      template_id: ids.N9,
      status: "draft",
      tenancy_id: tenancyId,
      unit_id: prep.unit_id || null,
      property_id: prep.property_id || null,
      owner_id: prep.owner_id || null,
      recipients: built.recipients,
      prefill: built.prefill,
      terms: { ...built.terms, prepared_by_staff: true },
      email_subject: emailSubject,
      sent_by: staff.id,
    })
    .select("id")
    .single();
  if (insertError) return NextResponse.json({ error: insertError.message }, { status: 500 });

  try {
    const env = await createEnvelope({ ...built.definition, emailSubject, status: "created" });
    await sb.from("signature_requests").update({ envelope_id: env.envelopeId }).eq("id", row.id);
    await removeEmptyRecipients(env.envelopeId);
    // Tenant 1's filled-in form fields become shared (prefill) fields, so every tenant sees the
    // completed form, not just Tenant 1. The phone boxes stay Tenant 1's, editable.
    await moveFilledTabsToPrefill(env.envelopeId, { roles: /^Tenant \d+$/ });
    if (sendNow) await sendDraftEnvelope(env.envelopeId);
    const now = new Date().toISOString();
    await sb
      .from("signature_requests")
      .update({ status: sendNow ? "sent" : "draft", sent_at: sendNow ? now : null, status_changed_at: now, error: null })
      .eq("id", row.id);
    return NextResponse.json({ id: row.id, status: sendNow ? "sent" : "draft" });
  } catch (err) {
    await sb
      .from("signature_requests")
      .update({ status: "error", error: err.message, status_changed_at: new Date().toISOString() })
      .eq("id", row.id);
    return NextResponse.json({ id: row.id, error: err.message, consentRequired: err.consentRequired }, { status: 502 });
  }
}
