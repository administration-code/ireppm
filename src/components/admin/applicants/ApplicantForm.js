"use client";

import { useId, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { APPLICANT_SOURCE, APPLICANT_STATUS, MANUAL_STATUSES, looksLikeIdNumber } from "@/lib/applicants";

const blankPerson = () => ({ full_name: "", email: "", phone: "" });
const num = (v) => (v === "" || v === null || v === undefined ? null : Number(v));

// Add or edit an applicant added by staff. `units` = [{ id, label }] (label includes the address).
export default function ApplicantForm({ applicant, units, unitId, onCancel, onSaved }) {
  const id = useId();
  const a = applicant || {};
  const [f, setF] = useState(() => ({
    unit_id: a.unit_id || unitId || "",
    people: a.people?.length ? a.people.map((p) => ({ ...blankPerson(), ...p })) : [blankPerson()],
    rent: a.rent ?? "",
    last_month_deposit: a.last_month_deposit ?? "",
    key_deposit: a.key_deposit ?? "",
    move_in_date: a.move_in_date || "",
    status: a.status && MANUAL_STATUSES.includes(a.status) ? a.status : "approved",
    guarantor_name: a.guarantor_name || "",
    guarantor_email: a.guarantor_email || "",
    notes: a.notes || "",
    source: a.source || "landlord",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const setPerson = (i, k) => (e) => setF((s) => ({ ...s, people: s.people.map((p, j) => (j === i ? { ...p, [k]: e.target.value } : p)) }));
  // When the rent is typed first, last month's rent follows it until it's changed by hand.
  const setRent = (e) => {
    const v = e.target.value;
    setF((s) => ({ ...s, rent: v, last_month_deposit: s.last_month_deposit === "" || s.last_month_deposit === s.rent ? v : s.last_month_deposit }));
  };

  async function submit(e) {
    e.preventDefault();
    setError("");
    const people = f.people
      .map((p) => ({ full_name: p.full_name.trim(), email: p.email.trim().toLowerCase(), phone: p.phone.trim() }))
      .filter((p) => p.full_name || p.email);
    if (!f.unit_id) return setError("Choose the unit.");
    if (!people.length || people.some((p) => !p.full_name)) return setError("Add each applicant's full name.");
    if ([...people.map((p) => p.email), f.guarantor_email.trim()].some((x) => x && !/^\S+@\S+\.\S+$/.test(x))) return setError("Check the email addresses.");
    if (looksLikeIdNumber(f.notes)) return setError("The notes look like they include an ID, licence, SIN or account number. Take it out: we don't keep those.");
    const row = {
      unit_id: f.unit_id,
      people,
      rent: num(f.rent),
      last_month_deposit: num(f.last_month_deposit),
      key_deposit: num(f.key_deposit),
      move_in_date: f.move_in_date || null,
      status: f.status,
      guarantor_name: f.guarantor_name.trim() || null,
      guarantor_email: f.guarantor_email.trim().toLowerCase() || null,
      notes: f.notes.trim() || null,
      source: f.source,
      ...(f.status === "withdrawn" && a.status !== "withdrawn" ? { withdrawn_at: new Date().toISOString() } : {}),
      ...(f.status !== "withdrawn" && a.status === "withdrawn" ? { withdrawn_at: null } : {}),
    };
    setBusy(true);
    const sb = getBrowserClient();
    let saved;
    if (a.id) {
      const { data, error: err } = await sb.from("applicants").update(row).eq("id", a.id).select("*").single();
      if (err) {
        setBusy(false);
        return setError("That didn't save. Try again.");
      }
      saved = data;
    } else {
      const { data: auth } = await sb.auth.getUser();
      const { data, error: err } = await sb.from("applicants").insert({ ...row, created_by: auth?.user?.id || null }).select("*").single();
      if (err) {
        setBusy(false);
        return setError(/applicants/.test(err.message || "") && /exist|relation|schema/.test(err.message || "") ? "Run migration 0128 first." : "That didn't save. Try again.");
      }
      saved = data;
      // A lease already out for this unit (sent before the applicant was added): link it.
      const { data: open } = await sb
        .from("signature_requests")
        .select("id, status")
        .eq("kind", "lease")
        .eq("unit_id", saved.unit_id)
        .is("applicant_id", null)
        .is("tenancy_id", null)
        .in("status", ["draft", "sent", "delivered", "completed"])
        .order("created_at", { ascending: false })
        .limit(1);
      if (open?.[0]) {
        await sb.from("signature_requests").update({ applicant_id: saved.id }).eq("id", open[0].id);
        const next = open[0].status === "completed" ? "lease_signed" : ["sent", "delivered"].includes(open[0].status) ? "lease_out" : null;
        if (next && saved.status === "approved") {
          const { data: up } = await sb.from("applicants").update({ status: next }).eq("id", saved.id).select("*").single();
          if (up) saved = up;
        }
      }
    }
    setBusy(false);
    onSaved(saved);
  }

  return (
    <form className="boxed stack" onSubmit={submit} aria-label={a.id ? "Edit applicant" : "Add applicant"}>
      <h3 className="sub-title" style={{ margin: 0 }}>
        {a.id ? "Edit Applicant" : "Add Applicant"}
      </h3>
      <p className="small" style={{ margin: 0 }}>
        For applicants approved off the website (e.g. sourced by the landlord). Don&apos;t enter ID, licence or SIN numbers, and don&apos;t upload payslips.
      </p>
      {unitId && !a.id ? null : (
        <div className="field">
          <label htmlFor={`${id}-unit`}>Unit</label>
          <select id={`${id}-unit`} value={f.unit_id} onChange={set("unit_id")} required>
            <option value="">Choose…</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 8 }}>
        <legend className="small">Applicants, in the order they go on the lease</legend>
        {f.people.map((p, i) => (
          <div className="row3" key={i}>
            <div className="field">
              <label htmlFor={`${id}-n${i}`}>Applicant {i + 1} full legal name</label>
              <input id={`${id}-n${i}`} value={p.full_name} onChange={setPerson(i, "full_name")} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-e${i}`}>Email</label>
              <input id={`${id}-e${i}`} type="email" value={p.email} onChange={setPerson(i, "email")} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-p${i}`}>Phone (optional)</label>
              <input id={`${id}-p${i}`} value={p.phone} onChange={setPerson(i, "phone")} />
            </div>
          </div>
        ))}
        <div className="req-actions">
          <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, people: [...s.people, blankPerson()] }))}>
            Add Another Person
          </button>
          {f.people.length > 1 ? (
            <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, people: s.people.slice(0, -1) }))}>
              Remove Last
            </button>
          ) : null}
        </div>
      </fieldset>
      <div className="row3">
        <div className="field">
          <label htmlFor={`${id}-rent`}>Rent ($/month)</label>
          <input id={`${id}-rent`} type="number" min="0" step="0.01" inputMode="decimal" value={f.rent} onChange={setRent} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-lmr`}>Last month&apos;s rent</label>
          <input id={`${id}-lmr`} type="number" min="0" step="0.01" inputMode="decimal" value={f.last_month_deposit} onChange={set("last_month_deposit")} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-key`}>Key deposit</label>
          <input id={`${id}-key`} type="number" min="0" step="0.01" inputMode="decimal" value={f.key_deposit} onChange={set("key_deposit")} placeholder="None" />
        </div>
      </div>
      <div className="row3">
        <div className="field">
          <label htmlFor={`${id}-move`}>Target move-in date</label>
          <input id={`${id}-move`} type="date" value={f.move_in_date} onChange={set("move_in_date")} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-status`}>Status</label>
          <select id={`${id}-status`} value={f.status} onChange={set("status")}>
            {MANUAL_STATUSES.map((k) => (
              <option key={k} value={k}>
                {APPLICANT_STATUS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-src`}>Source</label>
          <select id={`${id}-src`} value={f.source} onChange={set("source")}>
            {Object.entries(APPLICANT_SOURCE).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row2">
        <div className="field">
          <label htmlFor={`${id}-gn`}>Guarantor name (optional)</label>
          <input id={`${id}-gn`} value={f.guarantor_name} onChange={set("guarantor_name")} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-ge`}>Guarantor email</label>
          <input id={`${id}-ge`} type="email" value={f.guarantor_email} onChange={set("guarantor_email")} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-notes`}>Notes</label>
        <textarea id={`${id}-notes`} value={f.notes} onChange={set("notes")} placeholder="e.g. Move-in depends on ODSP housing approval." />
      </div>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? "Saving…" : a.id ? "Save" : "Add Applicant"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
