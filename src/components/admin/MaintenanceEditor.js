"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";
import { refreshStaffCounts } from "@/lib/admin-nav";
import { DEFAULT_HST_PERCENT, checkDollars, dollarsOrNull, orNull, propertyTitle, sortTenants, text } from "@/lib/admin-properties";
import { money } from "@/lib/format";
import {
  CATEGORIES,
  CHARGE_TO,
  OWNER_APPROVAL,
  PHOTO_BUCKET,
  SIGNED_PHOTO_SECONDS,
  SOURCES,
  STATUS,
  URGENCY,
  fromLocalInput,
  isVideo,
  needsEntryNotice,
  entryNotRequired,
  prettyDateTime,
  toLocalInput,
} from "@/lib/maintenance";
import { MaintenancePills } from "./MaintenanceBadges";
import { partnerName } from "./MaintenanceTable";
import ReporterEditor from "./ReporterEditor";
import EstimateBox from "./EstimateBox";
import WorkOrderInvoiceEditor from "./WorkOrderInvoiceEditor";
import PhotoPicker, { uploadPhotos } from "./PhotoPicker";
import { specialKind } from "@/lib/maintenance-units";

const REQUEST_SELECT = `*,
  unit:units(id, label, property:properties(id, address, city, owner:owners(id, name, email, phone))),
  tenancy:tenancies(id, status, tenancy_tenants(full_name, email, phone, is_primary, created_at))`;

const telHref = (phone) => `tel:${String(phone).replace(/[^\d+]/g, "")}`;

function toForm(r) {
  return {
    status: r.status,
    category: r.category,
    urgency: r.urgency,
    partner_id: r.partner_id || "",
    scheduled_for: toLocalInput(r.scheduled_for),
    estimated_cost: text(r.estimated_cost),
    estimate_plus_hst: Boolean(r.estimate_plus_hst),
    actual_cost: text(r.actual_cost),
    partner_pay: text(r.partner_pay),
    partner_hst: r.partner_hst !== false,
    owner_approval: r.owner_approval || "not_needed",
    charge_to: r.charge_to || "owner",
    entry_notice_served_at: toLocalInput(r.entry_notice_served_at),
    tenant_update: text(r.tenant_update),
    staff_notes: text(r.staff_notes),
  };
}

function toRow(f) {
  return {
    status: f.status,
    category: f.category,
    urgency: f.urgency,
    partner_id: f.partner_id || null,
    scheduled_for: fromLocalInput(f.scheduled_for),
    estimated_cost: dollarsOrNull(f.estimated_cost),
    estimate_plus_hst: Boolean(f.estimate_plus_hst),
    actual_cost: dollarsOrNull(f.actual_cost),
    partner_pay: f.partner_id ? dollarsOrNull(f.partner_pay) : null,
    partner_hst: Boolean(f.partner_hst),
    owner_approval: f.owner_approval,
    charge_to: f.charge_to,
    entry_notice_served_at: fromLocalInput(f.entry_notice_served_at),
    tenant_update: orNull(f.tenant_update),
    staff_notes: orNull(f.staff_notes),
  };
}

function Contact({ person }) {
  return (
    <ul className="plain-list">
      <li>
        <b>{person.full_name || person.name}</b>
      </li>
      {person.phone ? (
        <li>
          <a href={telHref(person.phone)}>{person.phone}</a>
        </li>
      ) : null}
      {person.email ? (
        <li>
          <a href={`mailto:${person.email}`}>{person.email}</a>
        </li>
      ) : null}
    </ul>
  );
}

