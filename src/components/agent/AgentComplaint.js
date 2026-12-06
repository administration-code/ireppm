"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import TapPick from "./TapPick";
import { useAuth } from "@/components/AuthProvider";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";
import PhotoPicker, { uploadPhotos } from "@/components/admin/PhotoPicker";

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
  other: "Other",
};
const FROM = { me: "Me (I saw it or it happened to me)", tenant: "A tenant", neighbour: "A neighbour", landlord: "The landlord", other: "Someone else" };
const ABOUT = { tenant: "A tenant", landlord: "The landlord", neighbour: "A neighbour", staff: "IRep staff", other: "Someone else" };
const HOW = { in_person: "In person", phone: "Phone", text: "Text", email: "Email" };
const STATUS = { open: "Open", in_progress: "In progress", escalated: "Escalated to N5/LTB", resolved: "Resolved", closed_no_action: "Closed" };
const EMPTY = { property_id: "", from_kind: "", from_unit_id: "", from_name: "", about_kind: "", about_unit_id: "", about_name: "", channel: "in_person", category: "", description: "", unsafe: false };

async function call(method, body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/agent/complaints", {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const json = res ? await res.json().catch(() => ({})) : {};
  return res?.ok ? json : { error: json.error || "Something went wrong. Try again." };
}

