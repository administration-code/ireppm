"use client";

import { useCallback, useEffect, useId, useState } from "react";
import ClosedList from "@/components/admin/ClosedList";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { todayISO } from "@/lib/rent";
import {
  APPLICANT_COLS,
  APPLICANT_SOURCE,
  APPLICANT_STATUS,
  OPEN_STATUSES,
  WITHDRAWN_DOC_DAYS,
  applicantNames,
  convertBlockers,
  currentLease,
  peopleOf,
  refusedFile,
  shortDay,
  waitingOn,
} from "@/lib/applicants";
import ApplicantForm from "./ApplicantForm";

const LEASE_COLS = "id, status, title, recipients, created_at, sent_at, completed_at, tenancy_id, unit_id, applicant_id, terms";
const SIG_LABEL = { draft: "Draft (not sent)", sent: "Sent", delivered: "Opened", completed: "Signed by everyone", declined: "Declined", voided: "Voided" };

async function token() {
  const { data } = await getBrowserClient().auth.getSession();
  return data?.session?.access_token || "";
}
const daysUntil = (iso) => Math.round((Date.parse(`${iso}T12:00:00`) - Date.parse(`${todayISO()}T12:00:00`)) / 86400000);
const addDays = (iso, n) => {
  const d = new Date(iso);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" });
};

async function loadAll(unitId) {
  const sb = getBrowserClient();
  let q = sb.from("applicants").select(APPLICANT_COLS).order("move_in_date", { ascending: true, nullsFirst: false });
  if (unitId) q = q.eq("unit_id", unitId);
  else q = q.or(`status.in.(${OPEN_STATUSES.join(",")}),updated_at.gte.${new Date(Date.now() - 60 * 86400000).toISOString()}`);
  const { data: list, error } = await q;
  if (error) return { missing: true, list: [], leases: [], units: [], loose: [] };
  const ids = (list || []).map((a) => a.id);
  const unitIds = [...new Set((list || []).map((a) => a.unit_id).concat(unitId ? [unitId] : []))];
  const [leases, units, loose] = await Promise.all([
    ids.length ? sb.from("signature_requests").select(LEASE_COLS).eq("kind", "lease").in("applicant_id", ids) : { data: [] },
    sb.from("units").select("id, label, status, property:properties(id, address, archived)"),
    unitIds.length
      ? sb.from("signature_requests").select(LEASE_COLS).eq("kind", "lease").in("unit_id", unitIds).is("applicant_id", null).is("tenancy_id", null).in("status", ["draft", "sent", "delivered", "completed"])
      : { data: [] },
  ]);
  const unitOpts = (units.data || [])
    .filter((u) => u.property && !u.property.archived && !/^Other \(/.test(u.label || ""))
    .map((u) => ({ id: u.id, status: u.status, propertyId: u.property.id, label: `${u.property.address}, ${u.label}` }))
    .sort((a, b) => Number(b.status === "vacant") - Number(a.status === "vacant") || a.label.localeCompare(b.label, "en", { numeric: true }));
  return { missing: false, list: list || [], leases: leases.data || [], units: unitOpts, loose: loose.data || [] };
}

// Staff: applicants added by hand (approved off-site), on Leasing → Applications and on a unit's page.
export default function Applicants({ unitId = null, canAdd = true, title = "Approved Applicants" }) {
  const [state, setState] = useState(null);
  const [adding, setAdding] = useState(false);
  const reload = useCallback(() => loadAll(unitId).then(setState), [unitId]);
  useEffect(() => {
    reload();
  }, [reload]);

  if (!state) return unitId ? null : <p className="small">Loading applicants…</p>;
  if (state.missing) return unitId ? null : <div className="warnbox">Run migration 0128 to add applicants by hand.</div>;
  const open = state.list.filter((a) => OPEN_STATUSES.includes(a.status));
  const closed = state.list.filter((a) => !OPEN_STATUSES.includes(a.status));
  if (unitId && !state.list.length && !canAdd) return null;

  return (
    <section className="stack" style={{ gap: 12 }} aria-label={title} id="applicants">
      <div className="req-top" style={{ alignItems: "center" }}>
        <h2 className="h3" style={{ margin: 0 }}>
          {title}
          {open.length ? <span className="badge" style={{ marginLeft: 8 }}>{open.length}</span> : null}
        </h2>
        {canAdd && !adding ? (
          <button type="button" className="btn sm" onClick={() => setAdding(true)}>
            Add Applicant
          </button>
        ) : null}
      </div>
      {!unitId ? <p className="small" style={{ margin: 0 }}>Applicants approved off the website (referrals, landlord-sourced). Website applications are listed below.</p> : null}
      {adding ? (
        <ApplicantForm
          units={state.units}
          unitId={unitId}
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            reload();
          }}
        />
      ) : null}
      {state.list.length ? (
        <>
        <ul className="req-list">
          {open.map((a) => (
            <ApplicantCard
              key={a.id}
              a={a}
              units={state.units}
              lease={currentLease(state.leases.filter((l) => l.applicant_id === a.id))}
              loose={state.loose.filter((l) => l.unit_id === a.unit_id)}
              showUnit={!unitId}
              onChange={reload}
            />
          ))}
        </ul>
        {!open.length && !unitId ? <p className="small" style={{ margin: 0 }}>No open applicants added by hand.</p> : null}
        <ClosedList count={closed.length} what="applicants">
          <ul className="req-list">
            {closed.map((a) => (
              <ApplicantCard
                key={a.id}
                a={a}
                units={state.units}
                lease={currentLease(state.leases.filter((l) => l.applicant_id === a.id))}
                loose={state.loose.filter((l) => l.unit_id === a.unit_id)}
                showUnit={!unitId}
                onChange={reload}
              />
            ))}
          </ul>
        </ClosedList>
        </>
      ) : !adding && !unitId ? (
        <p className="small">No applicants added by hand.</p>
      ) : null}
    </section>
  );
}

