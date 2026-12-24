"use client";

import { useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { AGREEMENT_OPTION, addonsText, day, termInForce, termLabel, termStatus } from "@/lib/agreements";

const COLS =
  "id, term_no, term_start, term_end, option, monthly_fee, addons, discount, signed_on, signature_request_id, contract_path, contract_name, notes, fee_change_id, source, checked_at, sig:signature_requests(id, envelope_id, status, completed_at, signed_file_path)";
const STATUS = { in_force: ["In force", "ts-active"], upcoming: ["Upcoming", "us-applicant"], ended: ["Ended", "us-offline"] };

async function token() {
  const { data } = await getBrowserClient().auth.getSession();
  return data?.session?.access_token || "";
}
const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};
const yearEnd = (iso) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setFullYear(d.getFullYear() + 1);
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
};
const num = (v) => (v === "" || v == null ? null : Number(v));

async function readSchedule(requestId) {
  const res = await fetch("/api/admin/agreements/schedule-a", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ request_id: requestId }),
  });
  const out = await res.json().catch(() => ({}));
  return out.schedule_a || null;
}

export async function openAgreementContract(id) {
  const res = await fetch(`/api/agreements/file?id=${id}`, { headers: { Authorization: `Bearer ${await token()}` } });
  const out = await res.json().catch(() => ({}));
  if (out.url) window.open(out.url, "_blank", "noopener");
  return out.error || null;
}