function Photos({ photos }) {
  const [urls, setUrls] = useState({});
  const paths = (photos || []).map((p) => p.path).filter(Boolean);
  const key = paths.join("|");

  useEffect(() => {
    if (!key) return;
    let alive = true;
    getBrowserClient()
      .storage.from(PHOTO_BUCKET)
      .createSignedUrls(key.split("|"), SIGNED_PHOTO_SECONDS)
      .then(({ data }) => {
        if (!alive || !data) return;
        setUrls(Object.fromEntries(data.filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl])));
      });
    return () => {
      alive = false;
    };
  }, [key]);

  if (!paths.length) return <p className="small">No photos or videos sent.</p>;
  return (
    <>
      <ul className="photo-grid">
        {photos.map((p) => (
          <li key={p.path} className="maint-photo">
            {urls[p.path] ? (
              isVideo(p.name || p.path) ? (
                <video src={urls[p.path]} controls preload="metadata" />
              ) : (
                <a href={urls[p.path]} target="_blank" rel="noreferrer">
                  <img src={urls[p.path]} alt={p.name || "Photo sent with the request"} />
                </a>
              )
            ) : (
              <span className="small">Loading…</span>
            )}
            <span className="small">{p.name}</span>
          </li>
        ))}
      </ul>
      <p className="small">Photo links expire after 5 minutes. Refresh the page to see them again.</p>
    </>
  );
}

