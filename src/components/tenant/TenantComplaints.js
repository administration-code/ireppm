"use client";

import { useCallback, useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { MAX_PHOTOS, MAX_PHOTO_MB, PHOTO_ACCEPT, PHOTO_BUCKET, prettyDay, randomId, safeFileName } from "@/lib/maintenance";

const CATEGORIES = {
  noise: "Noise",
  harassment: "Harassment or threats",
  safety: "Safety",
  cleanliness: "Cleanliness",
  guests: "Guests",
  parking: "Parking",
  smoking: "Smoking",
  pets: "Pets",
  damage: "Damage",
  other: "Something else",
};
const ABOUT = { tenant: "Another unit at my home", neighbour: "A neighbour", landlord: "The landlord", staff: "IRep staff", other: "Someone else" };
const STATUS = { open: "Received", in_progress: "We're looking into it", escalated: "We're looking into it", resolved: "Resolved", closed_no_action: "Closed" };

async function authHeader() {
  const { data } = await getBrowserClient().auth.getSession();
  return { Authorization: `Bearer ${data?.session?.access_token || ""}` };
}

// Tenant portal: report a concern about another tenant, a neighbour, the landlord or IRep.
// It goes to IRep staff only. The tenant sees the date and status of what they sent, nothing more.
export default function TenantComplaints({ user }) {
  const [mine, setMine] = useState([]);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    getBrowserClient()
      .rpc("my_complaints")
      .then(({ data }) => setMine(Array.isArray(data) ? data : []));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="admin-head">
        <h3 style={{ margin: 0 }}>Report a Concern</h3>
        {!open ? (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              setMsg("");
              setOpen(true);
            }}
          >
            Report a Concern
          </button>
        ) : null}
      </div>
      {!open ? (
        <p className="small" style={{ margin: 0 }}>
          A problem with noise, behaviour, safety or anything else that isn&apos;t a repair? Tell IRep here. Only IRep staff see what you send.
        </p>
      ) : null}
      {msg ? (
        <div className="okbox" role="status">
          {msg}
        </div>
      ) : null}
      {open ? (
        <ConcernForm
          user={user}
          onCancel={() => setOpen(false)}
          onSent={(urgent) => {
            setOpen(false);
            setMsg(
              urgent
                ? "Thanks. We've received it and marked it urgent. If you're in danger, call 911."
                : "Thanks. We've received it and will follow up."
            );
            load();
          }}
        />
      ) : null}
      {mine.length ? (
        <div className="list">
          {mine.map((c) => (
            <div className="it" key={c.id}>
              <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                <b>{CATEGORIES[c.category] || "Concern"}</b>
                <span className="small">Sent {prettyDay(c.received_at)}</span>
              </div>
              <span className="pill sub">{STATUS[c.status] || "Received"}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ConcernForm({ user, onCancel, onSent }) {
  const [homes, setHomes] = useState(null);
  const [f, setF] = useState({ tenancy_id: "", category: "", about_kind: "tenant", about_unit_id: "", about_text: "", description: "", unsafe: false });
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/tenant/complaints", { headers: await authHeader() }).catch(() => null);
      const json = res ? await res.json().catch(() => ({})) : {};
      const list = json.homes || [];
      setHomes(list);
      if (list.length) setF((s) => ({ ...s, tenancy_id: list[0].tenancy_id, about_kind: list[0].others.length ? "tenant" : "neighbour" }));
    })();
  }, []);

  const home = (homes || []).find((h) => h.tenancy_id === f.tenancy_id);

  function addFiles(list) {
    setError("");
    const picked = Array.from(list || []);
    const tooBig = picked.find((file) => file.size > MAX_PHOTO_MB * 1024 * 1024);
    if (tooBig) return setError(`${tooBig.name} is over ${MAX_PHOTO_MB} MB.`);
    setFiles([...files, ...picked].slice(0, MAX_PHOTOS));
  }

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!f.category) return setError("Choose what it's about.");
    if (!f.description.trim()) return setError("Tell us what happened, with dates and times if you can.");
    setSending(true);
    const sb = getBrowserClient();
    const photos = [];
    for (const file of files) {
      const path = `${user.id}/${randomId()}/${safeFileName(file.name)}`;
      const up = await sb.storage.from(PHOTO_BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined });
      if (up.error) {
        if (photos.length) await sb.storage.from(PHOTO_BUCKET).remove(photos.map((p) => p.path));
        setSending(false);
        return setError(`We couldn't upload ${file.name}. Check your connection and try again.`);
      }
      photos.push({ path, name: file.name, type: file.type || "" });
    }
    const res = await fetch("/api/tenant/complaints", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ ...f, photos }),
    }).catch(() => null);
    const json = res ? await res.json().catch(() => ({})) : {};
    setSending(false);
    if (!res?.ok) {
      if (photos.length) await sb.storage.from(PHOTO_BUCKET).remove(photos.map((p) => p.path));
      return setError(json.error || "We couldn't send that. Try again.");
    }
    onSent(json.urgent);
  }

  if (!homes) return <p className="small">Loading…</p>;
  if (!homes.length) return <p className="small">There&apos;s no current home on your account to report a concern about. Email administration@ireppm.ca instead.</p>;

  return (
    <form className="stack boxed" style={{ gap: 14 }} onSubmit={submit} noValidate>
      <div className="warnbox small">If you or anyone else is in danger, call 911 first. Then tell us here.</div>
      {homes.length > 1 ? (
        <div className="field">
          <label htmlFor="cc-home">Your home</label>
          <select id="cc-home" value={f.tenancy_id} onChange={(e) => setF((s) => ({ ...s, tenancy_id: e.target.value, about_unit_id: "" }))}>
            {homes.map((h) => (
              <option key={h.tenancy_id} value={h.tenancy_id}>
                {[h.address, h.label].filter(Boolean).join(", ")}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="cc-cat">What it&apos;s about</label>
        <select id="cc-cat" value={f.category} onChange={(e) => set("category", e.target.value)}>
          <option value="">Choose…</option>
          {Object.entries(CATEGORIES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="cc-about">Who it&apos;s about</label>
        <select id="cc-about" value={f.about_kind} onChange={(e) => set("about_kind", e.target.value)}>
          {Object.entries(ABOUT)
            .filter(([k]) => k !== "tenant" || home?.others.length)
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </select>
      </div>
      {f.about_kind === "tenant" && home?.others.length ? (
        <div className="field">
          <label htmlFor="cc-unit">Which unit</label>
          <select id="cc-unit" value={f.about_unit_id} onChange={(e) => set("about_unit_id", e.target.value)}>
            <option value="">Not sure</option>
            {home.others.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="cc-name">Name or description of the person (optional)</label>
        <input id="cc-name" value={f.about_text} onChange={(e) => set("about_text", e.target.value)} placeholder="e.g. the tenant downstairs, a visitor" />
      </div>
      <div className="field">
        <label htmlFor="cc-desc">What happened</label>
        <textarea id="cc-desc" rows={6} value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="What happened, when (date and time) and who was involved." />
      </div>
      <label className="consent">
        <input type="checkbox" checked={f.unsafe} onChange={(e) => set("unsafe", e.target.checked)} />
        <span className="small">I feel unsafe or I was threatened</span>
      </label>
      <div className="field">
        <label htmlFor="cc-files">
          Photos or screenshots <span className="small">(optional, up to {MAX_PHOTOS})</span>
        </label>
        <input id="cc-files" type="file" multiple accept={PHOTO_ACCEPT} onChange={(e) => addFiles(e.target.files)} />
        {files.length ? <span className="small">{files.map((x) => x.name).join(", ")}</span> : null}
      </div>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row">
        <button type="submit" className="btn primary" disabled={sending}>
          {sending ? "Sending…" : "Send to IRep"}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={sending}>
          Cancel
        </button>
      </div>
    </form>
  );
}