// Staff: the property's management-agreement terms, with Record Renewal.
export default function AgreementHistory({ property, onRecorded }) {
  const [state, setState] = useState(null);
  const [mode, setMode] = useState(null); // "renew" | { edit: row }
  const [msg, setMsg] = useState({ kind: "", text: "" });

  const load = useCallback(async () => {
    const sb = getBrowserClient();
    const [rows, contracts, rates, current] = await Promise.all([
      sb.from("property_agreements").select(COLS).eq("property_id", property.id).order("term_no"),
      sb.from("signature_requests").select("id, envelope_id, title, completed_at, terms").eq("property_id", property.id).eq("kind", "pm_contract").eq("status", "completed").order("completed_at", { ascending: false }),
      sb.from("service_rates").select("key, name, amount").eq("category", "addon").eq("unit", "per_month").order("sort_order"),
      sb.from("property_addons").select("addon_key, monthly_price").eq("property_id", property.id),
    ]);
    if (rows.error) return setState({ missing: true });
    setState({ rows: rows.data || [], contracts: contracts.data || [], rates: rates.data || [], current: current.data || [] });
  }, [property.id]);
  useEffect(() => {
    load();
  }, [load]);

  if (!state) return null;
  if (state.missing)
    return (
      <section className="boxed stack">
        <h2 className="sec-title">Agreement History</h2>
        <div className="warnbox">Run migration 0129 to turn on Agreement History.</div>
      </section>
    );
  const { rows } = state;
  const inForce = termInForce(rows);

  async function view(r) {
    const err = await openAgreementContract(r.id);
    if (err) setMsg({ kind: "err", text: err });
  }
  async function check(r) {
    const { data } = await getBrowserClient().auth.getUser();
    const { error } = await getBrowserClient().from("property_agreements").update({ checked_at: new Date().toISOString(), checked_by: data?.user?.id || null }).eq("id", r.id);
    if (error) return setMsg({ kind: "err", text: "That didn't save. Try again." });
    setMsg({ kind: "ok", text: `${termLabel(r.term_no)} checked. The landlord can now see it.` });
    load();
  }

  const unchecked = rows.filter((r) => !r.checked_at).length;
  return (
    <section className="boxed stack" aria-labelledby="sec-agree" id="agreement-history">
      <div className="req-top" style={{ alignItems: "center" }}>
        <h2 id="sec-agree" className="sec-title" style={{ margin: 0 }}>
          Agreement History
        </h2>
        {mode !== "renew" ? (
          <button type="button" className="btn sm" onClick={() => (setMode("renew"), setMsg({ kind: "", text: "" }))}>
            Record Renewal
          </button>
        ) : null}
      </div>
      <p className="small" style={{ margin: 0 }}>
        One row per management-agreement term. Fees are monthly, before HST. Recording a renewal closes the term in force, schedules the matching
        Management Fee Change and updates the Agreement start and First year end. Landlords see each term (without notes) once it&apos;s checked.
      </p>
      {unchecked ? (
        <div className="warnbox small">
          {unchecked} {unchecked === 1 ? "term was" : "terms were"} filled in from the property&apos;s existing details. Check each one, attach the signed contract, then click
          Mark Checked so the landlord can see it.
        </div>
      ) : null}

      {mode === "renew" ? (
        <RenewalForm
          property={property}
          current={inForce && rows.length ? rows[rows.length - 1] : null}
          contracts={state.contracts.filter((c) => !rows.some((r) => r.signature_request_id === c.id))}
          rates={state.rates}
          currentAddons={state.current}
          onCancel={() => setMode(null)}
          onDone={(text) => {
            setMode(null);
            setMsg({ kind: "ok", text });
            load();
            onRecorded?.();
          }}
        />
      ) : null}

      {rows.length ? (
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Term</th>
                <th scope="col">Start – End</th>
                <th scope="col">Option</th>
                <th scope="col" className="r">
                  Monthly fee
                </th>
                <th scope="col">Add-ons</th>
                <th scope="col" className="r">
                  Discount
                </th>
                <th scope="col">Signed</th>
                <th scope="col">Contract</th>
                <th scope="col">Notes</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = termStatus(r, rows);
                const hasFile = Boolean(r.contract_path || (r.sig?.status === "completed" && r.sig?.signed_file_path));
                return mode?.edit?.id === r.id ? (
                  <tr key={r.id}>
                    <td colSpan={10}>
                      <EditTerm
                        row={r}
                        locked={st === "ended"}
                        property={property}
                        contracts={state.contracts}
                        rates={state.rates}
                        onCancel={() => setMode(null)}
                        onDone={() => {
                          setMode(null);
                          load();
                          onRecorded?.();
                        }}
                      />
                    </td>
                  </tr>
                ) : (
                  <tr key={r.id}>
                    <td>
                      <b>{termLabel(r.term_no)}</b>
                      <span className="sub-line">
                        <span className={`pill ${STATUS[st][1]}`}>{STATUS[st][0]}</span>
                      </span>
                    </td>
                    <td className="nowrap">
                      {r.term_start ? day(r.term_start) : "Not recorded"} – {r.term_end ? day(r.term_end) : "Open"}
                    </td>
                    <td>{AGREEMENT_OPTION[r.option] || r.option}</td>
                    <td className="r num">{r.monthly_fee != null ? money(r.monthly_fee) : "—"}</td>
                    <td className="small">{addonsText(r.addons) || "None"}</td>
                    <td className="r num">{Number(r.discount) > 0 ? money(r.discount) : "—"}</td>
                    <td className="nowrap">{r.signed_on ? day(r.signed_on) : "—"}</td>
                    <td>
                      {hasFile ? (
                        <button type="button" className="link-btn small" onClick={() => view(r)}>
                          {r.contract_path ? "PDF" : "DocuSign"}
                        </button>
                      ) : r.signature_request_id ? (
                        <Link className="small" href={`/admin/signatures/${r.signature_request_id}`}>
                          Envelope
                        </Link>
                      ) : (
                        <span className="small">None yet</span>
                      )}
                    </td>
                    <td className="small" style={{ maxWidth: 260 }}>
                      {r.notes || ""}
                    </td>
                    <td className="r">
                      <span className="req-actions" style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
                        <button type="button" className="link-btn small" onClick={() => setMode({ edit: r })}>
                          {st === "ended" ? "Contract & Notes" : "Edit"}
                        </button>
                        {!r.checked_at ? (
                          <button type="button" className="link-btn small" onClick={() => check(r)}>
                            Mark Checked
                          </button>
                        ) : null}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small">No terms on record. Record Renewal adds the first one.</p>
      )}
      {msg.text ? (
        <p className={`small ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} style={{ margin: 0 }}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}

// Add-ons: each per-month service with a tick box and its price.
function AddonsPicker({ rates, value, onChange }) {
  const id = useId();
  const byKey = new Map((value || []).map((a) => [a.key, a]));
  const extra = (value || []).filter((a) => !rates.some((r) => r.key === a.key));
  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 6 }}>
      <legend className="small">Add-ons included</legend>
      <div className="req-actions" style={{ flexWrap: "wrap", gap: 14 }}>
        {[...rates.map((r) => ({ key: r.key, name: r.name, price: Number(r.amount) })), ...extra].map((r) => {
          const on = byKey.get(r.key);
          return (
            <span key={r.key} className="req-actions" style={{ gap: 6 }}>
              <label className="check-line" htmlFor={`${id}-${r.key}`}>
                <input
                  id={`${id}-${r.key}`}
                  type="checkbox"
                  checked={Boolean(on)}
                  onChange={(e) =>
                    onChange(e.target.checked ? [...(value || []), { key: r.key, name: r.name, price: r.price }] : (value || []).filter((a) => a.key !== r.key))
                  }
                />
                {r.name}
              </label>
              {on ? (
                <input
                  aria-label={`${r.name} price per month`}
                  type="number"
                  min="0"
                  step="0.01"
                  value={on.price ?? ""}
                  style={{ width: 90 }}
                  onChange={(e) => onChange((value || []).map((a) => (a.key === r.key ? { ...a, price: num(e.target.value) } : a)))}
                />
              ) : null}
            </span>
          );
        })}
      </div>
    </fieldset>
  );
}

// Signed contract: a completed DocuSign PM contract from the portal (or its envelope ID), or an uploaded PDF.
function ContractPicker({ propertyId, contracts, value, onChange }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function upload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setErr("");
    const fd = new FormData();
    fd.append("file", file);
    fd.append("property_id", propertyId);
    const res = await fetch("/api/admin/agreements/upload", { method: "POST", headers: { Authorization: `Bearer ${await token()}` }, body: fd });
    const out = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setErr(out.error || "Upload failed.");
    onChange({ ...value, contract_path: out.path, contract_name: out.name });
  }
  function byEnvelope(text) {
    const t = text.trim().toLowerCase();
    const hit = contracts.find((c) => String(c.envelope_id || "").toLowerCase() === t);
    if (t && !hit) setErr("That envelope isn't a completed PM contract in the portal. Upload the signed PDF instead.");
    else setErr("");
    if (hit) onChange({ ...value, signature_request_id: hit.id, signed_on: value.signed_on || String(hit.completed_at || "").slice(0, 10) }, hit);
  }
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row3">
        <div className="field">
          <label htmlFor={`${id}-env`}>Signed DocuSign contract</label>
          <select
            id={`${id}-env`}
            value={value.signature_request_id || ""}
            onChange={(e) => {
              const hit = contracts.find((c) => c.id === e.target.value);
              onChange({ ...value, signature_request_id: e.target.value || null, signed_on: hit ? String(hit.completed_at || "").slice(0, 10) : value.signed_on }, hit);
            }}
          >
            <option value="">None</option>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {`Signed ${String(c.completed_at || "").slice(0, 10)} · ${c.envelope_id || "envelope"}`}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-eid`}>Or envelope ID</label>
          <input id={`${id}-eid`} placeholder="Paste the envelope ID" onBlur={(e) => byEnvelope(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-pdf`}>Or upload the signed PDF</label>
          <input id={`${id}-pdf`} type="file" accept="application/pdf,.pdf" onChange={upload} disabled={busy} />
          {value.contract_name ? <span className="small">Attached: {value.contract_name}</span> : null}
        </div>
      </div>
      {err ? (
        <p className="err small" role="alert" style={{ margin: 0 }}>
          {err}
        </p>
      ) : null}
    </div>
  );
}

function RenewalForm({ property, current, contracts, rates, currentAddons, onCancel, onDone }) {
  const id = useId();
  const start0 = current?.term_end ? addDays(current.term_end, 1) : property.agreement_renewal ? addDays(property.agreement_renewal, 1) : "";
  const [f, setF] = useState(() => ({
    term_start: start0,
    term_end: start0 ? yearEnd(start0) : "",
    option: "standard",
    monthly_fee: current?.monthly_fee ?? property.monthly_fee ?? "",
    discount: "",
    addons: currentAddons.map((a) => {
      const r = rates.find((x) => x.key === a.addon_key);
      return { key: a.addon_key, name: r?.name || a.addon_key, price: a.monthly_price != null ? Number(a.monthly_price) : r ? Number(r.amount) : null };
    }),
    signed_on: "",
    signature_request_id: null,
    contract_path: null,
    contract_name: null,
    notes: "",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!f.term_start) return setError("Add the start date.");
    if (f.monthly_fee === "" || Number(f.monthly_fee) < 0) return setError("Add the monthly fee before HST.");
    setBusy(true);
    const { error: err } = await getBrowserClient().rpc("record_property_renewal", {
      p_property_id: property.id,
      p_start: f.term_start,
      p_end: f.term_end || null,
      p_option: f.option,
      p_fee: Number(f.monthly_fee),
      p_addons: f.addons,
      p_discount: Number(f.discount || 0),
      p_signed_on: f.signed_on || null,
      p_signature_request_id: f.signature_request_id || null,
      p_contract_path: f.contract_path || null,
      p_contract_name: f.contract_name || null,
      p_notes: f.notes.trim() || null,
    });
    setBusy(false);
    if (err) return setError(err.message?.replace(/^.*?: /, "") || "That didn't save.");
    const month = new Date(`${f.term_start}T12:00:00`).toLocaleDateString("en-CA", { month: "long", year: "numeric" });
    onDone(`Renewal recorded. From ${month} statements use ${money(Number(f.monthly_fee))} a month; the Agreement start and First year end are updated.`);
  }

  return (
    <form className="boxed stack" onSubmit={submit} aria-label="Record renewal" noValidate>
      <h3 className="sub-title" style={{ margin: 0 }}>
        Record Renewal{current ? ` (Renewal ${current.term_no + 1})` : ""}
      </h3>
      <ContractPicker
        propertyId={property.id}
        contracts={contracts}
        value={f}
        onChange={async (v, hit) => {
          setF((s) => ({ ...s, ...v }));
          if (!hit) return;
          // Fees as signed: Schedule A's subtotal already includes the add-ons and the discount.
          const sched = hit.terms?.schedule_a || (await readSchedule(hit.id));
          const t = hit.terms || {};
          const start = sched?.start || t.agreement_start || t.contract?.commencement_date || "";
          setF((s) => ({
            ...s,
            term_start: start || s.term_start,
            term_end: t.agreement_renewal && t.agreement_renewal > start ? t.agreement_renewal : start ? yearEnd(start) : s.term_end,
            ...(sched
              ? { monthly_fee: sched.subtotal ?? s.monthly_fee, discount: sched.discount ? String(sched.discount) : "", addons: sched.addons || s.addons }
              : {}),
          }));
        }}
      />
      <div className="row4">
        <div className="field">
          <label htmlFor={`${id}-s`}>Term start</label>
          <input id={`${id}-s`} type="date" value={f.term_start} onChange={(e) => setF((s) => ({ ...s, term_start: e.target.value, term_end: e.target.value ? yearEnd(e.target.value) : s.term_end }))} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-e`}>Term end</label>
          <input id={`${id}-e`} type="date" value={f.term_end} onChange={set("term_end")} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-o`}>Option</label>
          <select id={`${id}-o`} value={f.option} onChange={set("option")}>
            {Object.entries(AGREEMENT_OPTION).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-sig`}>Date signed</label>
          <input id={`${id}-sig`} type="date" value={f.signed_on} onChange={set("signed_on")} />
        </div>
      </div>
      <div className="row4">
        <div className="field">
          <label htmlFor={`${id}-fee`}>Monthly fee before HST</label>
          <input id={`${id}-fee`} type="number" min="0" step="0.01" value={f.monthly_fee} onChange={set("monthly_fee")} />
          <span className="small">Schedule A&apos;s monthly subtotal: what statements charge (add-ons included, discount taken off).</span>
        </div>
        <div className="field">
          <label htmlFor={`${id}-d`}>Monthly discount</label>
          <input id={`${id}-d`} type="number" min="0" step="0.01" value={f.discount} onChange={set("discount")} placeholder="None" />
        </div>
      </div>
      <AddonsPicker rates={rates} value={f.addons} onChange={(addons) => setF((s) => ({ ...s, addons }))} />
      <div className="field">
        <label htmlFor={`${id}-n`}>Notes (staff only)</label>
        <textarea id={`${id}-n`} value={f.notes} onChange={set("notes")} />
      </div>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? "Saving…" : "Record Renewal"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// Edit one term. Ended terms: only the contract, signed date and notes.
function EditTerm({ row, locked, property, contracts, rates, onCancel, onDone }) {
  const id = useId();
  const [f, setF] = useState(() => ({
    term_start: row.term_start || "",
    term_end: row.term_end || "",
    option: row.option,
    monthly_fee: row.monthly_fee ?? "",
    discount: Number(row.discount) > 0 ? String(row.discount) : "",
    addons: Array.isArray(row.addons) ? row.addons : [],
    signed_on: row.signed_on || "",
    signature_request_id: row.signature_request_id,
    contract_path: row.contract_path,
    contract_name: row.contract_name,
    notes: row.notes || "",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function save(e) {
    e.preventDefault();
    setError("");
    const changes = {
      signed_on: f.signed_on || null,
      signature_request_id: f.signature_request_id || null,
      contract_path: f.contract_path || null,
      contract_name: f.contract_name || null,
      notes: f.notes.trim() || null,
    };
    if (!locked) {
      if (f.term_start && f.term_end && f.term_end < f.term_start) return setError("The term ends before it starts.");
      Object.assign(changes, {
        term_start: f.term_start || null,
        term_end: f.term_end || null,
        option: f.option,
        monthly_fee: num(f.monthly_fee),
        discount: Number(f.discount || 0),
        addons: f.addons,
      });
    }
    setBusy(true);
    const sb = getBrowserClient();
    const { error: err } = await sb.from("property_agreements").update(changes).eq("id", row.id);
    // A term that's in force or upcoming keeps its scheduled fee change in step.
    if (!err && !locked && row.fee_change_id && changes.monthly_fee != null) {
      await sb.from("property_fee_changes").update({ amount: changes.monthly_fee, rate_type: changes.option }).eq("id", row.fee_change_id);
    }
    // The property's Agreement start is the first term's start; its current term end is the newest term's end.
    if (!err) {
      const { data: terms } = await sb.from("property_agreements").select("term_no, term_start, term_end").eq("property_id", property.id).order("term_no");
      const first = terms?.[0];
      const newest = terms?.[terms.length - 1];
      const patch = {};
      if (first?.term_start) patch.agreement_start = first.term_start;
      if (!locked && newest && row.term_no === newest.term_no) patch.agreement_renewal = changes.term_end ?? newest.term_end;
      if (Object.keys(patch).length) {
        await sb.from("properties").update(patch).eq("id", property.id);
        // Before 0135 the database reset the term end when the start changed: put it back.
        const keepEnd = patch.agreement_renewal ?? property.agreement_renewal;
        if (patch.agreement_start && keepEnd) await sb.from("properties").update({ agreement_renewal: keepEnd }).eq("id", property.id);
      }
    }
    setBusy(false);
    if (err) return setError("That didn't save. Try again.");
    onDone();
  }

  return (
    <form className="stack" onSubmit={save} aria-label={`Edit ${termLabel(row.term_no)}`} noValidate>
      <h3 className="sub-title" style={{ margin: 0 }}>
        {termLabel(row.term_no)}
        {locked ? " (ended: contract and notes only)" : ""}
      </h3>
      {!locked ? (
        <>
          <div className="row4">
            <div className="field">
              <label htmlFor={`${id}-s`}>Term start</label>
              <input id={`${id}-s`} type="date" value={f.term_start} onChange={set("term_start")} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-e`}>Term end</label>
              <input id={`${id}-e`} type="date" value={f.term_end} onChange={set("term_end")} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-o`}>Option</label>
              <select id={`${id}-o`} value={f.option} onChange={set("option")}>
                {Object.entries(AGREEMENT_OPTION).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${id}-fee`}>Monthly fee before HST</label>
              <input id={`${id}-fee`} type="number" min="0" step="0.01" value={f.monthly_fee} onChange={set("monthly_fee")} />
            </div>
          </div>
          <div className="row4">
            <div className="field">
              <label htmlFor={`${id}-d`}>Monthly discount</label>
              <input id={`${id}-d`} type="number" min="0" step="0.01" value={f.discount} onChange={set("discount")} placeholder="None" />
            </div>
          </div>
          <AddonsPicker rates={rates} value={f.addons} onChange={(addons) => setF((s) => ({ ...s, addons }))} />
          {row.fee_change_id ? <p className="small" style={{ margin: 0 }}>Changing the fee also changes its scheduled Management Fee Change.</p> : null}
        </>
      ) : null}
      <ContractPicker propertyId={property.id} contracts={contracts} value={f} onChange={(v) => setF((s) => ({ ...s, ...v }))} />
      <div className="row4">
        <div className="field">
          <label htmlFor={`${id}-sig`}>Date signed</label>
          <input id={`${id}-sig`} type="date" value={f.signed_on} onChange={set("signed_on")} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-n`}>Notes (staff only)</label>
        <textarea id={`${id}-n`} value={f.notes} onChange={set("notes")} />
      </div>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
