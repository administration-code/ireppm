import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { staffFromRequest } from "@/lib/server-auth";
import { rematchAddress } from "@/lib/comms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = { tenant: "tenancy_id", unit: "unit_id", landlord: "owner_id", applicant: "application_id", partner: "partner_id", lead: "lead_id", ignored: null };

// Staff: assign an email address to a tenant, landlord, applicant, partner or landlord lead (or ignore it).
// target_id "new" with party_kind "lead" adds a new lead from the email.
// The portal remembers it and moves every email from that address onto their timeline.
//   POST { email, party_kind, target_id?, name? }
export async function POST(request) {
  const sb = getSupabaseAdmin();
  const staff = await staffFromRequest(sb, request);
  if (!staff) return NextResponse.json({ error: "Staff sign-in required." }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  if (!email.includes("@") || !(body.party_kind in KINDS)) return NextResponse.json({ error: "Choose who this is." }, { status: 400 });
  const col = KINDS[body.party_kind];
  // "Add as a new lead": make the landlord lead from the email, then assign the address to it.
  if (body.party_kind === "lead" && body.target_id === "new") {
    const { data: lead, error: leadErr } = await sb
      .from("landlord_inquiries")
      .insert({
        name: String(body.name || email.split("@")[0]).slice(0, 200),
        email,
        interest: "Email",
        message: body.subject ? `First email: ${String(body.subject).slice(0, 300)}` : "Added from Unmatched Emails.",
        status: "new",
      })
      .select("id")
      .single();
    if (leadErr) return NextResponse.json({ error: "Couldn't add the lead." }, { status: 400 });
    body.target_id = lead.id;
  }
  // "+ Add a new contractor or vendor" (e.g. a billing company, turnover cleaners): a partner record with no
  // email of its own (so it can't sign in to the agent portal); this address is linked to it by the rule.
  if (body.party_kind === "partner" && body.target_id === "new") {
    const name = String(body.new_name || body.name || email.split("@")[0]).trim().slice(0, 200);
    const { data: p, error: pErr } = await sb
      .from("partners")
      .insert({ name, company: body.new_company ? String(body.new_company).slice(0, 200) : null, trades: body.new_trade ? [String(body.new_trade).slice(0, 60)] : null, active: true, notes: `Added from Unmatched Emails (${email}).` })
      .select("id")
      .single();
    if (pErr) return NextResponse.json({ error: `Couldn't add the contractor: ${pErr.message}` }, { status: 400 });
    body.target_id = p.id;
    body.name = name;
  }
  if (col && !body.target_id) return NextResponse.json({ error: "Choose who this is." }, { status: 400 });
  const unitRule = body.party_kind === "unit";
  const rule = {
    email,
    party_kind: unitRule ? "tenant" : body.party_kind,
    tenancy_id: null,
    owner_id: null,
    application_id: null,
    partner_id: null,
    ...(body.party_kind === "lead" ? { lead_id: null } : {}),
    name: body.name ? String(body.name).slice(0, 200) : null,
    created_by: staff.id,
  };
  // An applicant added by staff (0128) comes as "m:<id>"; a website application is a plain id.
  const manual = body.party_kind === "applicant" && String(body.target_id).startsWith("m:");
  if (unitRule) rule.unit_id = body.target_id;
  else if (manual) rule.applicant_id = String(body.target_id).slice(2);
  else if (col) rule[col] = body.target_id;
  if (!unitRule) rule.unit_id = null;
  if (!manual) rule.applicant_id = null;
  let { error } = await sb.from("email_address_rules").upsert(rule, { onConflict: "email" });
  // Before migrations 0127/0128: leave out the columns that aren't there yet (only when they're empty).
  for (const c of ["applicant_id", "unit_id"]) {
    if (error && rule[c] === null && new RegExp(c).test(error.message || "")) {
      delete rule[c];
      ({ error } = await sb.from("email_address_rules").upsert(rule, { onConflict: "email" }));
    }
  }
  if (error)
    return NextResponse.json(
      { error: manual ? "Run migration 0128 to link an address to an applicant added by hand." : unitRule && /unit_id|check/.test(error.message || "") ? "Run migration 0127 to link an address to a unit." : /lead/.test(error.message || "") ? "Leads aren't switched on yet: run migration 0103." : error.message },
      { status: 400 }
    );
  try {
    const party = await rematchAddress(sb, email);
    return NextResponse.json({ ok: true, party });
  } catch (err) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
