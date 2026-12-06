"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";
import ComplaintForm from "./ComplaintForm";
import {
  ASSIGNEES,
  CATEGORIES,
  CHANNELS,
  COMPLAINT_SELECT,
  REPEAT_DAYS,
  STATUSES,
  UPDATE_KINDS,
  VIA,
  aboutText,
  addUpdate,
  dayText,
  draftComplaintEmail,
  loadRepeatUnits,
  notifyChuck,
  openComplaintFile,
  removeComplaintFile,
  saveComplaint,
  staffName,
  uploadComplaintFiles,
  when,
  whereText,
  whoComplained,
} from "@/lib/complaints";

const FILE_TYPES = "image/*,application/pdf,message/rfc822,.eml,.msg,text/plain,video/mp4,video/quicktime";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });

export default function ComplaintDetail({ id }) {
  const router = useRouter();
  const [c, setC] = useState(null);
  const [updates, setUpdates] = useState([]);
  const [repeat, setRepeat] = useState(0);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [u, setU] = useState({ happened_on: today(), by_name: "", body: "", kind: "follow_up" });

  const load = useCallback(async () => {
    const sb = getBrowserClient();
    const [{ data, error: err }, { data: ups }] = await Promise.all([
      sb.from("complaints").select(COMPLAINT_SELECT).eq("id", id).maybeSingle(),
      sb.from("complaint_updates").select("*").eq("complaint_id", id).order("happened_on").order("created_at"),
    ]);
    if (err) return setError(/does not exist/i.test(err.message) ? "Run migration 0121 first." : "We couldn't load this complaint. Refresh to try again.");
    if (!data) return setError("Complaint not found.");
    setC(data);
    setUpdates(ups || []);
    const reps = await loadRepeatUnits();
    setRepeat(data.subject_unit_id ? reps.get(data.subject_unit_id) || 0 : 0);
  }, [id]);

  useEffect(() => {
    load();
    staffName().then((n) => setU((x) => ({ ...x, by_name: x.by_name || n })));
  }, [load]);

  if (error) return <div className="warnbox">{error}</div>;
  if (!c) return <p className="small">Loading…</p>;

  async function quick(field, value) {
    setMsg("");
    setBusy(field);
    const err = await saveComplaint(c.id, { [field]: value });
    if (!err && field === "status") await addUpdate(c.id, { kind: "status", body: `Status: ${STATUSES[value]}` });
    if (!err && field === "assignee") await addUpdate(c.id, { kind: "status", body: value ? `Assigned to ${ASSIGNEES[value]}` : "Unassigned" });
    if (!err && field === "severity") await addUpdate(c.id, { kind: "status", body: `Severity: ${value === "urgent" ? "Urgent" : "Normal"}` });
    if (!err && field === "share_with_landlord") await addUpdate(c.id, { kind: "status", body: value ? "Shared with the landlord" : "No longer shared with the landlord" });
    if (!err && field === "assignee" && value === "chuck") {
      const n = await notifyChuck(c.id);
      setNote(n.error || n.message);
    }
    setBusy("");
    if (err) return setMsg(err);
    load();
  }

  async function pingChuck() {
    setBusy("notify");
    const n = await notifyChuck(c.id);
    setBusy("");
    setNote(n.error || n.message);
    load();
  }

  async function addFollowUp(e) {
    e.preventDefault();
    setMsg("");
    setBusy("update");
    const err = await addUpdate(c.id, u);
    setBusy("");
    if (err) return setMsg(err);
    setU((x) => ({ ...x, body: "", happened_on: today() }));
    load();
  }

  async function deleteUpdate(row) {
    if (!window.confirm("Delete this timeline entry?")) return;
    await getBrowserClient().from("complaint_updates").delete().eq("id", row.id);
    load();
  }

  async function upload(e) {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length) return;
    setBusy("files");
    const res = await uploadComplaintFiles(c, files);
    setBusy("");
    if (res.error) return setMsg(res.error);
    load();
  }

  async function removeFile(a) {
    if (!window.confirm(`Remove ${a.name} from this complaint?`)) return;
    const res = await removeComplaintFile(c, a.path);
    if (res.error) return setMsg(res.error);
    load();
  }

  async function draft(kind) {
    setMsg("");
    setBusy(kind);
    const res = await draftComplaintEmail(c, kind);
    setBusy("");
    if (res.error) return setMsg(res.error);
    router.push(`/admin/emails/${res.id}`);
  }

  const urgent = c.severity === "urgent";
  const ackTo = c.complainant_tenancy_id || c.complainant_email;
  const n5Tenancy = c.subject_kind === "tenant" ? c.subject_tenancy_id : null;
  const subjectUnitId = c.subject_unit_id || c.subject?.unit?.id;

  return (
    <div className="stack" style={{ gap: 22, maxWidth: 900 }}>
      <div>
        <Link className="back" href="/admin/complaints">
          ← Complaints
        </Link>
        <div className="req-top" style={{ alignItems: "flex-start" }}>
          <div style={{ display: "grid", gap: 6 }}>
            <span className="eyebrow">Staff · Tenants · Complaint</span>
            <h1 className="admin-title">
              {CATEGORIES[c.category]}: {whereText(c) || "No property"}
            </h1>
            <span className="small">
              Received {when(c.received_at)} by {CHANNELS[c.channel]?.toLowerCase()}
              {VIA[c.submitted_via] ? ` · ${c.submitted_via === "tenant_portal" ? "sent from the tenant portal" : "logged by Chuck in the Agent Portal"}` : ""}
              {c.inbound_email_id ? (
                <>
                  {" · "}
                  <Link href={`/admin/inbox/${c.inbound_email_id}`}>Open the email</Link>
                </>
              ) : null}
            </span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            {urgent ? <span className="pill cmp-urgent">Urgent</span> : null}
            <span className={`pill cmp-${c.status}`}>{STATUSES[c.status]}</span>
          </div>
        </div>
      </div>

      {repeat >= 2 ? (
        <div className="warnbox">
          Repeat: {repeat} complaints about this unit in the last {REPEAT_DAYS} days.{" "}
          {subjectUnitId ? <Link href={`/admin/units/${subjectUnitId}#complaints`}>See them on the unit</Link> : null}
          {n5Tenancy ? (
            <>
              {" · "}
              <Link href={`/admin/signatures/new?kind=N5&tenancy=${n5Tenancy}`}>Start an N5</Link>
            </>
          ) : null}
        </div>
      ) : null}

      {msg ? <p className="err" role="alert">{msg}</p> : null}

      {editing ? (
        <ComplaintForm
          complaint={c}
          onSaved={() => {
            setEditing(false);
            load();
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <section className="boxed stack" style={{ gap: 10 }}>
          <dl className="cmp-facts">
            <dt>Who complained</dt>
            <dd>
              {whoComplained(c)}
              {c.complainant?.unit ? ` (${[c.complainant.unit.property?.address, c.complainant.unit.label].filter(Boolean).join(", ")})` : ""}
              {c.complainant_email ? ` · ${c.complainant_email}` : ""}
              {c.complainant_phone ? ` · ${c.complainant_phone}` : ""}
            </dd>
            <dt>About</dt>
            <dd>{aboutText(c)}</dd>
            <dt>Description</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{c.description}</dd>
            {c.internal_notes ? (
              <>
                <dt>Internal notes</dt>
                <dd style={{ whiteSpace: "pre-wrap" }}>{c.internal_notes}</dd>
              </>
            ) : null}
          </dl>
          <div>
            <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>
              Edit Details
            </button>
          </div>
        </section>
      )}

      <section className="boxed stack" style={{ gap: 12 }}>
        <h2 className="sec-title" style={{ margin: 0 }}>Status</h2>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="cd-status">Status</label>
            <select id="cd-status" value={c.status} disabled={busy === "status"} onChange={(e) => quick("status", e.target.value)}>
              {Object.entries(STATUSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="cd-assign">Assigned to</label>
            <select id="cd-assign" value={c.assignee || ""} disabled={busy === "assignee"} onChange={(e) => quick("assignee", e.target.value || null)}>
              <option value="">No one yet</option>
              {Object.entries(ASSIGNEES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="cd-sev">Severity</label>
            <select id="cd-sev" value={c.severity} disabled={busy === "severity"} onChange={(e) => quick("severity", e.target.value)}>
              <option value="normal">Normal</option>
              <option value="urgent">Urgent (threats, violence or safety)</option>
            </select>
          </div>
        </div>
        {c.assignee === "chuck" ? (
          <div className="row small" style={{ gap: 10 }}>
            <span>
              {c.chuck_notified_at ? `Chuck was notified ${when(c.chuck_notified_at)}. He sees it in his Agent Portal and can add follow-ups.` : "Chuck hasn't been notified yet."}
            </span>
            <button type="button" className="btn ghost sm" onClick={pingChuck} disabled={busy === "notify" || !["open", "in_progress", "escalated"].includes(c.status)}>
              {busy === "notify" ? "Sending…" : c.chuck_notified_at ? "Notify Chuck Again" : "Notify Chuck"}
            </button>
          </div>
        ) : null}
        {note ? <p className="small" role="status" style={{ margin: 0 }}>{note}</p> : null}
        <label className="consent">
          <input type="checkbox" checked={Boolean(c.share_with_landlord)} disabled={busy === "share_with_landlord"} onChange={(e) => quick("share_with_landlord", e.target.checked)} />
          <span className="small">
            Share with landlord. The landlord sees the date, unit, category, description, status and follow-ups in their portal, but never who complained, internal notes or emails. Check the description and follow-ups don't name the person who complained before ticking this.
          </span>
        </label>
        {n5Tenancy && repeat < 2 ? (
          <span className="small">
            <Link href={`/admin/signatures/new?kind=N5&tenancy=${n5Tenancy}`}>Start an N5</Link> for the tenancy this is about.
          </span>
        ) : null}
      </section>

      <section className="boxed stack" style={{ gap: 12 }}>
        <h2 className="sec-title" style={{ margin: 0 }}>Timeline</h2>
        {updates.length ? (
          <ul className="cmp-timeline">
            {updates.map((x) => (
              <li key={x.id} className={`cmp-tl-${x.kind}`}>
                <span className="small">
                  {dayText(x.happened_on)}
                  {x.by_name ? ` · ${x.by_name}` : ""} · {UPDATE_KINDS[x.kind] || x.kind}
                </span>
                <span style={{ whiteSpace: "pre-wrap" }}>{x.body}</span>
                <button type="button" className="link-btn small" onClick={() => deleteUpdate(x)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="small">No follow-ups yet.</p>
        )}
        <form className="stack" style={{ gap: 10 }} onSubmit={addFollowUp}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="cu-date">Date</label>
              <input id="cu-date" type="date" value={u.happened_on} onChange={(e) => setU({ ...u, happened_on: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="cu-who">Who</label>
              <input id="cu-who" list="cu-who-list" value={u.by_name} onChange={(e) => setU({ ...u, by_name: e.target.value })} />
              <datalist id="cu-who-list">
                {Object.values(ASSIGNEES).map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label htmlFor="cu-kind">Type</label>
              <select id="cu-kind" value={u.kind} onChange={(e) => setU({ ...u, kind: e.target.value })}>
                <option value="follow_up">Follow-up (what was done)</option>
                <option value="note">Internal note</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="cu-body">{u.kind === "note" ? "Note" : "What was done"}</label>
            <textarea id="cu-body" rows={3} value={u.body} onChange={(e) => setU({ ...u, body: e.target.value })} placeholder="e.g. Chuck spoke to Zaza and Ibrahim" />
          </div>
          <div>
            <button type="submit" className="btn primary sm" disabled={busy === "update"}>
              {busy === "update" ? "Saving…" : "Add to Timeline"}
            </button>
          </div>
        </form>
      </section>

      <section className="boxed stack" style={{ gap: 12 }}>
        <h2 className="sec-title" style={{ margin: 0 }}>Attachments</h2>
        {(c.attachments || []).length ? (
          <ul className="plain-list" style={{ display: "grid", gap: 6 }}>
            {c.attachments.map((a) => (
              <li key={a.path} className="row" style={{ gap: 10 }}>
                <button type="button" className="link-btn" onClick={async () => setMsg((await openComplaintFile(a)) || "")}>
                  📎 {a.name}
                </button>
                {a.from_email ? <span className="small">from the email</span> : null}
                <button type="button" className="link-btn small" onClick={() => removeFile(a)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="small">No files yet.</p>
        )}
        <div className="field">
          <label htmlFor="cd-files">Add photos, screenshots or the email</label>
          <input id="cd-files" type="file" multiple accept={FILE_TYPES} onChange={upload} disabled={busy === "files"} />
        </div>
      </section>

      <section className="boxed stack" style={{ gap: 12 }}>
        <h2 className="sec-title" style={{ margin: 0 }}>Emails</h2>
        <p className="small" style={{ margin: 0 }}>
          Each button makes a draft from the editable template (Email → Drafts and Templates). Nothing sends until you review it and click Send. The letter about the complaint never names who complained.
        </p>
        <div className="row">
          <button type="button" className="btn ghost sm" onClick={() => draft("ack")} disabled={!ackTo || Boolean(busy)}>
            {busy === "ack" ? "Drafting…" : "Draft Acknowledgement to Complainant"}
          </button>
          <button type="button" className="btn ghost sm" onClick={() => draft("subject")} disabled={!c.subject_tenancy_id || Boolean(busy)}>
            {busy === "subject" ? "Drafting…" : "Draft Letter to the Tenant It's About"}
          </button>
        </div>
        {!ackTo ? <span className="small">Add the complainant&apos;s tenancy or email to draft an acknowledgement.</span> : null}
        {!c.subject_tenancy_id ? <span className="small">Choose the tenancy it&apos;s about to draft the letter.</span> : null}
      </section>
    </div>
  );
}