function ApplicantCard({ a, units, lease, loose, showUnit, onChange }) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const [busy, setBusy] = useState(false);
  const unit = units.find((u) => u.id === a.unit_id);
  const isOpen = OPEN_STATUSES.includes(a.status);
  const effective = a.status === "approved" && lease && ["sent", "delivered"].includes(lease.status) ? "lease_out" : isOpen && lease?.status === "completed" ? "lease_signed" : a.status;
  const blockers = convertBlockers(a, lease);
  const people = peopleOf(a);
  const docs = Array.isArray(a.documents) ? a.documents : [];

  async function patch(changes, ok = "Saved.") {
    setBusy(true);
    setMsg({ kind: "", text: "" });
    const { error } = await getBrowserClient().from("applicants").update(changes).eq("id", a.id);
    setBusy(false);
    if (error) return setMsg({ kind: "err", text: "That didn't save. Try again." });
    setMsg({ kind: "ok", text: ok });
    onChange();
  }

  async function linkLease(leaseId) {
    if (!leaseId) return;
    const l = loose.find((x) => x.id === leaseId);
    const { error } = await getBrowserClient().from("signature_requests").update({ applicant_id: a.id }).eq("id", leaseId);
    if (error) return setMsg({ kind: "err", text: "Couldn't link that lease." });
    const next = l?.status === "completed" ? "lease_signed" : ["sent", "delivered"].includes(l?.status) ? "lease_out" : null;
    if (next && a.status === "approved") await getBrowserClient().from("applicants").update({ status: next }).eq("id", a.id);
    onChange();
  }

  async function withdraw() {
    const extra = lease && ["sent", "delivered", "draft"].includes(lease.status) ? "\n\nTheir lease is still open in DocuSign: void it there (or on the Signatures page) as well." : "";
    if (!window.confirm(`Mark ${applicantNames(a)} as withdrawn? The unit goes back to vacant, and their uploaded documents are deleted by the privacy clean-up in ${WITHDRAWN_DOC_DAYS} days.${extra}`)) return;
    await patch({ status: "withdrawn", withdrawn_at: new Date().toISOString() }, "Withdrawn.");
  }

  async function upload(e) {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length) return;
    const bad = files.filter((f) => refusedFile(f.name));
    if (bad.length) return setMsg({ kind: "err", text: `Not uploaded: ${bad.map((f) => f.name).join(", ")}. ID, licences, SIN, payslips and bank statements aren't kept.` });
    setBusy(true);
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    const res = await fetch(`/api/admin/applicants/${a.id}/files`, { method: "POST", headers: { Authorization: `Bearer ${await token()}` }, body: fd });
    const out = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMsg({ kind: "err", text: out.error || "Upload failed." });
    onChange();
  }
  async function openDoc(path) {
    const res = await fetch(`/api/admin/applicants/${a.id}/files?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${await token()}` } });
    const out = await res.json().catch(() => ({}));
    if (out.url) window.open(out.url, "_blank", "noopener");
    else setMsg({ kind: "err", text: out.error || "Couldn't open it." });
  }
  async function removeDoc(path, name) {
    if (!window.confirm(`Delete ${name}? This can't be undone.`)) return;
    const res = await fetch(`/api/admin/applicants/${a.id}/files?path=${encodeURIComponent(path)}`, { method: "DELETE", headers: { Authorization: `Bearer ${await token()}` } });
    if (!res.ok) return setMsg({ kind: "err", text: "Couldn't delete it." });
    onChange();
  }

  if (editing)
    return (
      <li className="req">
        <ApplicantForm
          applicant={a}
          units={units}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChange();
          }}
        />
      </li>
    );

  const due = a.move_in_date ? daysUntil(a.move_in_date) : null;
  return (
    <li className="req">
      <div className="req-top">
        <div className="req-who">
          <h3>{applicantNames(a)}</h3>
          {people.map((p, i) => (
            <span key={i} className="small">
              {p.full_name}
              {p.email ? ` · ${p.email}` : ""}
              {p.phone ? ` · ${p.phone}` : ""}
            </span>
          ))}
        </div>
        <span className={`pill ${effective === "withdrawn" ? "as-withdrawn" : effective === "converted" ? "us-leased" : "us-applicant"}`}>{APPLICANT_STATUS[effective] || effective}</span>
      </div>

      <dl className="req-facts">
        {showUnit ? (
          <div>
            <dt>Unit</dt>
            <dd>{unit ? <Link href={`/admin/units/${a.unit_id}#applicants`}>{unit.label}</Link> : "Unit removed"}</dd>
          </div>
        ) : null}
        <div>
          <dt>Rent</dt>
          <dd className="num">{a.rent != null ? `${money(a.rent)} / month` : "Not set"}</dd>
        </div>
        <div>
          <dt>Last month&apos;s rent</dt>
          <dd className="num">{a.last_month_deposit != null ? money(a.last_month_deposit) : "None"}</dd>
        </div>
        <div>
          <dt>Key deposit</dt>
          <dd className="num">{Number(a.key_deposit || 0) > 0 ? money(a.key_deposit) : "None"}</dd>
        </div>
        <div>
          <dt>Target move-in</dt>
          <dd>
            {a.move_in_date ? shortDay(a.move_in_date) + `, ${a.move_in_date.slice(0, 4)}` : "Not set"}
            {isOpen && due !== null ? <span className="small sub-line">{due > 0 ? `in ${due} days` : due === 0 ? "today" : `${-due} days ago`}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Guarantor</dt>
          <dd>{a.guarantor_name ? `${a.guarantor_name}${a.guarantor_email ? ` · ${a.guarantor_email}` : ""}` : "None"}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{APPLICANT_SOURCE[a.source] || a.source}</dd>
        </div>
      </dl>
      {a.notes ? <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{a.notes}</p> : null}

      <div className="stack" style={{ gap: 6 }}>
        <h4 className="eyebrow">Lease</h4>
        {lease ? (
          <span className="small">
            <Link href={`/admin/signatures/${lease.id}`}>{lease.title || "Lease"}</Link> · {SIG_LABEL[lease.status] || lease.status}
            {lease.status !== "completed" && waitingOn(lease).length ? ` · waiting on ${waitingOn(lease).join(", ")}` : ""}
            {lease.terms?.start_date ? ` · starts ${shortDay(lease.terms.start_date)}` : ""}
          </span>
        ) : isOpen ? (
          <div className="req-actions" style={{ flexWrap: "wrap" }}>
            <Link className="btn ghost sm" href={`/admin/signatures/new?kind=lease&unit=${a.unit_id}&applicant=${a.id}`}>
              Send Lease for Signature
            </Link>
            {loose.length ? (
              <select aria-label="Link a lease already made for this unit" defaultValue="" onChange={(e) => linkLease(e.target.value)}>
                <option value="">Link a lease already made…</option>
                {loose.map((l) => (
                  <option key={l.id} value={l.id}>
                    {(l.title || "Lease") + ` · ${SIG_LABEL[l.status] || l.status} · ${String(l.created_at).slice(0, 10)}`}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        ) : (
          <span className="small">No lease linked.</span>
        )}
      </div>

      {isOpen ? (
        <div className="stack" style={{ gap: 6 }}>
          <h4 className="eyebrow">First and Last</h4>
          <div className="req-actions" style={{ flexWrap: "wrap", gap: 16 }}>
            <Received label="First month's rent" value={a.first_received_on} amount={a.rent} disabled={busy} onSave={(v) => patch({ first_received_on: v })} />
            {Number(a.last_month_deposit || 0) > 0 ? (
              <Received label="Last month's rent" value={a.lmr_received_on} amount={a.last_month_deposit} disabled={busy} onSave={(v) => patch({ lmr_received_on: v })} />
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="stack" style={{ gap: 6 }}>
        <h4 className="eyebrow">Documents</h4>
        {docs.length ? (
          <ul className="doc-list">
            {docs.map((d) => (
              <li key={d.path}>
                <span className="doc-name">
                  <b>{d.name}</b>
                  <span className="small">{String(d.uploaded_at || "").slice(0, 10)}</span>
                </span>
                <span className="req-actions">
                  <button type="button" className="link-btn small" onClick={() => openDoc(d.path)}>
                    View
                  </button>
                  <button type="button" className="link-btn small" onClick={() => removeDoc(d.path, d.name)}>
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : a.docs_deleted_at ? (
          <p className="small">Documents deleted by the privacy clean-up.</p>
        ) : null}
        {a.status === "withdrawn" && docs.length && a.withdrawn_at ? (
          <p className="small retention-note">Documents will be deleted automatically on {addDays(a.withdrawn_at, WITHDRAWN_DOC_DAYS)}, as promised in our privacy policy.</p>
        ) : null}
        {isOpen ? (
          <div className="field">
            <label htmlFor={`${id}-up`} className="small">
              Add a document (e.g. ODSP approval letter). No ID, licences, SIN, payslips or bank statements.
            </label>
            <input id={`${id}-up`} type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx" onChange={upload} disabled={busy} />
          </div>
        ) : null}
      </div>

      {a.status === "converted" && a.tenancy_id ? (
        <p className="small okbox" style={{ margin: 0 }}>
          Converted {a.converted_at ? shortDay(a.converted_at) : ""}.{" "}
          <Link href={`/admin/units/${a.unit_id}#tenancy-${a.tenancy_id}`}>Open the tenancy</Link>
        </p>
      ) : null}

      {converting ? (
        <ConvertForm a={a} lease={lease} blockers={blockers} onCancel={() => setConverting(false)} onDone={() => (setConverting(false), onChange())} />
      ) : null}

      <div className="req-actions">
        {isOpen ? (
          <>
            <button type="button" className="btn primary sm" onClick={() => setConverting(true)} disabled={converting}>
              Convert to Tenancy
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" className="btn ghost sm" onClick={withdraw} disabled={busy}>
              Withdraw
            </button>
          </>
        ) : a.status === "withdrawn" ? (
          <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>
            Edit
          </button>
        ) : null}
        {msg.text ? (
          <span className={`small ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"}>
            {msg.text}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function Received({ label, value, amount, disabled, onSave }) {
  const id = useId();
  const [date, setDate] = useState(value || todayISO());
  return (
    <span className="req-actions" style={{ gap: 8, flexWrap: "wrap" }}>
      <label className="check-line" htmlFor={`${id}-c`}>
        <input id={`${id}-c`} type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={(e) => onSave(e.target.checked ? date : null)} />
        {label}
        {amount != null ? ` (${money(amount)})` : ""} received
      </label>
      <input
        aria-label={`${label} received on`}
        type="date"
        value={value || date}
        disabled={disabled}
        onChange={(e) => (setDate(e.target.value), value ? onSave(e.target.value || null) : null)}
        style={{ width: "auto" }}
      />
    </span>
  );
}

function ConvertForm({ a, lease, blockers, onCancel, onDone }) {
  const id = useId();
  const leaseStart = lease?.terms?.start_date || "";
  const [start, setStart] = useState(a.move_in_date || leaseStart || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function go() {
    setBusy(true);
    setError("");
    const res = await fetch(`/api/admin/applicants/${a.id}/convert`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
      body: JSON.stringify({ start_date: start }),
    });
    const out = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(out.error || "That didn't work. Try again.");
    onDone();
  }
  return (
    <div className="boxed stack" style={{ gap: 10 }}>
      <h4 className="sub-title" style={{ margin: 0 }}>
        Convert to Tenancy
      </h4>
      {blockers.length ? (
        <div className="warnbox">
          Not ready yet:
          <ul style={{ margin: "6px 0 0" }}>
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="small" style={{ margin: 0 }}>
          Makes the tenancy with {peopleOf(a).map((p) => p.full_name).join(", ")} as tenants (in this order), {a.rent != null ? `${money(a.rent)} rent` : "the lease's rent"}
          {Number(a.last_month_deposit || 0) > 0 ? `, ${money(a.last_month_deposit)} last month's rent` : ""}
          {Number(a.key_deposit || 0) > 0 ? `, ${money(a.key_deposit)} key deposit` : ""}. Their remembered email addresses and past emails move to the tenancy.
          If the signed lease already made the tenancy, it uses that one.
        </p>
      )}
      <div className="field" style={{ maxWidth: 240 }}>
        <label htmlFor={`${id}-s`}>Tenancy start (move-in)</label>
        <input id={`${id}-s`} type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        {leaseStart && start && start !== leaseStart ? <span className="small">The lease says {shortDay(leaseStart)}.</span> : null}
      </div>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="req-actions">
        <button type="button" className="btn primary sm" onClick={go} disabled={busy || blockers.length > 0 || !start}>
          {busy ? "Converting…" : "Convert to Tenancy"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
