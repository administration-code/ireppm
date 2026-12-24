import "server-only";
import { createPrivateKey } from "node:crypto";
import { SignJWT } from "jose";
import { TEMPLATES } from "@/lib/docusign-templates";
import { IREP_SIGNER } from "@/lib/lease-defaults";

// DocuSign eSignature REST client using JWT grant. Server routes only.

const SCOPES = "signature impersonation";
const env = (k) => (process.env[k] || "").trim();

export function isConfigured() {
  return ["DOCUSIGN_INTEGRATION_KEY", "DOCUSIGN_USER_ID", "DOCUSIGN_ACCOUNT_ID", "DOCUSIGN_BASE_URI", "DOCUSIGN_OAUTH_BASE", "DOCUSIGN_PRIVATE_KEY"].every(
    (k) => env(k)
  );
}

const oauthHost = () => env("DOCUSIGN_OAUTH_BASE").replace(/^https?:\/\//, "").replace(/\/+$/, "");

function apiBase() {
  const base = env("DOCUSIGN_BASE_URI").replace(/\/+$/, "").replace(/\/restapi.*$/, "");
  return `${base}/restapi/v2.1/accounts/${env("DOCUSIGN_ACCOUNT_ID")}`;
}

export class DocuSignError extends Error {
  constructor(message, { status, code, consentRequired } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.consentRequired = Boolean(consentRequired);
  }
}

// URL an admin opens once to let the integration act for the DocuSign user.
export function consentUrl() {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env("DOCUSIGN_INTEGRATION_KEY"),
    redirect_uri: "https://ireppm.ca/api/docusign/callback",
  });
  return `https://${oauthHost()}/oauth/auth?${params}&scope=signature%20impersonation`;
}

let cached = { token: "", expires: 0 };

