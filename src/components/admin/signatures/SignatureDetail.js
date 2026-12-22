"use client";

import DraftFields from "./DraftFields";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import DeleteRecord from "@/components/admin/DeleteRecord";
import { canDeleteSignature, deleteSignatureRequest } from "@/lib/delete-records";
import { getBrowserClient } from "@/lib/supabase";
import { refreshStaffCounts } from "@/lib/admin-nav";
import SigStatus from "@/components/admin/signatures/SigStatus";
import ServePanel from "@/components/admin/signatures/ServePanel";
import MoveLease from "@/components/admin/signatures/MoveLease";
import { SIG_KIND, kindLabel, SIG_STATUS, autoReminder, docusignApi, openInTab, shortDate, waitingFor } from "@/lib/signatures";

const TENANCY_SELECT =
  "id, unit_id, start_date, rent, email_service_ok, email_service_consent, unit:units(id, label, property:properties(id, address, city, postal_code)), tenancy_tenants(full_name, email)";

async function load(id) {
  const sb = getBrowserClient();
  const { data: row, error } = await sb.from("signature_requests").select("*").eq("id", id).maybeSingle();
  if (error || !row) return { row: null, error: error ? "We couldn't load this request. Refresh to try again." : "" };
  const [events, tenancy, notice, certs, parent] = await Promise.all([
    sb.from("signature_events").select("id, event, recipient_email, occurred_at").eq("signature_request_id", id).order("occurred_at", { ascending: false }),
    row.tenancy_id ? sb.from("tenancies").select(TENANCY_SELECT).eq("id", row.tenancy_id).maybeSingle() : { data: null },
    row.notice_id ? sb.from("notices").select("*").eq("id", row.notice_id).maybeSingle() : { data: null },
    sb.from("signature_requests").select("id, title, status, terms").eq("related_request_id", id).order("created_at", { ascending: false }),
    row.related_request_id ? sb.from("signature_requests").select("id, title").eq("id", row.related_request_id).maybeSingle() : { data: null },
  ]);
  // N4 (or its certificate) whose arrears are paid: offer to void the open Certificate of Service.
  let paid = null;
  if ((row.kind === "N4" || (row.kind === "certificate_of_service" && /\(N4\)/.test(row.title || ""))) && row.tenancy_id) {
    const { data: b } = await sb.from("tenancy_balances").select("balance").eq("tenancy_id", row.tenancy_id).maybeSingle();
    if (b && Number(b.balance) <= 0.5) {
      const open = row.kind === "N4" ? (certs.data || []).filter((c) => ["draft", "sent", "delivered"].includes(c.status)) : ["draft", "sent", "delivered"].includes(row.status) ? [row] : [];
      paid = { balance: Number(b.balance), open };
    }
  }
  return { row, events: events.data || [], tenancy: tenancy.data, notice: notice.data, certs: certs.data || [], parent: parent.data, paid, error: "" };
}

const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-CA", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";