// Chuck: log a complaint about a tenant, the landlord, a neighbour or anyone else. It goes to IRep staff.
export default function AgentComplaint() {
  const { user, ready, openSignIn } = useAuth();
  const [d, setD] = useState(null);
  const [f, setF] = useState(EMPTY);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const load = useCallback(async () => {
    const json = await call("GET");
    setD(json);
    if (json.properties?.length === 1) setF((x) => ({ ...x, property_id: json.properties[0].id }));
  }, []);
  useEffect(() => {
    if (user) load();
  }, [user, load]);

  if (!ready) return <p className="small">Loading…</p>;
  if (!user)
    return (
      <div className="empty">
        <h1>Complaints</h1>
        <button type="button" className="btn primary" onClick={() => openSignIn("/agent/complaint")}>
          Sign in
        </button>
      </div>
    );
  if (!d) return <p className="small">Loading…</p>;
  if (d.error) return <div className="warnbox">{d.error}</div>;

  const property = (d.properties || []).find((p) => p.id === f.property_id);
  const units = (property?.units || []).map((u) => [u.id, u.label]);
  const set = (k) => (v) => {
    setError("");
    setF((x) => ({ ...x, [k]: v, ...(k === "property_id" ? { from_unit_id: "", about_unit_id: "" } : {}) }));
  };

  async function submit(e) {
    e.preventDefault();
    setError("");
    setDone("");
    if (!f.property_id) return setError("Choose the property.");
    if (!f.from_kind) return setError("Choose who complained.");
    if (f.from_kind === "tenant" && !f.from_unit_id) return setError("Choose the unit of the tenant who complained.");
    if (!f.about_kind) return setError("Choose who it's about.");
    if (!f.category) return setError("Choose what it's about.");
    if (!f.description.trim()) return setError("Describe what happened.");
    setBusy(true);
    let photos = [];
    if (files.length) {
      const up = await uploadPhotos(getBrowserClient(), user.id, files);
      if (up.error) {
        setBusy(false);
        return setError(up.error);
      }
      photos = up.photos;
    }
    const json = await call("POST", { ...f, photos });
    setBusy(false);
    if (json.error) return setError(json.error);
    setF({ ...EMPTY, property_id: d.properties?.length === 1 ? d.properties[0].id : "" });
    setFiles([]);
    setDone(json.urgent ? "Thanks. The office has it, marked urgent. If anyone is in danger, call 911." : "Thanks. The office has it and will follow up.");
    window.scrollTo({ top: 0, behavior: "smooth" });
    load();
  }

  return (
    <div className="stack" style={{ gap: 20, maxWidth: 760 }}>
      <div style={{ display: "grid", gap: 6 }}>
        <Link className="back" href="/agent">
          ← Agent Portal
        </Link>
        <h1 className="admin-title">Complaints</h1>
      </div>
      <Assigned list={d.assigned || []} onSaved={load} />
      <div style={{ display: "grid", gap: 6 }}>
        <h2 className="sec-title" style={{ margin: 0 }}>Log a Complaint</h2>
        <p className="small" style={{ margin: 0 }}>
          A complaint you heard about or saw yourself: noise, behaviour, threats, safety, a landlord problem, anything that isn&apos;t a repair. It goes straight to the office.
        </p>
      </div>
      {done ? (
        <div className="okbox" role="status">
          {done}
        </div>
      ) : null}
      {!(d.properties || []).length ? (
        <p className="small">The office hasn&apos;t assigned you to any properties yet.</p>
      ) : (
        <form className="stack boxed" style={{ gap: 16 }} onSubmit={submit} noValidate>
          <div className="warnbox small">If anyone is in danger, call 911 first.</div>
          <TapPick label="Property" grid options={(d.properties || []).map((p) => [p.id, p.address])} value={f.property_id} onChange={set("property_id")} />
          <TapPick label="Who complained" options={FROM} value={f.from_kind} onChange={set("from_kind")} />
          {f.from_kind === "tenant" && property ? <TapPick label="Their unit" options={units} value={f.from_unit_id} onChange={set("from_unit_id")} /> : null}
          {["tenant", "neighbour", "landlord", "other"].includes(f.from_kind) ? (
            <div className="field">
              <label htmlFor="ac-from">Their name (optional)</label>
              <input id="ac-from" value={f.from_name} onChange={(e) => set("from_name")(e.target.value)} />
            </div>
          ) : null}
          <TapPick label="Who it's about" options={ABOUT} value={f.about_kind} onChange={set("about_kind")} />
          {f.about_kind === "tenant" && property ? <TapPick label="Which unit" options={units} value={f.about_unit_id} onChange={set("about_unit_id")} clearable /> : null}
          {f.about_kind ? (
            <div className="field">
              <label htmlFor="ac-about">Name or description (optional)</label>
              <input id="ac-about" value={f.about_name} onChange={(e) => set("about_name")(e.target.value)} placeholder="e.g. Zaza and Ibrahim" />
            </div>
          ) : null}
          {f.from_kind && f.from_kind !== "me" ? <TapPick label="How they told you" options={HOW} value={f.channel} onChange={set("channel")} /> : null}
          <TapPick label="What it's about" options={CATEGORIES} value={f.category} onChange={set("category")} />
          <div className="field">
            <label htmlFor="ac-desc">What happened</label>
            <textarea id="ac-desc" rows={6} value={f.description} onChange={(e) => set("description")(e.target.value)} placeholder="What happened, when, and who was involved." />
          </div>
          <label className="consent">
            <input type="checkbox" checked={f.unsafe} onChange={(e) => set("unsafe")(e.target.checked)} />
            <span className="small">Someone was threatened or isn&apos;t safe (marks it urgent)</span>
          </label>
          <PhotoPicker files={files} setFiles={setFiles} onError={setError} id="ac-photos" label="Photos or screenshots (optional)" hint="Pictures, or screenshots of texts." />
          {error ? (
            <p className="err" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn primary" disabled={busy} style={{ minHeight: 52 }}>
            {busy ? "Sending…" : "Send to the Office"}
          </button>
        </form>
      )}
      {(d.mine || []).length ? (
        <section className="stack" style={{ gap: 8 }}>
          <h2 className="sec-title">Complaints You&apos;ve Logged</h2>
          <ul className="plain-list" style={{ display: "grid", gap: 6 }}>
            {d.mine.map((c) => (
              <li key={c.id} className="row" style={{ justifyContent: "space-between" }}>
                <span className="small">
                  {shortDate(String(c.received_at).slice(0, 10))} · {CATEGORIES[c.category]} · {c.where}
                </span>
                <span className="pill sub">{STATUS[c.status] || c.status}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

// Complaints the office assigned to Chuck: what happened, who's involved, and what's been done.
function Assigned({ list, onSaved }) {
  if (!list.length) return null;
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="ac-assigned">
      <h2 id="ac-assigned" className="sec-title" style={{ margin: 0 }}>
        Assigned to You ({list.length})
      </h2>
      <p className="small" style={{ margin: 0 }}>
        Don&apos;t tell the tenant it&apos;s about who made the complaint. After you speak to them, add what you did.
      </p>
      {list.map((c) => (
        <AssignedCard key={c.id} c={c} onSaved={onSaved} />
      ))}
    </section>
  );
}

function AssignedCard({ c, onSaved }) {
  const [text, setText] = useState("");
  const [on, setOn] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function save(e) {
    e.preventDefault();
    setMsg("");
    if (!text.trim()) return setMsg("Write what you did.");
    setBusy(true);
    const json = await call("POST", { action: "follow_up", complaint_id: c.id, text, on });
    setBusy(false);
    if (json.error) return setMsg(json.error);
    setText("");
    onSaved();
  }
  return (
    <div className={`boxed stack${c.urgent ? " attention" : ""}`} style={{ gap: 10 }}>
      <div className="req-top">
        <b>
          {CATEGORIES[c.category] || "Complaint"}: {c.where}
        </b>
        <span className="row" style={{ gap: 6 }}>
          {c.urgent ? <span className="pill cmp-urgent">Urgent</span> : null}
          <span className="pill sub">{STATUS[c.status] || c.status}</span>
        </span>
      </div>
      <span className="small">
        Received {shortDate(String(c.received_at).slice(0, 10))} · From {c.from} · About {c.about}
      </span>
      <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
        {c.description}
      </p>
      {c.updates.length ? (
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
          {c.updates.map((u, i) => (
            <li key={i}>
              {shortDate(u.on)}
              {u.by ? ` · ${u.by}` : ""}: {u.text}
            </li>
          ))}
        </ul>
      ) : null}
      <form className="stack" style={{ gap: 8 }} onSubmit={save}>
        <div className="field">
          <label htmlFor={`fu-${c.id}`}>What you did</label>
          <textarea id={`fu-${c.id}`} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Spoke to Zaza and Ibrahim about coming upstairs" />
        </div>
        <div className="row">
          <input type="date" aria-label="Date" value={on} onChange={(e) => setOn(e.target.value)} />
          <button type="submit" className="btn primary sm" disabled={busy}>
            {busy ? "Saving…" : "Add What I Did"}
          </button>
        </div>
        {msg ? <p className="err" role="alert">{msg}</p> : null}
      </form>
    </div>
  );
}
