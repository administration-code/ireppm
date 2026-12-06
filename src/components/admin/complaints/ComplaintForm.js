"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";
import { loadTenancyOptions } from "@/lib/rent";
import { refreshStaffCounts } from "@/lib/admin-nav";
import TenancyPicker from "@/components/admin/TenancyPicker";
import {
  ASSIGNEES,
  CATEGORIES,
  CHANNELS,
  COMPLAINANT_KINDS,
  SUBJECT_KINDS,
  emailText,
  fromLocalInput,
  toLocalInput,
  notifyChuck,
  uploadComplaintFiles,
  when,
} from "@/lib/complaints";

const FILE_TYPES = "image/*,application/pdf,message/rfc822,.eml,.msg,text/plain,video/mp4,video/quicktime";

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {Object.entries(options).map(([k, v]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>
          {v}
        </button>
      ))}
    </div>
  );
}

// Staff: log a complaint (complaint = null) or edit one. `prefill` comes from ?email=, ?tenancy= or ?unit=.
export default function ComplaintForm({ complaint = null, prefill = {}, onSaved, onCancel }) {
  const router = useRouter();
  const [tenancies, setTenancies] = useState([]);
  const [props, setProps] = useState([]);
  const [email, setEmail] = useState(null);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const c = complaint || {};
  const [f, setF] = useState({
    received_at: toLocalInput(c.received_at),
    channel: c.channel || "email",
    complainant_kind: c.complainant_kind || "tenant",
    complainant_tenancy_id: c.complainant_tenancy_id || prefill.tenancy || "",
    complainant_name: c.complainant_name || "",
    complainant_email: c.complainant_email || "",
    complainant_phone: c.complainant_phone || "",
    property_id: c.property_id || "",
    unit_id: c.unit_id || prefill.unit || "",
    subject_kind: c.subject_kind || "tenant",
    subject_tenancy_id: c.subject_tenancy_id || "",
    subject_unit_id: c.subject_unit_id || "",
    subject_name: c.subject_name || "",
    category: c.category || "noise",
    severity: c.severity || "normal",
    description: c.description || "",
    assignee: c.assignee || "",
    internal_notes: c.internal_notes || "",
    inbound_email_id: c.inbound_email_id || prefill.email || "",
  });
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    const sb = getBrowserClient();
    loadTenancyOptions({ includePast: true }).then(setTenancies, () => setTenancies([]));
    sb.from("properties")
      .select("id, address, archived, units(id, label)")
      .order("address")
      .then(({ data }) => setProps((data || []).filter((p) => !p.archived || p.id === c.property_id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Log as complaint from an email: fill in what we know and link the email.
  useEffect(() => {
    if (complaint || !prefill.email) return;
    getBrowserClient()
      .from("inbound_emails")
      .select("id, received_at, from_name, from_email, subject, body, snippet, tenancy_id, unit_id, property_id, attachments, thread_id")
      .eq("id", prefill.email)
      .maybeSingle()
      .then(({ data: e }) => {
        if (!e) return;
        setEmail(e);
        setF((x) => ({
          ...x,
          received_at: toLocalInput(e.received_at),
          channel: "email",
          complainant_kind: e.tenancy_id ? "tenant" : "other",
          complainant_tenancy_id: e.tenancy_id || "",
          complainant_name: e.tenancy_id ? "" : e.from_name || "",
          complainant_email: e.tenancy_id ? "" : e.from_email || "",
          unit_id: e.unit_id || x.unit_id,
          property_id: e.property_id || x.property_id,
          description: [e.subject ? `Subject: ${e.subject}` : "", emailText(e)].filter(Boolean).join("\n\n"),
        }));
      });
  }, [complaint, prefill.email]);

  // A chosen tenancy fills in the property and unit.
  const tenOf = useMemo(() => new Map(tenancies.map((t) => [t.id, t])), [tenancies]);
  useEffect(() => {
    const t = tenOf.get(f.complainant_tenancy_id);
    if (f.complainant_kind === "tenant" && t?.unit) setF((x) => ({ ...x, unit_id: t.unit.id, property_id: t.unit.property?.id || x.property_id }));
  }, [f.complainant_tenancy_id, f.complainant_kind, tenOf]);
  useEffect(() => {
    const t = tenOf.get(f.subject_tenancy_id);
    if (f.subject_kind === "tenant" && t?.unit) setF((x) => ({ ...x, subject_unit_id: t.unit.id, property_id: x.property_id || t.unit.property?.id || "" }));
  }, [f.subject_tenancy_id, f.subject_kind, tenOf]);
  // Property from the unit when only a unit was given (e.g. ?unit=).
  useEffect(() => {
    if (f.property_id || !f.unit_id || !props.length) return;
    const p = props.find((pp) => (pp.units || []).some((u) => u.id === f.unit_id));
    if (p) setF((x) => ({ ...x, property_id: p.id }));
  }, [f.unit_id, f.property_id, props]);

  const units = props.find((p) => p.id === f.property_id)?.units || [];
  const sortUnits = (list) => list.slice().sort((a, b) => String(a.label).localeCompare(String(b.label), "en", { numeric: true }));
  const emailFiles = (email?.attachments || []).filter((a) => a.path && !a.hidden);

  async function save(e) {
    e.preventDefault();
    setMsg("");
    if (!f.description.trim()) return setMsg("Describe the complaint.");
    if (f.complainant_kind === "tenant" && !f.complainant_tenancy_id) return setMsg("Choose the tenancy of the person who complained, or pick another option.");
    if (f.complainant_kind !== "tenant" && !f.complainant_name.trim()) return setMsg("Add who complained.");
    if (!f.property_id) return setMsg("Choose the property.");
    setBusy(true);
    const row = {
      received_at: fromLocalInput(f.received_at),
      channel: f.channel,
      complainant_kind: f.complainant_kind,
      complainant_tenancy_id: f.complainant_kind === "tenant" ? f.complainant_tenancy_id || null : null,
      complainant_name: f.complainant_name.trim() || null,
      complainant_email: f.complainant_email.trim() || null,
      complainant_phone: f.complainant_phone.trim() || null,
      property_id: f.property_id || null,
      unit_id: f.unit_id || null,
      subject_kind: f.subject_kind,
      subject_tenancy_id: f.subject_kind === "tenant" ? f.subject_tenancy_id || null : null,
      subject_unit_id: f.subject_kind === "tenant" ? f.subject_unit_id || null : null,
      subject_name: f.subject_name.trim() || null,
      category: f.category,
      severity: f.severity,
      description: f.description.trim(),
      assignee: f.assignee || null,
      internal_notes: f.internal_notes.trim() || null,
      inbound_email_id: f.inbound_email_id || null,
    };
    const sb = getBrowserClient();
    if (complaint) {
      const { error } = await sb.from("complaints").update(row).eq("id", complaint.id);
      setBusy(false);
      if (error) return setMsg(error.message);
      refreshStaffCounts();
      if (row.assignee === "chuck" && complaint.assignee !== "chuck") await notifyChuck(complaint.id);
      return onSaved?.();
    }
    row.attachments = emailFiles.map((a) => ({ bucket: "maintenance-photos", path: a.path, name: a.name, type: a.type || "", from_email: true }));
    const { data, error } = await sb.from("complaints").insert(row).select("id, attachments").single();
    if (error) {
      setBusy(false);
      return setMsg(/relation .*complaints|does not exist/i.test(error.message) ? "Run migration 0121 first." : error.message);
    }
    if (files.length) {
      const up = await uploadComplaintFiles(data, files);
      if (up.error) setMsg(`Saved, but ${up.error}`);
    }
    if (row.assignee === "chuck") await notifyChuck(data.id);
    refreshStaffCounts();
    router.push(`/admin/complaints/${data.id}`);
  }

  return (
    <form className="stack" style={{ gap: 18 }} onSubmit={save}>
      {email ? (
        <div className="boxed small">
          From the email <Link href={`/admin/inbox/${email.id}`}>“{email.subject || "(no subject)"}”</Link> from {email.from_name || email.from_email}, {when(email.received_at)}.
          {emailFiles.length ? ` Its ${emailFiles.length === 1 ? "attachment is" : `${emailFiles.length} attachments are`} linked too.` : ""}
        </div>
      ) : null}

      <fieldset className="boxed stack" style={{ gap: 12 }}>
        <legend className="eyebrow">Received</legend>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="c-at">Date and time received</label>
            <input id="c-at" type="datetime-local" value={f.received_at} onChange={(e) => set("received_at", e.target.value)} required />
          </div>
        </div>
        <span className="small">How it came in</span>
        <Seg label="How it came in" value={f.channel} options={CHANNELS} onChange={(v) => set("channel", v)} />
      </fieldset>

      <fieldset className="boxed stack" style={{ gap: 12 }}>
        <legend className="eyebrow">Who Complained</legend>
        <Seg label="Who complained" value={f.complainant_kind} options={COMPLAINANT_KINDS} onChange={(v) => set("complainant_kind", v)} />
        {f.complainant_kind === "tenant" ? (
          <TenancyPicker id="c-from" tenancies={tenancies} value={f.complainant_tenancy_id} onChange={(v) => set("complainant_tenancy_id", v)} label="Their tenancy" />
        ) : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="c-name">{f.complainant_kind === "tenant" ? "Name (if only one person on the lease complained)" : "Name or description"}</label>
            <input id="c-name" value={f.complainant_name} onChange={(e) => set("complainant_name", e.target.value)} placeholder={f.complainant_kind === "neighbour" ? "e.g. Neighbour at 1757" : ""} />
          </div>
          {f.complainant_kind !== "tenant" ? (
            <>
              <div className="field">
                <label htmlFor="c-email">Email</label>
                <input id="c-email" type="email" value={f.complainant_email} onChange={(e) => set("complainant_email", e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="c-phone">Phone</label>
                <input id="c-phone" type="tel" value={f.complainant_phone} onChange={(e) => set("complainant_phone", e.target.value)} />
              </div>
            </>
          ) : null}
        </div>
      </fieldset>

      <fieldset className="boxed stack" style={{ gap: 12 }}>
        <legend className="eyebrow">Where</legend>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="c-prop">Property</label>
            <select id="c-prop" value={f.property_id} onChange={(e) => setF((x) => ({ ...x, property_id: e.target.value, unit_id: "" }))}>
              <option value="">Choose a property…</option>
              {props.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.address}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="c-unit">Unit (where the person who complained lives, if a tenant)</label>
            <select id="c-unit" value={f.unit_id} onChange={(e) => set("unit_id", e.target.value)}>
              <option value="">Not a unit / whole property</option>
              {sortUnits(units).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </fieldset>

      <fieldset className="boxed stack" style={{ gap: 12 }}>
        <legend className="eyebrow">Who It&apos;s About</legend>
        <Seg label="Who it's about" value={f.subject_kind} options={SUBJECT_KINDS} onChange={(v) => set("subject_kind", v)} />
        {f.subject_kind === "tenant" ? (
          <>
            <TenancyPicker id="c-about" tenancies={tenancies} value={f.subject_tenancy_id} onChange={(v) => set("subject_tenancy_id", v)} label="Their tenancy (if known)" />
            <div className="form-grid">
              <div className="field">
                <label htmlFor="c-sunit">Unit it&apos;s about</label>
                <select id="c-sunit" value={f.subject_unit_id} onChange={(e) => set("subject_unit_id", e.target.value)}>
                  <option value="">Choose a unit…</option>
                  {sortUnits(units).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                  {f.subject_unit_id && !units.some((u) => u.id === f.subject_unit_id) ? <option value={f.subject_unit_id}>(another property&apos;s unit)</option> : null}
                </select>
              </div>
            </div>
          </>
        ) : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="c-sname">Name or description (optional)</label>
            <input id="c-sname" value={f.subject_name} onChange={(e) => set("subject_name", e.target.value)} placeholder="e.g. the basement tenant, a visitor" />
          </div>
        </div>
      </fieldset>

      <fieldset className="boxed stack" style={{ gap: 12 }}>
        <legend className="eyebrow">The Complaint</legend>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="c-cat">Category</label>
            <select
              id="c-cat"
              value={f.category}
              onChange={(e) => setF((x) => ({ ...x, category: e.target.value, severity: ["harassment", "safety"].includes(e.target.value) ? "urgent" : x.severity }))}
            >
              {Object.entries(CATEGORIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="c-assign">Assigned to</label>
            <select id="c-assign" value={f.assignee} onChange={(e) => set("assignee", e.target.value)}>
              <option value="">No one yet</option>
              {Object.entries(ASSIGNEES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>
        <span className="small">Severity (urgent: threats, violence or safety)</span>
        <Seg label="Severity" value={f.severity} options={{ normal: "Normal", urgent: "Urgent" }} onChange={(v) => set("severity", v)} />
        <div className="field">
          <label htmlFor="c-desc">Description</label>
          <textarea id="c-desc" rows={7} value={f.description} onChange={(e) => set("description", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="c-notes">Internal notes (staff only)</label>
          <textarea id="c-notes" rows={3} value={f.internal_notes} onChange={(e) => set("internal_notes", e.target.value)} />
        </div>
        {!complaint ? (
          <div className="field">
            <label htmlFor="c-files">Attachments (photos, screenshots, the email)</label>
            <input id="c-files" type="file" multiple accept={FILE_TYPES} onChange={(e) => setFiles([...(e.target.files || [])])} />
          </div>
        ) : null}
      </fieldset>

      {msg ? <p className="err" role="alert">{msg}</p> : null}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "Saving…" : complaint ? "Save Changes" : "Log Complaint"}
        </button>
        {onCancel ? (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <Link className="btn ghost" href="/admin/complaints">
            Cancel
          </Link>
        )}
      </div>
    </form>
  );
}