export default function MaintenanceEditor({ id }) {
  const [state, setState] = useState({ loading: true, request: null, partners: [], error: "" });
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const router = useRouter();
  const [editingReporter, setEditingReporter] = useState(false);
  const [confirming, setConfirming] = useState("");
  const [editingReport, setEditingReport] = useState(false);
  const [report, setReport] = useState(null);
  const [reason, setReason] = useState("");
  const [newFiles, setNewFiles] = useState([]);
  const [photoMsg, setPhotoMsg] = useState("");
  const [uploading, setUploading] = useState(false);

  async function reload() {
    const { data } = await getBrowserClient().from("maintenance_requests").select(REQUEST_SELECT).eq("id", id).maybeSingle();
    if (data) setState((s) => ({ ...s, request: data }));
  }

  useEffect(() => {
    let alive = true;
    const sb = getBrowserClient();
    Promise.all([
      sb.from("maintenance_requests").select(REQUEST_SELECT).eq("id", id).maybeSingle(),
      sb.from("partners").select("id, name, company, trades, active").order("name"),
    ]).then(([req, partners]) => {
      if (!alive) return;
      setState({
        loading: false,
        request: req.data,
        partners: partners.data || [],
        error: req.error ? "We couldn't load this request. Refresh the page to try again." : "",
      });
      if (req.data) setForm(toForm(req.data));
    });
    return () => {
      alive = false;
    };
  }, [id]);

  const { loading, request, partners, error } = state;
  if (loading) return <p className="small">Loading request…</p>;
  if (!request || !form) {
    return (
      <div className="empty">
        <h2>{error ? "Something went wrong" : "Request not found"}</h2>
        <p>{error || "It may have been removed."}</p>
        <Link className="btn ghost" href="/admin/maintenance">
          Back to Maintenance
        </Link>
      </div>
    );
  }

  const update = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setMsg({ kind: "", text: "" });
  };

  function applySaved(data) {
    setState((s) => ({ ...s, request: { ...s.request, ...data } }));
    setForm(toForm({ ...request, ...data }));
  }

  async function save(e) {
    e.preventDefault();
    const problem =
      checkDollars(form.estimated_cost, "The estimated cost") ||
      checkDollars(form.actual_cost, "The actual cost") ||
      checkDollars(form.partner_pay, "The partner's price");
    if (problem) return setMsg({ kind: "err", text: problem });
    setSaving(true);
    const { data, error: saveError } = await getBrowserClient()
      .from("maintenance_requests")
      .update(toRow(form))
      .eq("id", request.id)
      .select("*")
      .single();
    setSaving(false);
    if (saveError) return setMsg({ kind: "err", text: "We couldn't save this request. Check the fields and try again." });
    applySaved(data);
    refreshStaffCounts();
    setMsg({ kind: "ok", text: "Request saved." });
  }

  async function markNoticeServed() {
    setSaving(true);
    const { data, error: saveError } = await getBrowserClient()
      .from("maintenance_requests")
      .update({ entry_notice_served_at: new Date().toISOString() })
      .eq("id", request.id)
      .select("*")
      .single();
    setSaving(false);
    if (saveError) return setMsg({ kind: "err", text: "We couldn't mark the notice as served. Try again." });
    applySaved(data);
    setMsg({ kind: "ok", text: "Entry notice marked as served." });
  }

  async function addPhotos() {
    if (!newFiles.length) return;
    setUploading(true);
    setPhotoMsg("");
    const sb = getBrowserClient();
    const { data: auth } = await sb.auth.getUser();
    const up = await uploadPhotos(sb, auth?.user?.id || "staff", newFiles);
    if (up.error) {
      setUploading(false);
      return setPhotoMsg(up.error);
    }
    const { error: saveError } = await sb
      .from("maintenance_requests")
      .update({ photos: [...(request.photos || []), ...up.photos] })
      .eq("id", request.id);
    if (saveError) {
      await sb.storage.from(PHOTO_BUCKET).remove(up.photos.map((p) => p.path));
      setUploading(false);
      return setPhotoMsg("We couldn't attach the photos. Try again.");
    }
    setNewFiles([]);
    setUploading(false);
    setPhotoMsg("Photos added.");
    await reload();
  }

  function startEditReport() {
    setReport({
      title: request.title || "",
      description: request.description || "",
      source: request.source,
      permission_to_enter: Boolean(request.permission_to_enter),
      access_notes: request.access_notes || "",
    });
    setEditingReport(true);
  }

  async function saveReport() {
    if (!report.title.trim()) return setMsg({ kind: "err", text: "Add a short title." });
    setSaving(true);
    const { data, error: saveError } = await getBrowserClient()
      .from("maintenance_requests")
      .update({
        title: report.title.trim(),
        description: report.description.trim() || null,
        source: report.source,
        permission_to_enter: report.permission_to_enter,
        access_notes: report.access_notes.trim() || null,
      })
      .eq("id", request.id)
      .select("*")
      .single();
    setSaving(false);
    if (saveError) return setMsg({ kind: "err", text: "We couldn't save those details. Try again." });
    applySaved(data);
    setEditingReport(false);
    setMsg({ kind: "ok", text: "Details saved." });
  }

  async function withdraw() {
    setSaving(true);
    const stamp = new Date().toLocaleDateString("en-CA");
    const note = `Withdrawn ${stamp}${reason.trim() ? `: ${reason.trim()}` : ""}`;
    const { data, error: saveError } = await getBrowserClient()
      .from("maintenance_requests")
      .update({ status: "cancelled", staff_notes: [note, request.staff_notes].filter(Boolean).join("\n\n") })
      .eq("id", request.id)
      .select("*")
      .single();
    setSaving(false);
    if (saveError) return setMsg({ kind: "err", text: "We couldn't withdraw this request. Try again." });
    applySaved(data);
    setConfirming("");
    setReason("");
    refreshStaffCounts();
    setMsg({ kind: "ok", text: "Request withdrawn. It's kept as Cancelled." });
  }

  async function remove() {
    setSaving(true);
    const sb = getBrowserClient();
    const { error: delError } = await sb.from("maintenance_requests").delete().eq("id", request.id);
    if (delError) {
      setSaving(false);
      return setMsg({ kind: "err", text: "We couldn't delete this request. Try again." });
    }
    const paths = (request.photos || []).map((p) => p.path).filter(Boolean);
    if (paths.length) await sb.storage.from(PHOTO_BUCKET).remove(paths);
    refreshStaffCounts();
    router.replace("/admin/maintenance");
  }

  const charged = request.status === "completed" && Number(request.actual_cost || 0) > 0;

  const property = request.unit?.property;
  const unitKind = specialKind(request.unit);
  const owner = property?.owner;
  const tenants = sortTenants(request.tenancy?.tenancy_tenants || []);
  const reporter =
    request.reporter_name || request.reporter_phone || request.reporter_email
      ? { full_name: request.reporter_name || "Reporter", phone: request.reporter_phone, email: request.reporter_email }
      : null;

  const isMatch = (p) => (p.trades || []).includes(form.category);
  const usable = partners.filter((p) => p.active || p.id === form.partner_id);
  const matching = usable.filter(isMatch);
  const others = usable.filter((p) => !isMatch(p));

  return (
    <div className="stack" style={{ gap: 24 }}>
      <div>
        <Link className="back" href="/admin/maintenance">
          ← All maintenance
        </Link>
        <span className="eyebrow">
          Staff · Maintenance · {property ? propertyTitle(property) : "Unknown property"}
          {request.unit?.label ? `, ${request.unit.label}` : ""}
        </span>
        <h1 className="admin-title">{request.title}</h1>
        <div style={{ marginTop: 10 }}>
          <MaintenancePills request={request} />
        </div>
      </div>

      {request.estimate_request_id ? (
        <div className="okbox" role="note">
          Work order from an approved estimate.{" "}
          <Link href={`/admin/maintenance/${request.estimate_request_id}`}>Open the estimate request</Link>
        </div>
      ) : null}
      <EstimateBox request={request} />

      {request.tenant_confirmed ? (
        <div className={request.tenant_confirmed === "fixed" ? "okbox" : "warnbox"} role="note">
          <b>{request.tenant_confirmed === "fixed" ? "Tenant confirmed it's fixed" : "Tenant says it's still a problem"}</b>
          {request.tenant_confirmed_at ? ` (${prettyDateTime(request.tenant_confirmed_at)})` : ""}
          {request.tenant_confirm_note ? `: “${request.tenant_confirm_note}”` : "."}
        </div>
      ) : null}

      {needsEntryNotice(request) ? (
        <div className="warnbox entry-notice" role="note">
          <p>
            <b>Entry notice needed.</b> Give the tenant written notice at least 24 hours before entry, for a time between
            8 a.m. and 8 p.m. (RTA s. 27).
          </p>
          {request.entry_notice_served_at ? (
            <p className="small">
              Notice served {prettyDateTime(request.entry_notice_served_at)}
              {request.entry_notice_method === "email"
                ? ` by email${request.entry_notice_to?.length ? ` to ${request.entry_notice_to.join(", ")}` : ""}`
                : request.entry_notice_method === "posted"
                  ? " (printed notice posted at the unit)"
                  : request.entry_notice_method === "email_and_posted"
                    ? ` by email${request.entry_notice_to?.length ? ` to ${request.entry_notice_to.join(", ")}` : ""} and a printed notice posted`
                    : ""}
              {request.entry_window_end ? `, for ${prettyDateTime(request.scheduled_for)} to ${new Date(request.entry_window_end).toLocaleTimeString("en-CA", { timeZone: "America/Toronto", hour: "numeric", minute: "2-digit" })}` : ""}.
            </p>
          ) : request.entry_notice_to?.length ? (
            <p className="small">
              Emailed to {request.entry_notice_to.join(", ")}. Waiting for Chuck to post a printed notice for the tenant(s) with no email.
            </p>
          ) : (
            <button type="button" className="btn ghost sm" onClick={markNoticeServed} disabled={saving}>
              Mark Notice Served
            </button>
          )}
        </div>
      ) : null}

      <div className="maint-grid">
        <section className="boxed stack" aria-labelledby="sec-m-report">
          <div className="admin-head">
            <h2 id="sec-m-report" className="sec-title">
              What Was Reported
            </h2>
            {!editingReport ? (
              <button type="button" className="btn ghost sm" onClick={startEditReport}>
                Edit details
              </button>
            ) : null}
          </div>
          {editingReport ? (
            <div className="stack confirm-box" style={{ gap: 12 }}>
              <div className="field">
                <label htmlFor="mr-title">Short title</label>
                <input id="mr-title" value={report.title} maxLength={120} onChange={(e) => setReport((r) => ({ ...r, title: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="mr-desc">Description</label>
                <textarea id="mr-desc" value={report.description} onChange={(e) => setReport((r) => ({ ...r, description: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="mr-source">How it came in</label>
                <select id="mr-source" value={report.source} onChange={(e) => setReport((r) => ({ ...r, source: e.target.value }))}>
                  {Object.entries(SOURCES).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              {entryNotRequired(request) ? (
                <p className="small">Whole-property work: no entry into a unit, so no entry notice is needed.</p>
              ) : (
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={report.permission_to_enter}
                    onChange={(e) => setReport((r) => ({ ...r, permission_to_enter: e.target.checked }))}
                  />
                  The tenant says we may enter if they&apos;re not home
                </label>
              )}
              <div className="field">
                <label htmlFor="mr-access">Access notes</label>
                <textarea id="mr-access" rows={2} value={report.access_notes} onChange={(e) => setReport((r) => ({ ...r, access_notes: e.target.value }))} />
              </div>
              <span className="small">Category and urgency are under Staff Handling below.</span>
              <div className="req-actions">
                <button type="button" className="btn primary sm" onClick={saveReport} disabled={saving}>
                  {saving ? "Saving…" : "Save details"}
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setEditingReport(false)} disabled={saving}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <dl className="maint-facts">
                <div>
                  <dt>Reported</dt>
                  <dd>
                    {prettyDateTime(request.created_at)} · {SOURCES[request.source] || request.source}
                  </dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{CATEGORIES[request.category] || request.category}</dd>
                </div>
                <div>
                  <dt>Permission to enter</dt>
                  <dd>
                    {entryNotRequired(request)
                      ? "Not needed: outside or shared areas"
                      : request.permission_to_enter
                        ? "Yes, may enter if not home"
                        : "No, arrange a time first"}
                  </dd>
                </div>
                {request.access_notes ? (
                  <div>
                    <dt>Access notes</dt>
                    <dd className="pre">{request.access_notes}</dd>
                  </div>
                ) : null}
              </dl>
              {request.description ? <p className="pre">{request.description}</p> : <p className="small">No description.</p>}
            </>
          )}
          <h3 className="sub-title">Photos and Videos</h3>
          <Photos photos={request.photos} />
          <PhotoPicker files={newFiles} setFiles={setNewFiles} onError={setPhotoMsg} id="m-new-files" label="Add more photos or videos" />
          {newFiles.length || photoMsg ? (
            <div className="req-actions">
              {newFiles.length ? (
                <button type="button" className="btn primary sm" onClick={addPhotos} disabled={uploading}>
                  {uploading ? "Uploading…" : `Attach ${newFiles.length} ${newFiles.length === 1 ? "file" : "files"}`}
                </button>
              ) : null}
              {photoMsg ? (
                <span className="small" role="status">
                  {photoMsg}
                </span>
              ) : null}
            </div>
          ) : null}
        </section>

        <section className="boxed stack" aria-labelledby="sec-m-people">
          <h2 id="sec-m-people" className="sec-title">
            Contacts
          </h2>
          <div className="stack">
            <h3 className="sub-title">Tenants</h3>
            {tenants.length ? (
              tenants.map((t, i) => <Contact key={`${t.full_name}-${i}`} person={t} />)
            ) : (
              <p className="small">
                {unitKind === "whole"
                  ? "Whole-property work, not linked to one tenancy."
                  : unitKind === "other"
                    ? "Reported by someone not on an IRep lease."
                    : "No tenancy is linked to this request."}
              </p>
            )}
          </div>
          <div className="stack">
            <h3 className="sub-title">Reported By</h3>
            {editingReporter ? (
              <ReporterEditor
                request={request}
                onCancel={() => setEditingReporter(false)}
                onSaved={async () => {
                  setEditingReporter(false);
                  await reload();
                  setMsg({ kind: "ok", text: "Reporter updated." });
                }}
              />
            ) : (
              <>
                {reporter ? <Contact person={reporter} /> : <p className="small">No reporter recorded.</p>}
                <div>
                  <button type="button" className="btn ghost sm" onClick={() => setEditingReporter(true)}>
                    Change reporter or unit
                  </button>
                </div>
              </>
            )}
          </div>
          <div className="stack">
            <h3 className="sub-title">Owner</h3>
            {owner ? <Contact person={owner} /> : <p className="small">No owner set on this property.</p>}
          </div>
          {property ? (
            <Link className="small" href={`/admin/properties/${property.id}`}>
              View property
            </Link>
          ) : null}
        </section>
      </div>

      <form className="admin-form" onSubmit={save} noValidate>
        <section className="boxed stack" aria-labelledby="sec-m-staff">
          <h2 id="sec-m-staff" className="sec-title">
            Staff Handling
          </h2>
          <div className="row3">
            <div className="field">
              <label htmlFor="m-status">Status</label>
              <select id="m-status" value={form.status} onChange={update("status")}>
                {Object.entries(STATUS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-category">Category</label>
              <select id="m-category" value={form.category} onChange={update("category")}>
                {Object.entries(CATEGORIES).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-urgency">Urgency</label>
              <select id="m-urgency" value={form.urgency} onChange={update("urgency")}>
                {Object.entries(URGENCY).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="row2">
            <div className="field">
              <label htmlFor="m-partner">Partner</label>
              <select id="m-partner" value={form.partner_id} onChange={update("partner_id")}>
                <option value="">Not assigned</option>
                {matching.length ? (
                  <optgroup label={`Does ${CATEGORIES[form.category] || "this work"}`}>
                    {matching.map((p) => (
                      <option key={p.id} value={p.id}>
                        {partnerName(p)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {others.length ? (
                  <optgroup label="Other partners">
                    {others.map((p) => (
                      <option key={p.id} value={p.id}>
                        {partnerName(p)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
              {partners.length === 0 ? (
                <span className="small">
                  No partners yet. <Link href="/admin/partners/new">Add one</Link>.
                </span>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="m-when">Scheduled for</label>
              <input id="m-when" type="datetime-local" value={form.scheduled_for} onChange={update("scheduled_for")} />
            </div>
          </div>

          <div className="cost-row">
            <div className="field">
              <label htmlFor="m-est">Estimated cost (CAD)</label>
              <input id="m-est" inputMode="decimal" value={form.estimated_cost} onChange={update("estimated_cost")} />
              {form.estimate_plus_hst && Number(form.estimated_cost) > 0 ? (
                <span className="small">
                  {money(Math.round(Number(form.estimated_cost) * (1 + DEFAULT_HST_PERCENT / 100) * 100) / 100)} with HST
                </span>
              ) : null}
            </div>
            <label className="check-line cost-hst">
              <input
                type="checkbox"
                checked={form.estimate_plus_hst}
                onChange={(e) => {
                  setForm((f) => ({ ...f, estimate_plus_hst: e.target.checked }));
                  setMsg({ kind: "", text: "" });
                }}
              />
              + HST
            </label>
            {form.partner_id ? (
              <div className="field">
                <label htmlFor="m-ppay">Partner&apos;s price, before HST (CAD)</label>
                <input
                  id="m-ppay"
                  inputMode="decimal"
                  value={form.partner_pay}
                  aria-describedby="m-ppay-hint"
                  onChange={(e) => {
                    const v = e.target.value;
                    setForm((f) => {
                      const billed = (p) =>
                        Number(p) > 0
                          ? (f.charge_to === "irep" ? Number(p) : Math.round(Number(p) * (100 + DEFAULT_HST_PERCENT)) / 100).toFixed(2)
                          : "";
                      const auto = !f.actual_cost || f.actual_cost === billed(f.partner_pay);
                      return { ...f, partner_pay: v, actual_cost: auto ? billed(v) : f.actual_cost };
                    });
                    setMsg({ kind: "", text: "" });
                  }}
                />
                <span className="small" id="m-ppay-hint">
                  Their price before HST. Fills in the actual cost with HST added.
                </span>
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={form.partner_hst}
                    onChange={(e) => setForm((f) => ({ ...f, partner_hst: e.target.checked }))}
                  />
                  Pay them HST on top (untick if they agreed the price directly with the landlord)
                </label>
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="m-act">Actual cost (CAD)</label>
              <input id="m-act" inputMode="decimal" value={form.actual_cost} onChange={update("actual_cost")} />
            </div>
            <div className="field">
              <label htmlFor="m-charge">Charge to</label>
              <select
                id="m-charge"
                value={form.charge_to}
                onChange={update("charge_to")}
                aria-describedby="m-charge-hint"
              >
                {Object.entries(CHARGE_TO).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              <span className="small" id="m-charge-hint">
                Owner: deducted from the landlord&apos;s statement for the month it&apos;s completed. Tenant: added to
                the tenant&apos;s rent ledger.
              </span>
            </div>
          </div>

          <div className="row2">
            <div className="field">
              <label htmlFor="m-approval">Owner approval</label>
              <select id="m-approval" value={form.owner_approval} onChange={update("owner_approval")}>
                {Object.entries(OWNER_APPROVAL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              {request.owner_decision_at ? (
                <span className="small">Decision recorded {prettyDateTime(request.owner_decision_at)}</span>
              ) : null}
            </div>
            <div className="owner-aside">
              {owner ? (
                <>
                  <span className="small">Owner</span>
                  <Contact person={owner} />
                </>
              ) : (
                <span className="small">No owner set on this property.</span>
              )}
            </div>
          </div>

          <div className="field">
            <label htmlFor="m-notice">Entry notice served at</label>
            <input
              id="m-notice"
              type="datetime-local"
              value={form.entry_notice_served_at}
              onChange={update("entry_notice_served_at")}
            />
          </div>

          <div className="field">
            <label htmlFor="m-tenant-update">Message to tenant</label>
            <textarea id="m-tenant-update" value={form.tenant_update} onChange={update("tenant_update")} />
            <span className="small">The tenant sees this on their account page.</span>
          </div>
          <div className="field">
            <label htmlFor="m-notes">Staff notes</label>
            <textarea id="m-notes" value={form.staff_notes} onChange={update("staff_notes")} />
            <span className="small">Only staff can see these.</span>
          </div>
        </section>

        <div className="req-actions">
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "Saving…" : "Save request"}
          </button>
          {msg.text ? (
            <span className={`small ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"}>
              {msg.text}
            </span>
          ) : null}
        </div>
      </form>

      <section className="boxed stack" aria-labelledby="sec-m-invoice">
        <h2 id="sec-m-invoice" className="sec-title">
          Invoice
        </h2>
        <WorkOrderInvoiceEditor key={request.id} request={request} onSaved={applySaved} />
      </section>

      <section className="boxed stack" aria-labelledby="sec-m-remove">
        <h2 id="sec-m-remove" className="sec-title">
          Withdraw or Delete
        </h2>
        <p className="small">
          Withdraw keeps the request as Cancelled with a note (use it when the tenant or landlord calls it off). Delete
          removes it and its photos for good (use it for duplicates or mistakes).
        </p>
        {confirming === "withdraw" ? (
          <div className="stack confirm-box" style={{ gap: 8 }}>
            <div className="field">
              <label htmlFor="m-withdraw-reason">Reason (optional, saved to staff notes)</label>
              <input id="m-withdraw-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Tenant fixed it themselves" />
            </div>
            <div className="req-actions">
              <button type="button" className="btn primary sm" onClick={withdraw} disabled={saving}>
                Withdraw request
              </button>
              <button type="button" className="btn ghost sm" onClick={() => setConfirming("")} disabled={saving}>
                Keep it
              </button>
            </div>
          </div>
        ) : confirming === "delete" ? (
          <div className="warnbox stack" style={{ gap: 8 }} role="alert">
            <p>
              <b>Delete “{request.title}” for good?</b> This can&apos;t be undone.
            </p>
            <div className="req-actions">
              <button type="button" className="btn primary sm" onClick={remove} disabled={saving}>
                {saving ? "Deleting…" : "Yes, delete it"}
              </button>
              <button type="button" className="btn ghost sm" onClick={() => setConfirming("")} disabled={saving}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="req-actions">
            {request.status !== "cancelled" ? (
              <button type="button" className="btn ghost sm" onClick={() => setConfirming("withdraw")}>
                Withdraw request
              </button>
            ) : null}
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => setConfirming("delete")}
              disabled={charged}
              aria-describedby={charged ? "m-del-hint" : undefined}
            >
              Delete request
            </button>
            {charged ? (
              <span className="small" id="m-del-hint">
                Completed with a cost, so it may be on a statement. Withdraw it instead, or clear the actual cost first.
              </span>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
