import "server-only";
import { createEnvelope, getDocument, sendDraftEnvelope } from "@/lib/docusign";
import { buildPadEnvelope, firstPaymentDate } from "@/lib/pad-form";
import { folderFor, recordBanking, tenancySummary } from "@/lib/banking";
import { SENSITIVE_BUCKET } from "@/lib/sensitive";

// PAD sign-up (PayProp pre-authorized debit) as a DocuSign envelope, from the tenant portal or by staff.
// When it's signed, syncRequest calls padCompleted: the signed form is filed on the tenancy as Sensitive
// (never in the signed-documents bucket, never emailed to IRep), and staff are told.

// Start one for a tenant on a tenancy. { tenancyId, tenancyTenantId?, profileId?, createdBy, send }
export async function startPad(sb, { tenancyId, tenancyTenantId = null, profileId = null, createdBy = null, send = true }) {
  const t = await tenancySummary(sb, tenancyId);
  if (!t) return { error: "That tenancy wasn't found." };
  if (!["active", "notice", "upcoming"].includes(t.status)) return { error: "PAD is only for current tenancies." };
  if (t.pad_status === "active") return { error: "PAD is already set up for this home." };
  const people = t.tenancy_tenants || [];
  const signer =
    people.find((p) => tenancyTenantId && p.id === tenancyTenantId) ||
    people.find((p) => profileId && p.profile_id === profileId) ||
    people.find((p) => p.is_primary) ||
    people[0];
  if (!signer?.email || !signer?.full_name) return { error: "There's no email on file for this tenant. Add one on the tenancy first." };

  // One open PAD envelope per tenancy at a time.
  const { data: open } = await sb.from("signature_requests").select("id, status").eq("kind", "PAD").eq("tenancy_id", tenancyId).in("status", ["draft", "sent", "delivered"]).limit(1);
  if (open?.length) return { error: "A PAD form is already waiting to be signed for this home. Check your email from DocuSign.", id: open[0].id, existing: true };

  const first = firstPaymentDate(t.rent_due_day);
  const where = t.where;
  const definition = buildPadEnvelope({
    signer: { name: signer.full_name, email: signer.email },
    names: signer.full_name,
    address: where,
    city: t.city,
    province: "ON",
    postal: t.postal,
    firstPayment: first,
    dueDay: t.rent_due_day,
    emailSubject: `Please sign: pre-authorized debit for your rent (${where})`.slice(0, 100),
    emailBlurb:
      "This is PayProp's pre-authorized debit (PAD) form, so your rent comes out of your bank account automatically on the day it's due. Your details are filled in: add your bank details (they're on a cheque or in your online banking) and sign. Only you get a copy by email; IRep gets it through our secure portal.",
  });

  const { data: row, error } = await sb
    .from("signature_requests")
    .insert({
      kind: "PAD",
      title: `PAD: ${where}`,
      status: "draft",
      tenancy_id: tenancyId,
      unit_id: t.unit_id,
      property_id: t.propertyId,
      recipients: [{ name: signer.full_name, email: signer.email, role: "Tenant" }],
      terms: { type: "pad", first_payment: first, due_day: t.rent_due_day, tenancy_tenant_id: signer.id, signer_profile_id: signer.profile_id || null },
      email_subject: definition.emailSubject,
      sent_by: createdBy,
    })
    .select("id")
    .single();
  if (error) return { error: /signature_requests_kind_check/.test(error.message || "") ? "Run migration 0137 first." : error.message };

  try {
    const env = await createEnvelope(definition);
    await sb.from("signature_requests").update({ envelope_id: env.envelopeId }).eq("id", row.id);
    if (send) await sendDraftEnvelope(env.envelopeId);
    const now = new Date().toISOString();
    await sb.from("signature_requests").update({ status: send ? "sent" : "draft", sent_at: send ? now : null, status_changed_at: now, error: null }).eq("id", row.id);
    return { ok: true, id: row.id, status: send ? "sent" : "draft", first_payment: first, signer: signer.full_name };
  } catch (err) {
    await sb.from("signature_requests").update({ status: "error", error: err.message, status_changed_at: new Date().toISOString() }).eq("id", row.id);
    return { error: err.message, id: row.id };
  }
}

// Signed: file the PDF on the tenancy as Sensitive and notify. Runs once per envelope.
export async function padCompleted(sb, row) {
  if (row.terms?.filed) return { ok: true, already: true };
  const pdf = await getDocument(row.envelope_id, "combined");
  const path = `${folderFor("pad", row.tenancy_id)}${crypto.randomUUID()}.pdf`;
  const { error } = await sb.storage.from(SENSITIVE_BUCKET).upload(path, pdf, { contentType: "application/pdf", upsert: false });
  if (error) throw new Error(`Couldn't file the signed PAD form: ${error.message}`);
  const signer = (row.recipients || [])[0] || {};
  const out = await recordBanking(sb, {
    kind: "pad",
    tenancyId: row.tenancy_id,
    source: "docusign",
    path,
    type: "application/pdf",
    size: pdf.length,
    signatureRequestId: row.id,
    user: row.terms?.signer_profile_id ? { id: row.terms.signer_profile_id } : null,
    senderName: signer.name || null,
    senderEmail: signer.email || null,
  });
  if (out.error) throw new Error(out.error);
  await sb.from("signature_requests").update({ terms: { ...(row.terms || {}), filed: true, filed_at: new Date().toISOString() } }).eq("id", row.id);
  return { ok: true };
}
