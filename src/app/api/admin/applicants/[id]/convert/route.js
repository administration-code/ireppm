import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { rematchAddress } from "@/lib/comms";
import { APPLICANT_SOURCE, applicantEmails, convertBlockers, currentLease, peopleOf } from "@/lib/applicants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

// Staff: turn an applicant added by hand into the tenancy, once the lease is signed by everyone and first
// and last are in. Uses the tenancy the signed lease already made when there is one; otherwise makes it.
// Their remembered email addresses and past emails move to the tenancy. The applicant record is kept.
//   POST { start_date }
export async function POST(request, { params }) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(body.start_date || "")) ? body.start_date : null;
  if (!start) return NextResponse.json({ error: "Add the tenancy start date." }, { status: 400 });

  const { data: a } = await sb.from("applicants").select("*").eq("id", id).maybeSingle();
  if (!a) return NextResponse.json({ error: "Applicant not found." }, { status: 404 });
  if (a.status === "converted") return NextResponse.json({ error: "Already converted.", tenancy_id: a.tenancy_id }, { status: 409 });
  const { data: leases } = await sb.from("signature_requests").select("*").eq("kind", "lease").eq("applicant_id", a.id);
  const lease = currentLease(leases);
  const blockers = convertBlockers({ ...a, move_in_date: start }, lease);
  if (blockers.length) return NextResponse.json({ error: `Not ready: ${blockers.join(" ")}` }, { status: 400 });

  const people = peopleOf(a);
  const terms = lease?.terms || {};
  let tenancyId = null;
  let made = false;

  // 1. The tenancy the signed lease already made (or a matching upcoming one on the unit).
  if (lease?.tenancy_id) {
    const { data: t } = await sb.from("tenancies").select("id, unit_id, status").eq("id", lease.tenancy_id).maybeSingle();
    if (t && t.unit_id === a.unit_id && ["upcoming", "active"].includes(t.status)) tenancyId = t.id;
  }
  if (!tenancyId) {
    const dates = [...new Set([start, terms.start_date].filter(Boolean))];
    const { data: up } = await sb.from("tenancies").select("id").eq("unit_id", a.unit_id).eq("status", "upcoming").in("start_date", dates).limit(1);
    tenancyId = up?.[0]?.id || null;
  }

  // 2. Otherwise make it, with the applicants as tenants in lease order.
  if (!tenancyId) {
    const { data: t, error } = await sb
      .from("tenancies")
      .insert({
        unit_id: a.unit_id,
        status: "upcoming",
        start_date: start,
        end_date: terms.end_date || null,
        rent: a.rent ?? (terms.rent != null ? Number(terms.rent) : null),
        rent_due_day: Number(terms.rent_due_day) || 1,
        last_month_deposit: a.last_month_deposit,
        key_deposit: Number(a.key_deposit || 0) > 0 ? a.key_deposit : null,
        application_id: a.application_id || null,
        email_service_consent: terms.email_service_consent || "Not recorded: check the Email Service Consent page of the signed lease",
        notes: lease?.envelope_id ? `Lease signed in DocuSign, envelope ${lease.envelope_id}` : "Lease signed outside the portal",
      })
      .select("id")
      .single();
    if (error) return NextResponse.json({ error: `Couldn't make the tenancy: ${error.message}` }, { status: 500 });
    tenancyId = t.id;
    made = true;
    const rows = people.map((p, i) => ({ tenancy_id: tenancyId, full_name: p.full_name, email: p.email || null, phone: p.phone || null, is_primary: i === 0 }));
    const { error: pErr } = await sb.from("tenancy_tenants").insert(rows);
    if (pErr) {
      await sb.from("tenancies").delete().eq("id", tenancyId);
      return NextResponse.json({ error: `Couldn't add the tenants: ${pErr.message}` }, { status: 500 });
    }
    if (lease) {
      const link = { tenancy_id: tenancyId };
      // Stop the signed-lease step from making a second tenancy later.
      if (lease.status === "completed" && !lease.applied_at) link.applied_at = new Date().toISOString();
      await sb.from("signature_requests").update(link).eq("id", lease.id);
    }
  }

  // 3. Fill in what the tenancy is missing, move the start date if move-in shifted, and keep the notes.
  const { data: t } = await sb.from("tenancies").select("id, start_date, rent, last_month_deposit, key_deposit, notes").eq("id", tenancyId).single();
  const extra = [
    `From the applicant record (${APPLICANT_SOURCE[a.source] || a.source}, added ${String(a.created_at).slice(0, 10)}, converted ${today()}).`,
    a.guarantor_name ? `Guarantor: ${a.guarantor_name}${a.guarantor_email ? ` (${a.guarantor_email})` : ""}.` : "",
    a.first_received_on ? `First month received ${a.first_received_on}.` : "",
    a.lmr_received_on ? `Last month's rent received ${a.lmr_received_on}.` : "",
    a.notes ? `Notes: ${a.notes}` : "",
  ].filter(Boolean).join(" ");
  const changes = { notes: [t.notes, extra].filter(Boolean).join("\n") };
  if (!made && t.start_date !== start) changes.start_date = start;
  if (t.rent == null && a.rent != null) changes.rent = a.rent;
  if (t.last_month_deposit == null && a.last_month_deposit != null) changes.last_month_deposit = a.last_month_deposit;
  if (t.key_deposit == null && Number(a.key_deposit || 0) > 0) changes.key_deposit = a.key_deposit;
  await sb.from("tenancies").update(changes).eq("id", tenancyId);
  // Any other lease for this applicant (e.g. a draft) points at the tenancy too.
  await sb.from("signature_requests").update({ tenancy_id: tenancyId }).eq("applicant_id", a.id).is("tenancy_id", null);

  // 4. Email: the remembered addresses become the tenancy's; every past email moves to its timeline.
  const { data: rules } = await sb.from("email_address_rules").select("email").eq("applicant_id", a.id);
  await sb.from("email_address_rules").update({ party_kind: "tenant", tenancy_id: tenancyId, applicant_id: null, application_id: null, unit_id: null }).eq("applicant_id", a.id);
  const { data: mail } = await sb.from("inbound_emails").select("party_email").eq("applicant_id", a.id);
  const addresses = [...new Set([...(rules || []).map((r) => r.email), ...(mail || []).map((m) => m.party_email), ...applicantEmails(a)].filter(Boolean))];
  for (const e of addresses) {
    try {
      await rematchAddress(sb, e);
    } catch (err) {
      console.error("[applicants] rematch failed:", err?.message || err);
    }
  }
  // Anything still tied to the applicant (e.g. a guarantor address with no rule) goes to the tenancy.
  const { data: u } = await sb.from("units").select("property_id").eq("id", a.unit_id).maybeSingle();
  await sb
    .from("inbound_emails")
    .update({ party_kind: "tenant", tenancy_id: tenancyId, unit_id: a.unit_id, property_id: u?.property_id || null, applicant_id: null })
    .eq("applicant_id", a.id);

  // 5. Keep the applicant record, marked converted.
  await sb.from("applicants").update({ status: "converted", tenancy_id: tenancyId, converted_at: new Date().toISOString(), move_in_date: start }).eq("id", a.id);
  return NextResponse.json({ ok: true, tenancy_id: tenancyId, made, unit_id: a.unit_id });
}
