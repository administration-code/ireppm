"use client";

import { useState } from "react";
import { docusignApi } from "@/lib/signatures";

// A draft's labelled text fields (e.g. an N4's termination date or amount), edited in place before it's
// sent, instead of deleting and re-creating it. Dates on N-forms are DD/MM/YYYY.
export default function DraftFields({ id, onSaved }) {
  const [fields, setFields] = useState(null);
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState({ text: "", tone: "" });

  async function open() {
    setMsg({ text: "", tone: "" });
    setBusy(true);
    try {
      const res = await docusignApi(`/requests/${id}`, { body: { action: "fields-get" } });
      setFields(res.fields || []);
      setValues(Object.fromEntries((res.fields || []).map((f) => [f.tabId, f.value])));
    } catch (err) {
      setMsg({ text: err.message, tone: "err" });
    }
    setBusy(false);
  }

  async function save(e) {
    e.preventDefault();
    const changes = fields.filter((f) => (values[f.tabId] ?? "") !== (f.value ?? "")).map((f) => ({ recipientId: f.recipientId, tabId: f.tabId, label: f.label, value: values[f.tabId], locked: f.locked }));
    if (!changes.length) return setFields(null);
    setBusy(true);
    try {
      await docusignApi(`/requests/${id}`, { body: { action: "fields-set", changes } });
      setMsg({ text: `Saved ${changes.length} field${changes.length === 1 ? "" : "s"} on the draft. Preview the PDF to check, then send.`, tone: "ok" });
      setFields(null);
      onSaved?.();
    } catch (err) {
      setMsg({ text: err.message, tone: "err" });
    }
    setBusy(false);
  }

  return (
    <div className="stack" style={{ gap: 8, flexBasis: "100%" }}>
      {!fields ? (
        <div>
          <button type="button" className="btn ghost sm" disabled={busy} onClick={open}>
            {busy ? "Loading…" : "Edit Fields"}
          </button>
        </div>
      ) : (
        <form className="boxed stack" style={{ gap: 10 }} onSubmit={save}>
          <b>Edit the Draft&apos;s Fields</b>
          <p className="small" style={{ margin: 0 }}>
            Changes go straight onto the DocuSign draft. Dates are DD/MM/YYYY, as on the form. Signatures and dates signed aren&apos;t listed.
          </p>
          {!fields.length ? <p className="small">No editable fields on this draft.</p> : null}
          <div className="form-grid">
            {fields.map((f) => (
              <div className="field" key={f.tabId}>
                <label htmlFor={`df-${f.tabId}`}>
                  {f.label}
                  {f.page ? <span className="small"> · p. {f.page}</span> : null}
                </label>
                {String(f.value || "").length > 60 || /Names and Address|Details|Description/i.test(f.label) ? (
                  <textarea id={`df-${f.tabId}`} rows={3} value={values[f.tabId] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.tabId]: e.target.value }))} />
                ) : (
                  <input id={`df-${f.tabId}`} value={values[f.tabId] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.tabId]: e.target.value }))} />
                )}
              </div>
            ))}
          </div>
          <div className="req-actions">
            <button type="submit" className="btn primary sm" disabled={busy}>
              {busy ? "Saving…" : "Save Fields"}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setFields(null)} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {msg.text ? <p className={`small${msg.tone === "err" ? " err" : ""}`} style={{ margin: 0 }}>{msg.text}</p> : null}
    </div>
  );
}