async function getToken() {
  if (!isConfigured()) throw new DocuSignError("DocuSign isn't set up yet.", { code: "not_configured" });
  if (cached.token && Date.now() < cached.expires - 60_000) return cached.token;

  const pem = env("DOCUSIGN_PRIVATE_KEY").replace(/\\n/g, "\n");
  const key = createPrivateKey(pem);
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: SCOPES })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(env("DOCUSIGN_INTEGRATION_KEY"))
    .setSubject(env("DOCUSIGN_USER_ID"))
    .setAudience(oauthHost())
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);

  const res = await fetch(`https://${oauthHost()}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const consentRequired = body.error === "consent_required";
    throw new DocuSignError(
      consentRequired
        ? "DocuSign needs one-time consent before it can send for IRep."
        : `DocuSign sign-in failed: ${body.error_description || body.error || res.status}`,
      { status: res.status, code: body.error, consentRequired }
    );
  }
  cached = { token: body.access_token, expires: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cached.token;
}

export async function ds(path, { method = "GET", body, binary = false, accept, headers: extra } = {}) {
  const token = await getToken();
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept || (binary ? "application/pdf" : "application/json"),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(extra || {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new DocuSignError(err.message || `DocuSign returned ${res.status}`, { status: res.status, code: err.errorCode });
  }
  if (binary) return Buffer.from(await res.arrayBuffer());
  const out = res.status === 204 ? {} : await res.json().catch(() => ({}));
  // Every envelope sent through the API counts toward the plan's yearly limit (Today page).
  const sentNow = body?.status === "sent" && ((method === "POST" && path === "/envelopes") || (method === "PUT" && /^\/envelopes\/[0-9a-f-]{36}$/i.test(path)));
  if (sentNow) {
    const id = method === "POST" ? out?.envelopeId : path.split("/")[2];
    if (id) await import("@/lib/docusign-usage").then((m) => m.recordSend(id)).catch(() => null);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------
let templateCache = { at: 0, list: null };

async function listTemplates() {
  if (templateCache.list && Date.now() - templateCache.at < 5 * 60_000) return templateCache.list;
  const data = await ds("/templates?count=200&order_by=name");
  templateCache = { at: Date.now(), list: data.envelopeTemplates || [] };
  return templateCache.list;
}

export async function resolveTemplateId(key) {
  const t = TEMPLATES[key];
  if (!t) return null;
  if (env(t.env)) return env(t.env);
  const list = await listTemplates();
  const found = t.names.map((n) => list.find((x) => x.name === n)).find(Boolean);
  return found?.templateId || null;
}

export async function resolveTemplates(keys) {
  const entries = await Promise.all(keys.map(async (k) => [k, await resolveTemplateId(k)]));
  return Object.fromEntries(entries);
}

export async function templateStatus() {
  if (!isConfigured()) return { connected: false, reason: "not_configured", templates: {} };
  try {
    const ids = await resolveTemplates(Object.keys(TEMPLATES));
    return { connected: true, templates: Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, Boolean(v)])) };
  } catch (err) {
    return { connected: false, reason: err.consentRequired ? "consent_required" : "error", message: err.message, templates: {} };
  }
}

export async function templateRecipients(templateId) {
  return ds(`/templates/${templateId}/recipients?include_tabs=true`);
}

// ---------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------
// Every template has an "Administration" copy (IRep's signing officer gets a copy; he never signs).
// The templates' saved address is out of date, so after creating an envelope from a template we point that
// copy at IREP_SIGNER.email. (Passing it as a template role would add him as a signer instead.) To do that
// before anything goes out, template envelopes are always created as drafts, fixed, then sent if asked.
async function fixAdminCopy(id) {
  const data = await ds(`/envelopes/${id}/recipients`);
  const cc = (data?.carbonCopies || []).filter((r) => r.roleName === "Administration" && r.email !== IREP_SIGNER.email);
  if (!cc.length) return;
  await ds(`/envelopes/${id}/recipients`, {
    method: "PUT",
    body: { carbonCopies: cc.map((r) => ({ recipientId: r.recipientId, name: IREP_SIGNER.name, email: IREP_SIGNER.email })) },
  });
}

// Automatic reminders: DocuSign re-emails anyone who hasn't signed REMIND_AFTER days after sending,
// then every REMIND_EVERY days. The envelope's expiry settings are kept as they are.
export const REMIND_AFTER = 2;
export const REMIND_EVERY = 2;
export async function applyReminderSchedule(id) {
  const current = await ds(`/envelopes/${id}/notification`).catch(() => null);
  await ds(`/envelopes/${id}/notification`, {
    method: "PUT",
    body: {
      useAccountDefaults: "false",
      reminders: { reminderEnabled: "true", reminderDelay: String(REMIND_AFTER), reminderFrequency: String(REMIND_EVERY) },
      ...(current?.expirations ? { expirations: current.expirations } : {}),
    },
  });
}

export async function createEnvelope(definition) {
  if (!definition?.templateId) {
    const made = await ds("/envelopes", { method: "POST", body: definition });
    await applyReminderSchedule(made.envelopeId).catch((err) => console.error("[docusign] reminders not set:", err?.message || err));
    return made;
  }
  const send = definition.status === "sent";
  const env = await ds("/envelopes", { method: "POST", body: { ...definition, status: "created" } });
  await fixAdminCopy(env.envelopeId);
  await applyReminderSchedule(env.envelopeId).catch((err) => console.error("[docusign] reminders not set:", err?.message || err));
  if (send) {
    await removeEmptyRecipients(env.envelopeId);
    await ds(`/envelopes/${env.envelopeId}`, { method: "PUT", body: { status: "sent" } });
  }
  return env;
}
export const getEnvelope = (id) => ds(`/envelopes/${id}`);
export const getRecipients = (id, includeTabs = false) =>
  ds(`/envelopes/${id}/recipients${includeTabs ? "?include_tabs=true" : ""}`);
export const getDocument = (id, which) => ds(`/envelopes/${id}/documents/${which}`, { binary: true });

// Template roles we didn't fill (unused tenant slots, no guarantor) stay on a draft envelope as
// blank placeholders, and DocuSign then refuses to send ("missing valid contact information").
export async function removeEmptyRecipients(id) {
  const data = await getRecipients(id);
  const groups = ["signers", "carbonCopies", "certifiedDeliveries", "agents", "editors", "intermediaries", "inPersonSigners"];
  const body = {};
  for (const g of groups) {
    const empty = (data?.[g] || []).filter((r) => !String(r.email || "").trim()).map((r) => ({ recipientId: r.recipientId }));
    if (empty.length) body[g] = empty;
  }
  if (Object.keys(body).length) await ds(`/envelopes/${id}/recipients`, { method: "DELETE", body });
  return body;
}

// A template role that comes with a preset recipient (e.g. Chuck's old Gmail on "Delivery By") gets a
// second, field-less recipient when we fill the role with a different email. Keep the template's
// recipient (it has the fields), give it the right name/email (and embedded-signing id), delete the
// extra, and put our field values on the kept recipient. Draft (created) envelopes only.
export async function mergeRoleRecipient(id, roleName, { name, email, clientUserId } = {}, tabs = {}) {
  const data = await getRecipients(id, true);
  const same = (data?.signers || []).filter((r) => r.roleName === roleName);
  if (!same.length) return null;
  const count = (r) => Object.values(r.tabs || {}).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
  const keep = same.slice().sort((a, b) => count(b) - count(a))[0];
  const extras = same.filter((r) => r.recipientId !== keep.recipientId);
  const embed = clientUserId || keep.clientUserId || extras.find((r) => r.clientUserId)?.clientUserId;
  if (extras.length) await ds(`/envelopes/${id}/recipients`, { method: "DELETE", body: { signers: extras.map((r) => ({ recipientId: r.recipientId })) } });
  const update = { recipientId: keep.recipientId };
  if (name && keep.name !== name) update.name = name;
  if (email && String(keep.email).toLowerCase() !== String(email).toLowerCase()) update.email = email;
  if (embed && keep.clientUserId !== embed) update.clientUserId = embed;
  if (Object.keys(update).length > 1) await ds(`/envelopes/${id}/recipients`, { method: "PUT", body: { signers: [update] } });
  // Field values meant for the role (they landed on the deleted extra, if there was one).
  if (extras.length) {
    const byLabel = (list) => Object.fromEntries((list || []).map((t) => [t.tabLabel, t]));
    const text = byLabel(tabs.textTabs);
    const checks = byLabel(tabs.checkboxTabs);
    const textTabs = (keep.tabs?.textTabs || []).filter((t) => text[t.tabLabel]).map((t) => ({ tabId: t.tabId, value: text[t.tabLabel].value, ...(text[t.tabLabel].locked ? { locked: text[t.tabLabel].locked } : {}) }));
    const checkboxTabs = (keep.tabs?.checkboxTabs || []).filter((t) => checks[t.tabLabel]).map((t) => ({ tabId: t.tabId, selected: "true", ...(checks[t.tabLabel].locked ? { locked: checks[t.tabLabel].locked } : {}) }));
    const body = {};
    if (textTabs.length) body.textTabs = textTabs;
    if (checkboxTabs.length) body.checkboxTabs = checkboxTabs;
    if (Object.keys(body).length) await ds(`/envelopes/${id}/recipients/${keep.recipientId}/tabs`, { method: "PUT", body });
  }
  return keep.recipientId;
}

// Adds fields to a draft envelope, by role: { "Role Name": { initialHereTabs: [...], ... } }.
// Tabs whose label is already on that recipient are skipped, so running it twice adds nothing.
// With `replace` (a regex of tab labels), matching tabs are removed first and added fresh.
export async function addTabsByRole(id, byRole, { replace } = {}) {
  let data = await getRecipients(id, true);
  if (replace) {
    for (const r of data?.signers || []) {
      const body = {};
      for (const [kind, list] of Object.entries(r.tabs || {})) {
        if (!Array.isArray(list)) continue;
        const ours = list.filter((t) => t?.tabId && replace.test(String(t.tabLabel || ""))).map((t) => ({ tabId: t.tabId }));
        if (ours.length) body[kind] = ours;
      }
      if (Object.keys(body).length) await ds(`/envelopes/${id}/recipients/${r.recipientId}/tabs`, { method: "DELETE", body });
    }
    data = await getRecipients(id, true);
  }
  const added = [];
  for (const r of data?.signers || []) {
    const tabs = byRole?.[r.roleName];
    if (!tabs) continue;
    const have = new Set(Object.values(r.tabs || {}).flat().map((t) => t?.tabLabel).filter(Boolean));
    const body = Object.fromEntries(
      Object.entries(tabs)
        .map(([k, v]) => [k, (v || []).filter((t) => !have.has(t.tabLabel))])
        .filter(([, v]) => v.length)
    );
    if (Object.keys(body).length) {
      await ds(`/envelopes/${id}/recipients/${r.recipientId}/tabs`, { method: "POST", body });
      added.push(`${r.roleName}: ${Object.values(body).flat().length}`);
    }
  }
  return added;
}

// Locks every data field (text, boxes, lists) on the matching roles of a draft envelope, so what IRep
// prefilled can't be changed when signing. Signature, initial and date-signed fields are left alone.
const DATA_GROUPS = ["textTabs", "checkboxTabs", "listTabs", "numberTabs", "dateTabs", "emailTabs", "emailAddressTabs", "noteTabs", "zipTabs", "formulaTabs", "companyTabs", "titleTabs", "fullNameTabs", "firstNameTabs", "lastNameTabs"];
export async function lockRoleTabs(id, roleRe) {
  const data = await getRecipients(id, true);
  let locked = 0;
  for (const r of data?.signers || []) {
    if (!roleRe.test(String(r.roleName || ""))) continue;
    const body = {};
    for (const g of DATA_GROUPS) {
      const list = (r.tabs?.[g] || []).filter((t) => t?.tabId && String(t.locked) !== "true").map((t) => ({ tabId: t.tabId, locked: "true" }));
      if (list.length) body[g] = list;
    }
    const radios = (r.tabs?.radioGroupTabs || []).filter((g) => (g.radios || []).some((x) => String(x.locked) !== "true"));
    if (radios.length) body.radioGroupTabs = radios.map((g) => ({ groupName: g.groupName, documentId: g.documentId, radios: (g.radios || []).map((x) => ({ ...x, locked: "true" })) }));
    if (Object.keys(body).length) {
      await ds(`/envelopes/${id}/recipients/${r.recipientId}/tabs`, { method: "PUT", body });
      locked += Object.values(body).flat().length;
    }
  }
  return locked;
}

// DocuSign hides a later signer's field values from earlier signers, so values IRep fills on the landlord
// (routing order 2) showed blank to the tenants (routing order 1). Move every locked, filled text field and
// ticked box (except a signer's own consent boxes) onto sender-owned prefill fields at the same spot: every
// recipient sees those from the start, and nobody can change them. Draft envelopes only. If DocuSign
// refuses the prefill fields, the originals stay where they were.
const PREFILL_STYLE = ["documentId", "pageNumber", "xPosition", "yPosition", "width", "height", "font", "fontSize", "fontColor", "bold", "italic", "underline", "tabLabel"];
export async function moveFilledTabsToPrefill(id, { roles = /./, keepBoxes = /^consent/i } = {}) {
  const data = await getRecipients(id, true);
  const byDoc = {};
  const remove = {};
  for (const r of data?.signers || []) {
    if (!roles.test(String(r.roleName || ""))) continue;
    const pick = (t) => Object.fromEntries(PREFILL_STYLE.filter((k) => t[k] !== undefined && t[k] !== null && t[k] !== "").map((k) => [k, String(t[k])]));
    for (const t of r.tabs?.textTabs || []) {
      if (!t?.tabId || String(t.locked) !== "true" || !String(t.value ?? "").trim() || t.xPosition === undefined) continue;
      ((byDoc[t.documentId] ||= { textTabs: [], checkboxTabs: [] }).textTabs).push({ ...pick(t), value: String(t.value) });
      ((remove[r.recipientId] ||= { textTabs: [], checkboxTabs: [] }).textTabs).push({ tabId: t.tabId });
    }
    for (const t of r.tabs?.checkboxTabs || []) {
      if (!t?.tabId || String(t.selected) !== "true" || String(t.locked) !== "true" || keepBoxes.test(String(t.tabLabel || "")) || t.xPosition === undefined) continue;
      ((byDoc[t.documentId] ||= { textTabs: [], checkboxTabs: [] }).checkboxTabs).push({ ...pick(t), selected: "true" });
      ((remove[r.recipientId] ||= { textTabs: [], checkboxTabs: [] }).checkboxTabs).push({ tabId: t.tabId });
    }
  }
  let moved = 0;
  for (const [doc, tabs] of Object.entries(byDoc)) {
    const prefillTabs = Object.fromEntries(Object.entries(tabs).filter(([, v]) => v.length));
    const out = await ds(`/envelopes/${id}/documents/${doc}/tabs`, { method: "POST", body: { prefillTabs } });
    const bad = Object.values(out?.prefillTabs || {}).flat().filter((t) => t?.errorDetails);
    if (bad.length) throw new Error(`Prefill fields refused: ${bad[0].errorDetails.message}`);
    moved += Object.values(prefillTabs).flat().length;
  }
  for (const [rid, body] of Object.entries(remove)) {
    const del = Object.fromEntries(Object.entries(body).filter(([, v]) => v.length));
    if (Object.keys(del).length) await ds(`/envelopes/${id}/recipients/${rid}/tabs`, { method: "DELETE", body: del });
  }
  return moved;
}

// After moveFilledTabsToPrefill: delete the locked fields left blank (a text field IRep didn't fill, a box it
// left unticked). Nobody can type in them, and they'd only sit under or beside the shared prefill fields.
// Unlocked fields (e.g. a leasing-only landlord's notice address) and signing fields stay.
export async function removeBlankLockedTabs(id, { roles = /./, keepBoxes = /^consent/i, keepText = null } = {}) {
  const data = await getRecipients(id, true);
  let removed = 0;
  for (const r of data?.signers || []) {
    if (!roles.test(String(r.roleName || ""))) continue;
    const textTabs = (r.tabs?.textTabs || [])
      .filter((t) => t?.tabId && String(t.locked) === "true" && !String(t.value ?? "").trim() && !(keepText && keepText.test(String(t.tabLabel || ""))))
      .map((t) => ({ tabId: t.tabId }));
    const checkboxTabs = (r.tabs?.checkboxTabs || [])
      .filter((t) => t?.tabId && String(t.locked) === "true" && String(t.selected) !== "true" && !keepBoxes.test(String(t.tabLabel || "")))
      .map((t) => ({ tabId: t.tabId }));
    const body = Object.fromEntries(Object.entries({ textTabs, checkboxTabs }).filter(([, v]) => v.length));
    if (!Object.keys(body).length) continue;
    await ds(`/envelopes/${id}/recipients/${r.recipientId}/tabs`, { method: "DELETE", body });
    removed += textTabs.length + checkboxTabs.length;
  }
  return removed;
}

// The sender-owned prefill text fields on a draft, per document: [{ documentId, tabId, tabLabel, value, pageNumber }].
export async function getPrefillTextTabs(id) {
  const docs = await ds(`/envelopes/${id}/documents`);
  const out = [];
  for (const d of docs?.envelopeDocuments || []) {
    if (!/^\d+$/.test(String(d.documentId))) continue;
    const t = await ds(`/envelopes/${id}/documents/${d.documentId}/tabs`).catch(() => null);
    for (const x of t?.prefillTabs?.textTabs || []) out.push({ ...x, documentId: d.documentId });
  }
  return out;
}
export const setPrefillTextTabs = (id, documentId, textTabs) => ds(`/envelopes/${id}/documents/${documentId}/tabs`, { method: "PUT", body: { prefillTabs: { textTabs } } });

// One page of an envelope's document as a PNG (for checking where fields sit).
export const pageImage = (id, page, doc = "1", dpi = 72) =>
  ds(`/envelopes/${id}/documents/${doc}/pages/${page}/page_image?dpi=${dpi}&max_width=${Math.round(8.5 * dpi)}`, { binary: true, accept: "image/png" });

export const sendDraftEnvelope = (id) => ds(`/envelopes/${id}`, { method: "PUT", body: { status: "sent" } });

// After "Continue" in DocuSign's sending screen the draft is locked: release it with the lock token
// DocuSign put on the return link, so the portal can send it through the API.
export async function releaseLock(id, lockToken) {
  if (!lockToken) return;
  await ds(`/envelopes/${id}/lock`, { method: "DELETE", headers: { "X-DocuSign-Edit": JSON.stringify({ LockToken: lockToken }) } }).catch((err) => {
    if (!/not locked|LOCK_NOT_FOUND|ENVELOPE_NOT_LOCKED/i.test(err?.message || err?.code || "")) throw err;
  });
}

// DocuSign's sending screen, for checking and editing a draft. Its Send button doesn't send: it comes
// back to the portal (event=Send), which sends through the API, so every envelope goes out (and is
// counted) through the API.
export async function senderViewUrl(id, returnUrl) {
  const data = await ds(`/envelopes/${id}/views/sender`, {
    method: "POST",
    body: {
      returnUrl,
      viewAccess: "envelope",
      // Opens on the document itself (fields and all) so it can be read before Continue.
      settings: { startingScreen: "Tagger", sendButtonAction: "redirect", backButtonAction: "redirect", showDiscardAction: "false" },
    },
  });
  return data.url;
}

export async function consoleViewUrl(id, returnUrl) {
  const data = await ds("/views/console", { method: "POST", body: { envelopeId: id, returnUrl } });
  return data.url;
}

export async function resendEnvelope(id) {
  const recipients = await getRecipients(id);
  return ds(`/envelopes/${id}/recipients?resend_envelope=true`, { method: "PUT", body: recipients });
}

export const voidEnvelope = (id, reason) =>
  ds(`/envelopes/${id}`, { method: "PUT", body: { status: "voided", voidedReason: reason || "Voided by IRep staff" } });

// Flatten DocuSign's recipient groups into the summary stored on signature_requests.
export function summarizeRecipients(data) {
  const groups = ["signers", "carbonCopies", "certifiedDeliveries", "agents", "editors", "intermediaries", "inPersonSigners"];
  return groups
    .flatMap((g) => data?.[g] || [])
    .map((r) => ({
      recipient_id: r.recipientId,
      role: r.roleName || "",
      name: r.name || r.signerName || "",
      email: r.email || "",
      routing_order: Number(r.routingOrder) || null,
      status: r.status || "",
      signed_at: r.signedDateTime || null,
      delivered_at: r.deliveredDateTime || null,
      declined_reason: r.declinedReason || null,
    }))
    .sort((a, b) => (a.routing_order || 0) - (b.routing_order || 0));
}
