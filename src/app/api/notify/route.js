import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { mailer, mailConfigured } from "@/lib/mailer";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { applicationEmail, landlordEmail, maintenanceEmail, showingEmail } from "@/lib/staff-alerts";
import { decideBy, respondLink, showingAgents } from "@/lib/showings";
import { notifyLandlordAndTenants } from "@/lib/maintenance-notify";
import { alertChuck } from "@/lib/chuck-alert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FROM = "IRep Property Management <alerts@ireppm.ca>";
const HANDLED_TABLES = new Set(["showing_requests", "applications", "landlord_inquiries", "maintenance_requests"]);

function secretMatches(provided) {
  const expected = process.env.NOTIFY_WEBHOOK_SECRET;
  if (!expected || typeof provided !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function staffRecipients() {
  return (process.env.STAFF_ALERT_EMAIL || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function fetchListing(sb, listingId) {
  if (!listingId) return null;
  const { data, error } = await sb.from("listings").select("address, unit").eq("id", listingId).maybeSingle();
  if (error) console.error("[notify] listing lookup failed:", error.message);
  return data;
}

async function fetchUnit(sb, unitId) {
  if (!unitId) return null;
  const { data, error } = await sb
    .from("units")
    .select("label, property:properties(address, city)")
    .eq("id", unitId)
    .maybeSingle();
  if (error) console.error("[notify] unit lookup failed:", error.message);
  return data;
}

async function fetchRenter(sb, userId) {
  if (!userId) return null;
  const { data, error } = await sb.from("profiles").select("full_name, email, phone").eq("id", userId).maybeSingle();
  if (error) console.error("[notify] profile lookup failed:", error.message);
  return data;
}

async function buildEmail(table, record) {
  if (table === "landlord_inquiries") return landlordEmail(record);

  const sb = getSupabaseAdmin();
  if (table === "maintenance_requests") {
    return maintenanceEmail(record, await fetchUnit(sb, record.unit_id));
  }
  if (table === "showing_requests") {
    const [listing, renter, tok, vacant] = await Promise.all([
      fetchListing(sb, record.listing_id),
      fetchRenter(sb, record.user_id),
      sb.from("showing_action_tokens").select("token").eq("showing_id", record.id).maybeSingle(),
      sb.rpc("listing_is_vacant", { p_listing_id: record.listing_id }),
    ]);
    const url = tok?.data?.token ? respondLink(tok.data.token) : null;
    const isVacant = vacant?.error ? undefined : Boolean(vacant?.data);
    return showingEmail(record, listing, renter, url, isVacant, decideBy(record.preferred_date, record.preferred_time, isVacant));
  }
  const listing = await fetchListing(sb, record.listing_id);
  return applicationEmail(record, listing);
}

export async function POST(request) {
  if (!secretMatches(request.headers.get("x-webhook-secret"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { type, table, record } = payload || {};
  // A request raised to urgent or emergency after it was logged: tell Chuck again.
  if (type === "ESCALATED" && table === "maintenance_requests" && record?.id) {
    const out = await alertChuck(getSupabaseAdmin(), record, { escalated: true }).catch((err) => ({ error: String(err?.message || err) }));
    return NextResponse.json({ ok: true, chuck: out });
  }
  if (type !== "INSERT" || !HANDLED_TABLES.has(table) || !record || typeof record !== "object") {
    return NextResponse.json({ ok: true, skipped: true });
  }

  // A work order made from an approved estimate: the landlord already approved it, and the contractor
  // and staff were told by "Approve and Create Work Order", so no new-request emails.
  if (table === "maintenance_requests" && record.estimate_request_id) return NextResponse.json({ ok: true, skipped: true });

  // From here on, always answer 200 so the database webhook doesn't retry endlessly.
  try {
    // Showing requests go to the property's showing agent(s) (or the default contact) and staff.
    const agents = table === "showing_requests" ? await showingAgents(getSupabaseAdmin(), record.listing_id) : null;
    const to = agents ? [...new Set([...agents.emails, ...staffRecipients()])] : staffRecipients();
    if (!to.length) throw new Error("STAFF_ALERT_EMAIL is not set");
    if (!mailConfigured()) throw new Error("Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD)");

    const email = await buildEmail(table, record);
    const mail = mailer();
    const { error } = await mail.emails.send({ from: FROM, to, ...email });

    // New maintenance: also tell the landlord, and the tenants that it's being worked on.
    if (table === "maintenance_requests") {
      // Chuck (maintenance lead) gets his own alert with tenant contact and photo links, whoever logged it.
      try {
        await alertChuck(getSupabaseAdmin(), record);
      } catch (err) {
        console.error(`[notify] Chuck alert for ${record.id} failed:`, err?.message || err);
      }
      try {
        await notifyLandlordAndTenants(getSupabaseAdmin(), record);
      } catch (err) {
        console.error(`[notify] landlord/tenant emails for ${record.id} failed:`, err?.message || err);
      }
    }
    // Showing requests: a phone notification for Chuck too, when he's the showing agent.
    if (table === "showing_requests" && agents?.emails?.some((e) => /^chuck@ireppm\.ca$/i.test(e))) {
      try {
        const { pushTo, chuckPartnerId } = await import("@/lib/push");
        const admin = getSupabaseAdmin();
        const { data: l } = await admin.from("listings").select("address, unit").eq("id", record.listing_id).maybeSingle();
        await pushTo(admin, { partnerId: await chuckPartnerId(admin) }, { title: "New showing request", body: `${[l?.address, l?.unit].filter(Boolean).join(", ")}: ${record.preferred_date} ${record.preferred_time || ""}. Approve, decline or suggest a time.`, url: "/agent", tag: `showing-${record.id}` });
      } catch (err) {
        console.error("[notify] showing push failed:", err?.message || err);
      }
    }
    if (error) throw new Error(`Email: ${error.name || ""} ${error.message || ""}`.trim());

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(`[notify] could not send ${table} alert for ${record.id}:`, err?.message || err);
    return NextResponse.json({ ok: false, sent: false });
  }
}