export default function SignatureDetail({ id }) {
  const router = useRouter();
  const [state, setState] = useState({ loading: true });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState({ text: "", tone: "" });
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [moving, setMoving] = useState(false);

  const reload = useCallback(() => load(id).then((d) => setState({ loading: false, ...d })), [id]);
  useEffect(() => {
    reload();
  }, [reload]);
  const [ready, setReady] = useState(false);

  // Back from DocuSign's sending screen. "Continue" there doesn't send: the portal sends it here,
  // through the API (so it's counted toward the plan's yearly limit).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const event = q.get("event") || "";
    if (!event) return;
    const lockToken = q.get("lockToken") || q.get("locktoken") || "";
    window.history.replaceState(null, "", window.location.pathname);
    // Release DocuSign's edit lock either way; nothing is sent until "Send for Signature" is clicked here.
    if (lockToken) docusignApi(`/requests/${id}`, { body: { action: "unlock", lockToken } }).catch(() => null);
    if (/^send$/i.test(event)) setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function act(action, extra = {}, done) {
    setBusy(action);
    setMessage({ text: "", tone: "" });
    try {
      const res = await docusignApi(`/requests/${id}`, { body: { action, ...extra } });
      if (done) setMessage({ text: done, tone: "ok" });
      refreshStaffCounts();
      await reload();
      return res;
    } catch (err) {
      setMessage({ text: err.message, tone: "err" });
    } finally {
      setBusy("");
    }
  }

  // The draft (or sent) document as a PDF, read straight from DocuSign.
  async function previewPdf() {
    const win = window.open("", "_blank");
    const { data } = await getBrowserClient().auth.getSession();
    const res = await fetch(`/api/docusign/request-pdf?id=${id}`, { headers: { Authorization: `Bearer ${data?.session?.access_token || ""}` } }).catch(() => null);
    if (!res?.ok) {
      win?.close();
      const out = res ? await res.json().catch(() => ({})) : {};
      return setMessage({ text: out.error || "Couldn't open the PDF.", tone: "err" });
    }
    const url = URL.createObjectURL(await res.blob());
    if (win) win.location = url;
    else window.location.href = url;
  }

  // N4 arrears paid: void its open Certificate(s) of Service.
  async function voidPaidCerts(list) {
    setBusy("paidvoid");
    setMessage({ text: "", tone: "" });
    try {
      for (const c of list) await docusignApi(`/requests/${c.id}`, { body: { action: "void", reason: "N4 arrears paid in full; notice no longer needed." } });
      setMessage({ text: `Voided ${list.length === 1 ? "the Certificate of Service" : `${list.length} Certificates of Service`}.`, tone: "ok" });
      refreshStaffCounts();
      await reload();
    } catch (err) {
      setMessage({ text: err.message, tone: "err" });
    } finally {
      setBusy("");
    }
  }

  // Hands Chuck a task to talk to whoever hasn't signed (shows in his portal, with a notification).
  async function askChuck() {
    setBusy("chuck");
    setMessage({ text: "", tone: "" });
    const { data } = await getBrowserClient().auth.getSession();
    const res = await fetch("/api/admin/tasks/follow-up", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
      body: JSON.stringify({ signature_request_id: id }),
    }).catch(() => null);
    const out = res ? await res.json().catch(() => ({})) : {};
    setBusy("");
    setMessage(res?.ok ? { text: "Task sent to Chuck. It's in his portal, and he got a notification and an email.", tone: "ok" } : { text: out.error || "That didn't go through. Try again.", tone: "err" });
    refreshStaffCounts();
  }

  async function openUrl(action, extra) {
    setMessage({ text: "", tone: "" });
    try {
      await openInTab(async () => (await docusignApi(`/requests/${id}`, { body: { action, ...extra } })).url);
    } catch (err) {
      setMessage({ text: err.message, tone: "err" });
    }
  }

  if (state.loading) return <p className="small">Loading…</p>;
  const { row, events, tenancy, notice, certs, parent } = state;
  if (!row) {
    return (
      <div className="empty">
        <h2>{state.error ? "Something went wrong" : "Request not found"}</h2>
        <p>{state.error || "It may have been removed."}</p>
        <Link className="btn ghost" href="/admin/signatures">
          Back to Signatures
        </Link>
      </div>
    );
  }

  const open = ["draft", "sent", "delivered"].includes(row.status);
  const recipients = Array.isArray(row.recipients) ? row.recipients : [];
  const isNForm = ["N1", "N4", "N5"].includes(row.kind);
  const unitId = tenancy?.unit_id || row.unit_id;

  return (
    <div className="stack" style={{ gap: 24 }}>
      <div>
        <Link className="back" href="/admin/signatures">
          ← Signatures
        </Link>
        <div className="admin-head">
          <div style={{ display: "grid", gap: 8, minWidth: 0 }}>
            <span className="eyebrow">Staff · {kindLabel(row)}</span>
            <h1 className="admin-title">{row.title}</h1>
            <p className="small">
              {[row.sent_at ? `Sent ${shortDate(row.sent_at)}` : `Created ${shortDate(row.created_at)}`, row.completed_at ? `Completed ${shortDate(row.completed_at)}` : ""]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <SigStatus status={row.status} />
        </div>
      </div>

      {row.status === "error" && row.error ? <div className="warnbox">DocuSign error: {row.error}</div> : null}
      {row.void_reason ? <div className="warnbox">Voided: {row.void_reason}</div> : null}
      {ready && row.status === "draft" ? (
        <div className="okbox stack" style={{ gap: 8 }} role="status">
          <b>Ready to send?</b>
          <span className="small">Nothing has been sent yet. Send it when you&apos;re happy with it, or check it again first.</span>
          <div className="req-actions">
            <button type="button" className="btn primary sm" disabled={Boolean(busy)} onClick={() => { setReady(false); act("send", {}, "Sent for signature through the DocuSign API."); }}>
              {busy === "send" ? "Sending…" : "Send for Signature"}
            </button>
            <button type="button" className="btn ghost sm" onClick={previewPdf}>
              Preview PDF
            </button>
            <button type="button" className="link-btn small" onClick={() => setReady(false)}>
              Not Yet
            </button>
          </div>
        </div>
      ) : null}
      {state.paid ? (
        <div className="okbox stack" style={{ gap: 8 }} role="note">
          <span>
            <b>The arrears on this N4 have been paid</b> (balance {state.paid.balance <= 0 ? `$${Math.abs(state.paid.balance).toFixed(2)} ${state.paid.balance < 0 ? "credit" : ""}` : `$${state.paid.balance.toFixed(2)}`}). It&apos;s been
            cleared from the N4 to-do lists and Chuck&apos;s Notices to Serve.
            {state.paid.open.length ? " Void its Certificate of Service so it isn't signed?" : ""}
          </span>
          {state.paid.open.length ? (
            <div className="req-actions">
              <button type="button" className="btn primary sm" disabled={Boolean(busy)} onClick={() => voidPaidCerts(state.paid.open)}>
                {busy === "paidvoid" ? "Voiding…" : state.paid.open.length === 1 ? "Void Certificate of Service" : `Void ${state.paid.open.length} Certificates`}
              </button>
              <span className="small">Voiding can&apos;t be undone.</span>
            </div>
          ) : null}
        </div>
      ) : null}
      {message.text ? (
        <div className={message.tone === "ok" ? "okbox" : "warnbox"} role="status">
          {message.text}
        </div>
      ) : null}

      <section className="boxed stack" aria-label="Actions">
        <div className="req-actions">
          {row.envelope_id ? (
            <button type="button" className={`btn ${row.status === "draft" ? "ghost" : "primary"} sm`} onClick={() => openUrl("open")}>
              {row.status === "draft" ? "Check in DocuSign" : "Open in DocuSign"}
            </button>
          ) : null}
          {row.status === "draft" && row.envelope_id ? (
            <>
              <button type="button" className="btn ghost sm" onClick={previewPdf}>
                Preview PDF
              </button>
              <PreviewAsSigner recipients={row.recipients} onOpen={(role) => openUrl("recipient-preview", { role })} />
              <button type="button" className="btn primary sm" disabled={Boolean(busy)} onClick={() => act("send", {}, "Sent for signature through the DocuSign API.")}>
                {busy === "send" ? "Sending…" : "Send for Signature"}
              </button>
            </>
          ) : null}
          {row.status === "draft" && row.envelope_id && ["lease", "N1", "N4", "N5", "certificate_of_service"].includes(row.kind) ? (
            <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => act("relayout", {}, "Field positions updated to match the latest template. Open it in DocuSign to check, then send.")}>
              {busy === "relayout" ? "Updating…" : "Update field positions"}
            </button>
          ) : null}
          {row.status === "draft" && row.envelope_id && row.kind !== "pm_contract" ? <DraftFields id={id} onSaved={reload} /> : null}
          {row.kind === "lease" && row.status === "draft" && row.envelope_id && !moving ? (
            <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => setMoving(true)}>
              Change property or unit
            </button>
          ) : null}
          {row.kind === "pm_contract" && row.status === "draft" && row.envelope_id ? (
            <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => act("pm-fields", {}, "Added (or refreshed) initials, phone numbers, the corporation and multiple-owner boxes, and the Schedule A service boxes. Open it in DocuSign to check, then send.")}>
              {busy === "pm-fields" ? "Refreshing…" : "Refresh Contract Fields"}
            </button>
          ) : null}
          {row.kind === "pm_contract" && row.status === "draft" && row.envelope_id ? (
            <p className="small" style={{ flexBasis: "100%", margin: 0 }}>
              The contract&apos;s details, initials and boxes were added when the draft was made. Check it in DocuSign, then tap Continue there (or Send for Signature here): the portal sends it.
              Refresh Contract Fields puts them back if any were moved or deleted.
            </p>
          ) : null}
          {["sent", "delivered"].includes(row.status) ? (
            <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => act("remind", {}, "Reminder sent.")}>
              {busy === "remind" ? "Sending…" : "Send reminder"}
            </button>
          ) : null}
          {["sent", "delivered"].includes(row.status) && waitingFor(row).now.length ? (
            <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={askChuck}>
              {busy === "chuck" ? "Sending…" : "Ask Chuck to Follow Up"}
            </button>
          ) : null}
          {autoReminder(row) ? (
            <p className="small" style={{ flexBasis: "100%", margin: 0 }}>
              Automatic reminders are on: DocuSign emails anyone who hasn&apos;t signed every {autoReminder(row).every} days.
              {autoReminder(row).last ? ` Last one went out about ${shortDate(autoReminder(row).last)};` : ""} next one{" "}
              {shortDate(autoReminder(row).next)}. DocuSign doesn&apos;t report these back, so the dates come from the schedule.
            </p>
          ) : null}
          {row.envelope_id ? (
            <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => act("refresh", {}, "Status refreshed.")}>
              {busy === "refresh" ? "Refreshing…" : "Refresh status"}
            </button>
          ) : null}
          {row.signed_file_path ? (
            <button type="button" className="btn ghost sm" onClick={() => openUrl("file", { which: "signed" })}>
              View signed PDF
            </button>
          ) : null}
          {row.certificate_file_path ? (
            <button type="button" className="btn ghost sm" onClick={() => openUrl("file", { which: "certificate" })}>
              View certificate
            </button>
          ) : null}
          {open && !voiding ? (
            <button type="button" className="link-btn small" onClick={() => setVoiding(true)}>
              Void
            </button>
          ) : null}
          {canDeleteSignature(row) ? (
            <span className="req-actions-end">
              <DeleteRecord
                summary={`"${row.title}"`}
                run={(r) => deleteSignatureRequest(row, r)}
                onDeleted={() => router.push("/admin/signatures")}
              />
            </span>
          ) : null}
        </div>
        {voiding ? (
          <form
            className="stack"
            style={{ gap: 8 }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!reason.trim()) return;
              await act("void", { reason }, "Envelope voided.");
              setVoiding(false);
            }}
          >
            <div className="field">
              <label htmlFor="void-reason">Reason for voiding</label>
              <input id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
            </div>
            <div className="req-actions">
              <button type="submit" className="btn primary sm" disabled={Boolean(busy) || !reason.trim()}>
                {busy === "void" ? "Voiding…" : "Void envelope"}
              </button>
              <button type="button" className="link-btn small" onClick={() => setVoiding(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : null}
        {moving ? (
          <MoveLease
            row={row}
            busy={busy}
            onCancel={() => setMoving(false)}
            onMove={async (f) => {
              const res = await act("move", f);
              if (res?.ok) {
                setMoving(false);
                setMessage({ text: `Moved to ${res.place}. The address, landlord and landlord signer are updated in DocuSign. Open it to check, then send.`, tone: "ok" });
              }
            }}
          />
        ) : null}
        <ul className="row" style={{ listStyle: "none", padding: 0, margin: 0, flexWrap: "wrap", gap: 8 }} aria-label="Related records">
          {unitId ? (
            <li>
              <Link className="btn ghost sm" href={`/admin/units/${unitId}${row.tenancy_id ? `#tenancy-${row.tenancy_id}` : ""}`}>{row.tenancy_id ? "Open tenancy" : "Open unit"}</Link>
            </li>
          ) : null}
          {row.property_id ? (
            <li>
              <Link className="btn ghost sm" href={`/admin/properties/${row.property_id}`}>Open Property</Link>
            </li>
          ) : null}
          {row.application_id ? (
            <li>
              <Link className="btn ghost sm" href="/admin/requests?tab=applications">Open Application</Link>
            </li>
          ) : null}
          {row.notice_id ? (
            <li>
              <Link className="btn ghost sm" href="/admin/notices">Open Notice</Link>
            </li>
          ) : null}
          {parent ? (
            <li>
              <Link className="btn ghost sm" href={`/admin/signatures/${parent.id}`}>For: {parent.title}</Link>
            </li>
          ) : null}
        </ul>
      </section>

      {isNForm && row.status === "completed" ? (
        <ServePanel row={row} tenancy={tenancy} notice={notice} certs={certs} onServed={reload} />
      ) : null}

      <section className="boxed stack" aria-labelledby="sig-recipients">
        <h2 id="sig-recipients" className="sub-title">
          Recipients
        </h2>
        {["sent", "delivered"].includes(row.status) && waitingFor(row).now.length ? (
          <p style={{ margin: 0 }}>
            <b>Waiting for:</b>{" "}
            {waitingFor(row)
              .now.map((p) => `${p.name} (${p.opened ? "opened it" : "hasn't opened it yet"})`)
              .join(", ")}
            {waitingFor(row).later.length ? <span className="small"> · then {waitingFor(row).later.join(", ")}</span> : null}
          </p>
        ) : null}
        {recipients.length ? (
          <ul className="sig-docs">
            {recipients.map((r, i) => (
              <li key={`${r.email}-${r.role}-${i}`}>
                <div style={{ minWidth: 0 }}>
                  <strong>{r.name}</strong> <span className="small">({r.role})</span>
                  <div className="small">{r.email}</div>
                </div>
                <div className="small" style={{ textAlign: "right" }}>
                  {SIG_STATUS[r.status] || r.status || "—"}
                  {r.delivered_at ? <div>Viewed {when(r.delivered_at)}</div> : null}
                  {r.signed_at ? <div>Signed {when(r.signed_at)}</div> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="small">No recipients recorded.</p>
        )}
      </section>

      <section className="boxed stack" aria-labelledby="sig-events">
        <h2 id="sig-events" className="sub-title">
          History
        </h2>
        {events.length ? (
          <ul className="sig-events">
            {events.map((e) => (
              <li key={e.id}>
                <span>{e.event.replace(/-/g, " ")}</span>
                <span className="small">
                  {e.recipient_email ? `${e.recipient_email} · ` : ""}
                  {when(e.occurred_at)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="small">No DocuSign events yet. Refresh status if this seems late.</p>
        )}
      </section>
    </div>
  );
}

// Opens DocuSign's preview of a draft as one signer sees it (e.g. Tenant 1), before anything is sent.
function PreviewAsSigner({ recipients, onOpen }) {
  const roles = [...new Set((Array.isArray(recipients) ? recipients : []).map((r) => r.role).filter((r) => r && !/^administration$/i.test(r)))];
  const [role, setRole] = useState(() => roles.find((r) => /^tenant 1$/i.test(r)) || roles[0] || "");
  if (!roles.length) return null;
  return (
    <span className="row" style={{ gap: 6, alignItems: "center" }}>
      {roles.length > 1 ? (
        <select aria-label="Signer to preview as" value={role} onChange={(e) => setRole(e.target.value)}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      ) : null}
      <button type="button" className="btn ghost sm" onClick={() => onOpen(role)}>
        Preview as {role}
      </button>
    </span>
  );
}
