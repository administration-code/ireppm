import "server-only";
import { ds, getRecipients, summarizeRecipients } from "@/lib/docusign";
import { syncRequest } from "@/lib/signatures-server";

// Keeps the Signatures list in step with DocuSign:
//  1. every open request (draft, sent, opened) gets its latest status and signers;
//  2. any draft or out-for-signature envelope made directly in DocuSign is added to the list.
const OPEN = ["draft", "sent", "delivered"];
const FROM_DS = { created: "draft", sent: "sent", delivered: "delivered", signed: "delivered", completed: "completed", declined: "declined", voided: "voided" };
const LOOKBACK_DAYS = 150;

function kindOf(subject) {
  const s = String(subject || "");
  if (/management\s+contract/i.test(s)) return "pm_contract";
  if (/certificate of service/i.test(s)) return "certificate_of_service";
  const n = /\b(N1|N4|N5|N9|N11)\b/.exec(s);
  if (n) return n[1];
  if (/lease/i.test(s)) return "lease";
  return "other";
}
const cleanTitle = (subject) =>
  String(subject || "DocuSign envelope")
    .replace(/^(please sign|complete with docusign)\s*:\s*/i, "")
    .trim()
    .slice(0, 200);

export async function syncOutstanding(sb) {
  const result = { updated: 0, imported: 0, errors: [] };

  const { data: open } = await sb.from("signature_requests").select("*").in("status", OPEN).not("envelope_id", "is", null);
  for (const row of open || []) {
    try {
      const fresh = await syncRequest(sb, row);
      if (fresh?.status !== row.status) result.updated += 1;
    } catch (err) {
      result.errors.push(`${row.title}: ${err.message}`);
    }
  }

  const from = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10);
  // Drafts: only what's in DocuSign's Drafts folder (deleted drafts still report "created").
  // Out for signature: anything sent or opened and not yet finished.
  const [drafts, out] = await Promise.all([
    ds(`/envelopes?from_date=${from}&folder_ids=drafts&count=200`),
    ds(`/envelopes?from_date=${from}&status=sent,delivered&count=200`),
  ]);
  const seen = new Set();
  const envelopes = [...(drafts.envelopes || []), ...(out.envelopes || [])].filter((e) => !seen.has(e.envelopeId) && seen.add(e.envelopeId));
  if (!envelopes.length) return result;

  const { data: known } = await sb
    .from("signature_requests")
    .select("envelope_id")
    .in("envelope_id", envelopes.map((e) => e.envelopeId));
  const have = new Set((known || []).map((r) => r.envelope_id));

  for (const env of envelopes) {
    if (have.has(env.envelopeId)) continue;
    let recipients = [];
    try {
      recipients = summarizeRecipients(await getRecipients(env.envelopeId));
    } catch {
      /* listed without signers */
    }
    const status = FROM_DS[env.status] || "draft";
    const { error } = await sb.from("signature_requests").insert({
      kind: kindOf(env.emailSubject),
      title: cleanTitle(env.emailSubject),
      envelope_id: env.envelopeId,
      status,
      recipients,
      email_subject: env.emailSubject || null,
      terms: { imported: true },
      sent_at: env.sentDateTime || null,
      status_changed_at: env.statusChangedDateTime || null,
      created_at: env.createdDateTime || undefined,
    });
    if (error) result.errors.push(`${env.emailSubject}: ${error.message}`);
    else result.imported += 1;
  }
  return result;
}

// Turns on automatic reminders for envelopes out for signature that don't have them yet
// (sent before reminders were automated, or made straight in DocuSign). Runs with the daily job.
// Contracts and leases signed straight in DocuSign and linked to the portal afterwards (terms.imported)
// have no saved copy: save the signed PDF and certificate, a few a day. Status and follow-ups are untouched.
export async function saveImportedFiles(sb) {
  const { saveFiles } = await import("@/lib/signatures-server");
  const { data: rows } = await sb
    .from("signature_requests")
    .select("*")
    .eq("status", "completed")
    .is("signed_file_path", null)
    .not("envelope_id", "is", null)
    .in("kind", ["pm_contract", "lease", "lease_amendment"])
    .contains("terms", { imported: true })
    .order("completed_at", { ascending: false })
    .limit(15);
  const result = { saved: 0, errors: 0 };
  for (const row of rows || []) {
    try {
      const changes = await saveFiles(sb, row);
      if (Object.keys(changes).length) await sb.from("signature_requests").update(changes).eq("id", row.id);
      result.saved += 1;
    } catch (err) {
      console.error("[docusign] saving imported files failed:", row.envelope_id, err?.message || err);
      result.errors += 1;
    }
  }
  return result;
}

export async function ensureAutoReminders(sb) {
  const { applyReminderSchedule, REMIND_AFTER, REMIND_EVERY } = await import("@/lib/docusign");
  const { data: open } = await sb
    .from("signature_requests")
    .select("id, envelope_id, terms")
    .in("status", ["sent", "delivered"])
    .not("envelope_id", "is", null);
  const result = { set: 0, errors: 0 };
  for (const row of open || []) {
    if (row.terms?.auto_reminders) continue;
    try {
      await applyReminderSchedule(row.envelope_id);
      await sb
        .from("signature_requests")
        .update({ terms: { ...(row.terms || {}), auto_reminders: `${REMIND_AFTER}/${REMIND_EVERY}` } })
        .eq("id", row.id);
      result.set += 1;
    } catch (err) {
      console.error("[docusign] auto reminders failed:", row.envelope_id, err?.message || err);
      result.errors += 1;
    }
  }
  return result;
}
