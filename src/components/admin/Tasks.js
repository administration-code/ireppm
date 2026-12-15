"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate, todayISO } from "@/lib/rent";
import { refreshStaffCounts } from "@/lib/admin-nav";

const KIND = {
  needs_setup: "Needs setup",
  lmr_topup: "LMR top-up",
  amendment: "Amendment",
  follow_up: "Follow-up",
  draft_email: "Email draft",
  ai: "From the assistant",
  dispute: "PM contract dispute",
  other: "Task",
};
const daysSince = (d) => (d ? Math.max(0, Math.round((Date.parse(todayISO()) - Date.parse(String(d).slice(0, 10))) / 86400000)) : null);

// Staff: one list of things to do, and things waiting on someone else (who, since when).
export default function Tasks() {
  const [rows, setRows] = useState(null);
  const [tab, setTab] = useState("open");
  const [f, setF] = useState({ title: "", detail: "", waiting_on: "", due_date: "", kind: "other", assigned_to: "", property_id: "" });
  const [partners, setPartners] = useState([]);
  const [properties, setProperties] = useState([]);
  const [msg, setMsg] = useState("");
  const [staff, setStaff] = useState([]);
  const [me, setMe] = useState(null);
  const [who, setWho] = useState(null); // "mine" | "all" | "unassigned"
  const [editing, setEditing] = useState(null); // { id, title, detail, due_date, property_id, tell }
  useEffect(() => {
    (async () => {
      const sb = getBrowserClient();
      const [{ data: u }, { data: list }, { data: field }, { data: direct }, { data: props }] = await Promise.all([
        sb.auth.getUser(),
        sb.rpc("staff_members"),
        sb.from("property_agents").select("partner:partners(id, name, active, email)"),
        sb.from("partners").select("id, name, active, email").eq("active", true),
        sb.from("properties").select("id, address, archived").order("address"),
      ]);
      // Partners who sign in to the agent portal (Chuck), so tasks can go to them too. Loaded directly as well
      // as through their properties, so Chuck is always in the list.
      const all = [...(direct || []), ...(field || []).map((r) => r.partner)];
      setPartners([...new Map(all.filter((p) => p?.active && p.email).map((p) => [p.id, p])).values()]);
      setProperties((props || []).filter((p) => !p.archived));
      const mine = (list || []).find((p) => p.id === u?.user?.id) || null;
      setStaff(list || []);
      setMe(mine);
      setWho((w) => w || (mine?.role === "admin" ? "all" : "mine"));
    })();
  }, []);
  const partnerName = (id) => partners.find((p) => p.id === id)?.name || "Chuck";
  const nameOf = (id) => {
    const p = staff.find((x) => x.id === id);
    return p ? p.full_name || p.email : "";
  };
  async function assign(id, to) {
    const { data } = await getBrowserClient().auth.getSession();
    const res = await fetch(`/api/admin/tasks/${id}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
      body: JSON.stringify(String(to || "").startsWith("partner:") ? { partner_id: to.slice(8) } : { assigned_to: to || null, clear_partner: true }),
    });
    if (!res.ok) setMsg((await res.json().catch(() => ({}))).error || "Couldn't assign that task.");
    refreshStaffCounts();
    load();
  }

  const load = useCallback(async () => {
    if (!who) return;
    const statuses = tab === "open" ? ["open", "waiting"] : ["done", "dismissed"];
    let q = getBrowserClient().from("staff_tasks").select("*").in("status", statuses);
    if (who === "mine" && me) q = q.eq("assigned_to", me.id);
    if (who === "unassigned") q = q.is("assigned_to", null);
    if (who === "partner") q = q.not("partner_id", "is", null);
    const { data } = await q.order(tab === "open" ? "created_at" : "done_at", { ascending: false }).limit(200);
    setRows(data || []);
  }, [tab, who, me]);
  useEffect(() => {
    load();
  }, [load]);

  async function update(id, changes) {
    const { data: u } = await getBrowserClient().auth.getUser();
    const done = ["done", "dismissed"].includes(changes.status);
    await getBrowserClient()
      .from("staff_tasks")
      .update({ ...changes, ...(done ? { done_at: new Date().toISOString(), done_by: u?.user?.id || null } : {}) })
      .eq("id", id);
    refreshStaffCounts();
    load();
  }

  async function add(e) {
    e.preventDefault();
    if (!f.title.trim()) return setMsg("What needs doing?");
    // PM contract disputes go to the admin (Rosie) first to sort, unless someone is chosen.
    const admin = staff.find((p) => p.role === "admin");
    const to = f.assigned_to || (f.kind === "dispute" ? admin?.id : "") || "";
    const { data: row, error } = await getBrowserClient()
      .from("staff_tasks")
      .insert({
        title: f.title.trim(),
        detail: f.detail.trim() || null,
        status: f.waiting_on.trim() ? "waiting" : "open",
        waiting_on: f.waiting_on.trim() || null,
        waiting_since: f.waiting_on.trim() ? todayISO() : null,
        due_date: f.due_date || null,
        kind: f.kind !== "other" ? f.kind : f.waiting_on.trim() ? "follow_up" : "other",
        property_id: f.property_id || null,
      })
      .select("id")
      .single();
    if (error) return setMsg(error.message);
    if (to) await assign(row.id, to);
    setF({ title: "", detail: "", waiting_on: "", due_date: "", kind: "other", assigned_to: "", property_id: "" });
    setMsg("");
    refreshStaffCounts();
    load();
  }

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div style={{ display: "grid", gap: 8 }}>
        <span className="eyebrow">Staff</span>
        <h1 className="admin-title">Tasks</h1>
        <p className="small">Things to do and things waiting on someone else. The website adds some (a lease that needs setting up, an LMR top-up); add your own below.</p>
      </div>
      <form className="row4" onSubmit={add} noValidate style={{ alignItems: "end" }}>
        <div className="field" style={{ gridColumn: "span 2" }}>
          <label htmlFor="tk-title">New task</label>
          <input id="tk-title" value={f.title} onChange={(e) => setF((s) => ({ ...s, title: e.target.value }))} placeholder="Follow up with Keyur about the Upper lease" />
        </div>
        <div className="field" style={{ gridColumn: "span 2" }}>
          <label htmlFor="tk-detail">Details (optional)</label>
          <input id="tk-detail" value={f.detail} onChange={(e) => setF((s) => ({ ...s, detail: e.target.value }))} placeholder="What Chuck or the team needs to know" />
        </div>
        <div className="field">
          <label htmlFor="tk-wait">Waiting on (optional)</label>
          <input id="tk-wait" value={f.waiting_on} onChange={(e) => setF((s) => ({ ...s, waiting_on: e.target.value }))} placeholder="Landlord, Chuck…" />
        </div>
        <div className="field">
          <label htmlFor="tk-due">Due (optional)</label>
          <input id="tk-due" type="date" value={f.due_date} onChange={(e) => setF((s) => ({ ...s, due_date: e.target.value }))} />
        </div>
        <div className="field">
          <label htmlFor="tk-prop">Property (optional)</label>
          <select id="tk-prop" value={f.property_id} onChange={(e) => setF((s) => ({ ...s, property_id: e.target.value }))}>
            <option value="">None</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.address}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="tk-kind">Type</label>
          <select id="tk-kind" value={f.kind} onChange={(e) => setF((s) => ({ ...s, kind: e.target.value }))}>
            <option value="other">Task</option>
            <option value="dispute">PM contract dispute</option>
            <option value="follow_up">Follow-up</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="tk-to">Assign to</label>
          <select id="tk-to" value={f.assigned_to} onChange={(e) => setF((s) => ({ ...s, assigned_to: e.target.value }))}>
            <option value="">{f.kind === "dispute" ? "Rosie to sort (default)" : "Nobody yet"}</option>
            {staff.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name || p.email}
              </option>
            ))}
            {partners.length ? (
              <optgroup label="Field (phone notification, email and their portal)">
                {partners.map((p) => (
                  <option key={p.id} value={`partner:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </div>
        <div>
          <button type="submit" className="btn primary sm">
            Add Task
          </button>
        </div>
      </form>
      {msg ? <div className="warnbox">{msg}</div> : null}
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <div className="seg">
          <button type="button" aria-pressed={tab === "open"} onClick={() => setTab("open")}>
            Open
          </button>
          <button type="button" aria-pressed={tab === "done"} onClick={() => setTab("done")}>
            Done
          </button>
        </div>
        <div className="seg">
          <button type="button" aria-pressed={who === "mine"} onClick={() => setWho("mine")}>
            Mine
          </button>
          <button type="button" aria-pressed={who === "unassigned"} onClick={() => setWho("unassigned")}>
            Unassigned
          </button>
          <button type="button" aria-pressed={who === "all"} onClick={() => setWho("all")}>
            Everyone
          </button>
          {partners.length ? (
            <button type="button" aria-pressed={who === "partner"} onClick={() => setWho("partner")}>
              {partners.length === 1 ? partners[0].name.split(" ")[0] : "Field"}
            </button>
          ) : null}
        </div>
      </div>
      {rows === null ? (
        <p className="small">Loading…</p>
      ) : !rows.length ? (
        <p className="small">Nothing here.</p>
      ) : (
        <ul className="req-list">
          {rows.map((t) => (
            <li key={t.id} className="req">
              <div className="req-top">
                <b>{t.title}</b>
                <span className="small">
                  {KIND[t.kind] || "Task"} · added {shortDate(String(t.created_at).slice(0, 10))}
                  {t.property_id && properties.find((p) => p.id === t.property_id) ? ` · ${properties.find((p) => p.id === t.property_id).address}` : ""}
                  {t.partner_id ? ` · ${partnerName(t.partner_id)} (in his portal)` : t.assigned_to ? ` · ${nameOf(t.assigned_to) || "assigned"}` : " · unassigned"}
                  {t.due_date ? ` · due ${shortDate(t.due_date)}` : ""}
                </span>
              </div>
              {t.detail ? <p className="small" style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>{t.detail}</p> : null}
              {(t.data?.replies || []).length ? (
                <ul className="small" style={{ margin: "4px 0", paddingLeft: 18 }}>
                  {t.data.replies.map((r, i) => (
                    <li key={i}>
                      <b>
                        {r.by || partnerName(t.partner_id)}, {shortDate(String(r.at).slice(0, 10))}:
                      </b>{" "}
                      {r.text}
                    </li>
                  ))}
                </ul>
              ) : null}
              {t.partner_done_at ? (
                <p className="small" style={{ margin: "4px 0" }}>
                  <b>{partnerName(t.partner_id)} marked it done {shortDate(String(t.partner_done_at).slice(0, 10))}</b>
                  {t.partner_note ? `: “${t.partner_note}”` : "."}
                </p>
              ) : null}
              {t.status === "waiting" ? (
                <p className="small" style={{ margin: "4px 0" }}>
                  Waiting on <b>{t.waiting_on}</b> since {shortDate(t.waiting_since)} ({daysSince(t.waiting_since)} days)
                </p>
              ) : null}
              {t.data?.body ? (
                <details className="small">
                  <summary>Email draft</summary>
                  <p style={{ whiteSpace: "pre-wrap" }}>{t.data.body}</p>
                </details>
              ) : null}
              {editing?.id === t.id ? (
                <form
                  className="stack"
                  style={{ gap: 8 }}
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!editing.title.trim()) return setMsg("The task needs a title.");
                    const { error } = await getBrowserClient()
                      .from("staff_tasks")
                      .update({ title: editing.title.trim(), detail: editing.detail.trim() || null, due_date: editing.due_date || null, property_id: editing.property_id || null })
                      .eq("id", t.id);
                    if (error) return setMsg(error.message);
                    if (t.partner_id && editing.tell) {
                      const { data } = await getBrowserClient().auth.getSession();
                      await fetch(`/api/admin/tasks/${t.id}/updated`, { method: "POST", headers: { Authorization: `Bearer ${data?.session?.access_token || ""}` } }).catch(() => null);
                    }
                    setEditing(null);
                    setMsg("");
                    load();
                  }}
                >
                  <div className="form-grid">
                    <div className="field">
                      <label htmlFor={`te-t-${t.id}`}>Task</label>
                      <input id={`te-t-${t.id}`} value={editing.title} onChange={(e) => setEditing((x) => ({ ...x, title: e.target.value }))} />
                    </div>
                    <div className="field">
                      <label htmlFor={`te-due-${t.id}`}>Due</label>
                      <input id={`te-due-${t.id}`} type="date" value={editing.due_date} onChange={(e) => setEditing((x) => ({ ...x, due_date: e.target.value }))} />
                    </div>
                    <div className="field">
                      <label htmlFor={`te-p-${t.id}`}>Property</label>
                      <select id={`te-p-${t.id}`} value={editing.property_id} onChange={(e) => setEditing((x) => ({ ...x, property_id: e.target.value }))}>
                        <option value="">None</option>
                        {properties.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.address}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor={`te-d-${t.id}`}>Details</label>
                    <textarea id={`te-d-${t.id}`} rows={3} value={editing.detail} onChange={(e) => setEditing((x) => ({ ...x, detail: e.target.value }))} />
                  </div>
                  {t.partner_id ? (
                    <label className="consent">
                      <input type="checkbox" checked={editing.tell} onChange={(e) => setEditing((x) => ({ ...x, tell: e.target.checked }))} />
                      <span className="small">Let {(partnerName(t.partner_id).match(/\((\w+)\)/) || [])[1] || partnerName(t.partner_id).split(" ")[0]} know it changed (one notification, not a new task)</span>
                    </label>
                  ) : null}
                  <div className="req-actions">
                    <button type="submit" className="btn primary sm">
                      Save
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                  <span className="small">To change who it&apos;s assigned to, use the Assign list.</span>
                </form>
              ) : null}
              {tab === "open" ? (
                <div className="req-actions">
                  {t.data?.body || t.data?.template ? (
                    <Link className="btn ghost sm" href={`/admin/emails/new?task=${t.id}`}>
                      Create Draft
                    </Link>
                  ) : null}
                  {t.link ? (
                    <Link className="btn ghost sm" href={t.link}>
                      Open
                    </Link>
                  ) : null}
                  <button type="button" className="btn primary sm" onClick={() => update(t.id, { status: "done" })}>
                    Done
                  </button>
                  {t.status === "open" ? (
                    <button
                      type="button"
                      className="link-btn small"
                      onClick={() => {
                        const who = window.prompt("Waiting on whom?");
                        if (who) update(t.id, { status: "waiting", waiting_on: who, waiting_since: todayISO() });
                      }}
                    >
                      Waiting on…
                    </button>
                  ) : (
                    <button type="button" className="link-btn small" onClick={() => update(t.id, { status: "open", waiting_on: null, waiting_since: null })}>
                      Not waiting
                    </button>
                  )}
                  <button
                    type="button"
                    className="link-btn small"
                    onClick={() => setEditing({ id: t.id, title: t.title || "", detail: t.detail || "", due_date: t.due_date || "", property_id: t.property_id || "", tell: Boolean(t.partner_id) })}
                  >
                    Edit
                  </button>
                  <button type="button" className="link-btn small" onClick={() => update(t.id, { status: "dismissed" })}>
                    Dismiss
                  </button>
                  <select aria-label="Assign to" value={t.partner_id ? `partner:${t.partner_id}` : t.assigned_to || ""} onChange={(e) => assign(t.id, e.target.value)} className="small">
                    <option value="">Unassigned</option>
                    {staff.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name || p.email}
                      </option>
                    ))}
                    {partners.length ? (
              <optgroup label="Field (shows in their portal)">
                {partners.map((p) => (
                  <option key={p.id} value={`partner:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
                  </select>
                </div>
              ) : (
                <span className="small">{t.status === "done" ? "Done" : "Dismissed"} {t.done_at ? shortDate(String(t.done_at).slice(0, 10)) : ""}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
