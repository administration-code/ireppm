"use client";

import { useCallback, useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { prettyDate, sortTenants } from "@/lib/admin-properties";

const KINDS = {
  signed_lease: "Signed lease",
  lease_amendment: "Lease amendment or addendum",
  owner_lease: "Owner's original lease (before IRep)",
  notice: "Notice or letter",
  move_in_out: "Move-in or move-out record",
  other: "Other",
};
const ACCEPT = ".pdf,.doc,.docx,.jpg,.jpeg,.png,.heic,.webp";
const MIME = { pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", webp: "image/webp" };
const blank = () => ({ title: "", kind: "signed_lease", tenancy_id: "", doc_date: "", notes: "" });

async function api(method, body, query = "") {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch(`/api/admin/tenancy-docs${query}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || "That didn't work. Try again.");
  return out;
}

const tenancyName = (t) =>
  `${sortTenants(t.tenancy_tenants || []).map((p) => p.full_name).filter(Boolean).join(", ") || "No tenants recorded"} (${prettyDate(t.start_date)}${
    t.status === "ended" ? ` to ${prettyDate(t.move_out_date || t.end_date)}` : ""
  })`;

// Staff: past signed leases and other non-sensitive files for a unit that don't need a signature.
// ID and other sensitive files go in "ID and Sensitive Documents" instead.
export default function TenancyDocuments({ unitId, tenancies = [] }) {
  const [state, setState] = useState(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [file, setFile] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState({ kind: "", text: "" });

  const load = useCallback(async () => {
    try {
      setState(await api("GET", null, `?unit=${unitId}`));
    } catch (e) {
      setState({ docs: [], error: e.message });
    }
  }, [unitId]);
  useEffect(() => {
    load();
  }, [load]);

  const byTenancy = Object.fromEntries(tenancies.map((t) => [t.id, t]));
  const set = (k) => (e) => (editing ? setEditing((f) => ({ ...f, [k]: e.target.value })) : setForm((f) => ({ ...f, [k]: e.target.value })));

  function pick(e) {
    const f = e.target.files?.[0] || null;
    setFile(f);
    if (f && !form.title) setForm((s) => ({ ...s, title: f.name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ") }));
  }

  async function save(e) {
    e.preventDefault();
    setMsg({ kind: "", text: "" });
    if (!file) return setMsg({ kind: "err", text: "Choose the file." });
    if (!form.title.trim()) return setMsg({ kind: "err", text: "Give the document a title." });
    setBusy(true);
    try {
      const type = file.type || MIME[file.name.split(".").pop().toLowerCase()] || "";
      const meta = { unit_id: unitId, file_name: file.name, type, size: file.size };
      const prep = await api("POST", { action: "prepare", ...meta });
      const put = await fetch(prep.upload_url, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "false" }, body: file });
      if (!put.ok) throw new Error("The file didn't upload. Try again.");
      await api("POST", { action: "save", ...meta, path: prep.path, ...form });
      setForm(blank());
      setFile(null);
      setAdding(false);
      setMsg({ kind: "ok", text: "Saved." });
      load();
    } catch (err) {
      setMsg({ kind: "err", text: err.message });
    }
    setBusy(false);
  }

  async function update(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("POST", { action: "update", ...editing });
      setEditing(null);
      load();
    } catch (err) {
      setMsg({ kind: "err", text: err.message });
    }
    setBusy(false);
  }

  async function remove(d) {
    if (!window.confirm(`Delete "${d.title}" permanently? It can't be recovered.`)) return;
    try {
      await api("POST", { action: "delete", id: d.id });
      load();
    } catch (err) {
      setMsg({ kind: "err", text: err.message });
    }
  }

  async function view(d, download = false) {
    const tab = download ? null : window.open("about:blank", "_blank");
    try {
      const { url } = await api("GET", null, `?view=${d.id}${download ? "&download=1" : ""}`);
      if (download) window.location.href = url;
      else if (tab) {
        tab.opener = null;
        tab.location.href = url;
      }
    } catch (err) {
      tab?.close();
      setMsg({ kind: "err", text: err.message });
    }
  }

  const fields = (f, onSubmit, submitLabel, withFile) => (
    <form className="stack" style={{ gap: 10 }} onSubmit={onSubmit} noValidate>
      {withFile ? (
        <div className="field">
          <label htmlFor={`td-file-${unitId}`}>File (PDF, Word or photo, up to 25 MB)</label>
          <input id={`td-file-${unitId}`} type="file" accept={ACCEPT} onChange={pick} />
        </div>
      ) : null}
      <div className="row2">
        <div className="field">
          <label htmlFor={`td-title-${unitId}`}>Title</label>
          <input id={`td-title-${unitId}`} value={f.title} onChange={set("title")} placeholder="e.g. Signed lease 2024–2025" />
        </div>
        <div className="field">
          <label htmlFor={`td-kind-${unitId}`}>Type</label>
          <select id={`td-kind-${unitId}`} value={f.kind} onChange={set("kind")}>
            {Object.entries(KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row2">
        <div className="field">
          <label htmlFor={`td-ten-${unitId}`}>Tenancy</label>
          <select id={`td-ten-${unitId}`} value={f.tenancy_id || ""} onChange={set("tenancy_id")}>
            <option value="">Not tied to a tenancy in the portal</option>
            {tenancies.map((t) => (
              <option key={t.id} value={t.id}>
                {tenancyName(t)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`td-date-${unitId}`}>Document date</label>
          <input id={`td-date-${unitId}`} type="date" value={f.doc_date || ""} onChange={set("doc_date")} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`td-notes-${unitId}`}>Notes (optional)</label>
        <textarea id={`td-notes-${unitId}`} rows={2} value={f.notes || ""} onChange={set("notes")} />
      </div>
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </button>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => {
            setAdding(false);
            setEditing(null);
            setFile(null);
            setForm(blank());
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );

  const docs = state?.docs || [];
  return (
    <section className="boxed stack" aria-labelledby={`td-${unitId}`} style={{ gap: 10 }}>
      <div className="req-top">
        <h2 id={`td-${unitId}`} className="sub-title" style={{ margin: 0 }}>
          Tenancy Documents
        </h2>
        {!adding && !editing && !state?.notSetUp ? (
          <button type="button" className="btn ghost sm" onClick={() => setAdding(true)}>
            Add Document
          </button>
        ) : null}
      </div>
      <p className="small" style={{ margin: 0 }}>
        Past signed leases and other files that don&apos;t need a signature, like an owner&apos;s lease from before IRep took over. Staff only. Put IDs
        and other sensitive files in ID and Sensitive Documents instead.
      </p>
      {state?.notSetUp ? <p className="small">Tenancy Documents will be available once migration 0132 is run.</p> : null}
      {adding ? fields(form, save, "Save Document", true) : null}
      {!state ? (
        <p className="small">Loading…</p>
      ) : docs.length ? (
        <ul className="doc-list">
          {docs.map((d) =>
            editing?.id === d.id ? (
              <li key={d.id} style={{ display: "block" }}>
                {fields(editing, update, "Save Changes", false)}
              </li>
            ) : (
              <li key={d.id}>
                <span className="doc-name">
                  <b>{d.title}</b>
                  <span className="small">
                    {KINDS[d.kind] || "Other"}
                    {d.doc_date ? ` · ${prettyDate(d.doc_date)}` : ""}
                    {d.tenancy_id && byTenancy[d.tenancy_id] ? ` · ${tenancyName(byTenancy[d.tenancy_id])}` : ""}
                    {` · added ${prettyDate(String(d.uploaded_at).slice(0, 10))}${d.uploaded_by_name ? ` by ${d.uploaded_by_name}` : ""}`}
                  </span>
                  {d.notes ? <span className="small">{d.notes}</span> : null}
                </span>
                <span className="req-actions">
                  <button type="button" className="btn ghost sm" onClick={() => view(d)}>
                    View
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => view(d, true)}>
                    Download
                  </button>
                  <button type="button" className="link-btn small" onClick={() => setEditing({ id: d.id, title: d.title, kind: d.kind, tenancy_id: d.tenancy_id || "", doc_date: d.doc_date || "", notes: d.notes || "" })}>
                    Edit
                  </button>
                  <button type="button" className="link-btn small" onClick={() => remove(d)}>
                    Delete
                  </button>
                </span>
              </li>
            )
          )}
        </ul>
      ) : !adding && !state.notSetUp ? (
        <p className="small" style={{ margin: 0 }}>
          No documents yet.
        </p>
      ) : null}
      {msg.text ? (
        <p className={`small ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} style={{ margin: 0 }}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
