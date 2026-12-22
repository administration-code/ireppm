"use client";

import { useId, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { ACCEPT, DOC_BUCKET, MAX_FILE_MB } from "@/lib/documents";
import { PERSON_FILE, coApplicants, newPersonKey } from "@/lib/application-people";

const OPEN = ["submitted", "reviewing", "approved"];
const blankGuarantor = () => ({ name: "", email: "", phone: "", relationship: "", address: "", consent_at: null });

// Applicant portal: co-applicants (each with a credit report) and a guarantor (contact details, photo ID,
// credit report if they have one), added to an application after it's sent.
export default function ApplicationPeopleEditor({ app, userId, onReload }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [co, setCo] = useState(() => coApplicants(app).map((c) => ({ ...c })));
  const [hasG, setHasG] = useState(Boolean(app.guarantor));
  const [g, setG] = useState(() => ({ ...blankGuarantor(), ...(app.guarantor || {}) }));
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const files = Array.isArray(app.people_documents) ? app.people_documents : [];
  const editable = OPEN.includes(app.status);
  const fileOf = (person, type) => files.find((f) => f.person === person && f.type === type);
  const count = coApplicants(app).length + (app.guarantor ? 1 : 0);

  async function save(e) {
    e?.preventDefault();
    setMsg({ kind: "", text: "" });
    const cleanCo = co.map((c) => ({ key: c.key, name: c.name.trim(), email: c.email.trim().toLowerCase(), phone: c.phone.trim() })).filter((c) => c.name);
    if (cleanCo.some((c) => c.email && !/^\S+@\S+\.\S+$/.test(c.email))) return setMsg({ kind: "err", text: "Check the co-applicants' email addresses." });
    let guarantor = null;
    if (hasG) {
      if (!g.name.trim()) return setMsg({ kind: "err", text: "Add the guarantor's full name." });
      if (!g.email.trim() || !/^\S+@\S+\.\S+$/.test(g.email.trim())) return setMsg({ kind: "err", text: "Add the guarantor's email." });
      if (!g.phone.trim()) return setMsg({ kind: "err", text: "Add the guarantor's phone number." });
      if (!g.consent_at) return setMsg({ kind: "err", text: "Confirm your guarantor agrees." });
      guarantor = { name: g.name.trim(), email: g.email.trim().toLowerCase(), phone: g.phone.trim(), relationship: g.relationship.trim(), address: g.address.trim(), consent_at: g.consent_at };
    }
    setBusy("save");
    const sb = getBrowserClient();
    // Files of anyone removed are deleted first.
    const keep = new Set([...cleanCo.map((c) => `co:${c.key}`), ...(guarantor ? ["guarantor"] : [])]);
    for (const f of files.filter((f) => !keep.has(f.person))) {
      const { data: path } = await sb.rpc("remove_application_person_file", { p_application_id: app.id, p_doc_id: f.id });
      if (path) await sb.storage.from(DOC_BUCKET).remove([path]);
    }
    const { error } = await sb.rpc("save_application_people", { p_application_id: app.id, p_co_applicants: cleanCo, p_guarantor: guarantor });
    setBusy("");
    if (error) return setMsg({ kind: "err", text: /save_application_people/.test(error.message || "") ? "This isn't available yet. Try again later." : error.message.replace(/^.*?: /, "") });
    setMsg({ kind: "ok", text: "Saved. Now add their files below." });
    onReload();
  }

  async function upload(person, personName, type, e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_FILE_MB * 1024 * 1024) return setMsg({ kind: "err", text: `That file is over ${MAX_FILE_MB} MB.` });
    setBusy(`${person}-${type}`);
    setMsg({ kind: "", text: "" });
    const sb = getBrowserClient();
    const ext = (file.name.split(".").pop() || "pdf").toLowerCase().replace(/[^a-z0-9]/g, "");
    const path = `${userId}/people/${app.id}/${person.replace(":", "-")}-${type}-${Date.now()}.${ext}`;
    const up = await sb.storage.from(DOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || undefined });
    if (up.error) {
      setBusy("");
      return setMsg({ kind: "err", text: "The upload didn't work. Try again." });
    }
    const { data, error } = await sb.rpc("add_application_person_file", {
      p_application_id: app.id,
      p_person: person,
      p_type: type,
      p_path: path,
      p_name: file.name,
      p_person_name: personName,
    });
    if (error) {
      await sb.storage.from(DOC_BUCKET).remove([path]);
      setBusy("");
      return setMsg({ kind: "err", text: "The file uploaded but didn't attach. Save the names first, then try again." });
    }
    if (data?.replaced) await sb.storage.from(DOC_BUCKET).remove([data.replaced]);
    setBusy("");
    setMsg({ kind: "ok", text: `${PERSON_FILE[type]} attached for ${personName}.` });
    onReload();
  }

  function fileRow(person, personName, type, required) {
    const f = fileOf(person, type);
    const fid = `${id}-${person.replace(":", "-")}-${type}`;
    return (
      <div className="row" key={type} style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span className="small" style={{ minWidth: 110 }}>
          {PERSON_FILE[type]}
          {required ? "" : " (if they have one)"}
        </span>
        {f ? <span className="pill done">Attached: {f.name}</span> : <span className={`pill ${required ? "req" : "sub"}`}>{required ? "Needed" : "Not added"}</span>}
        {editable ? (
          <>
            <label htmlFor={fid} className="btn ghost sm" aria-disabled={Boolean(busy)}>
              {busy === `${person}-${type}` ? "Uploading…" : f ? "Replace" : "Upload"}
            </label>
            <input id={fid} type="file" accept={ACCEPT} className="visually-hidden" onChange={(e) => upload(person, personName, type, e)} disabled={Boolean(busy)} />
          </>
        ) : null}
      </div>
    );
  }

  if (!editable && !count) return null;
  return (
    <div className="stack" style={{ gap: 10, gridColumn: "1 / -1", marginTop: 8 }}>
      <button type="button" className="btn ghost sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} style={{ justifySelf: "start" }}>
        {open ? "Hide" : "Co-applicants & Guarantor"}
        {count ? ` (${count})` : ""}
      </button>
      {open ? (
        <div className="stack" style={{ gap: 14 }}>
          <form className="stack" style={{ gap: 12 }} onSubmit={save} noValidate>
            <fieldset className="stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }} disabled={!editable}>
              <legend>
                <b>Co-applicants</b>
              </legend>
              <p className="small" style={{ margin: 0 }}>
                Everyone else who&apos;ll live in the home and be on the lease. Each one needs a credit report.
              </p>
              {co.map((c, i) => (
                <div className="row3" key={c.key}>
                  <div className="field">
                    <label htmlFor={`${id}-cn${i}`}>Full legal name</label>
                    <input id={`${id}-cn${i}`} value={c.name} onChange={(e) => setCo((s) => s.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  </div>
                  <div className="field">
                    <label htmlFor={`${id}-ce${i}`}>Email</label>
                    <input id={`${id}-ce${i}`} type="email" value={c.email} onChange={(e) => setCo((s) => s.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))} />
                  </div>
                  <div className="field">
                    <label htmlFor={`${id}-cp${i}`}>Phone</label>
                    <input id={`${id}-cp${i}`} value={c.phone} onChange={(e) => setCo((s) => s.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} />
                  </div>
                </div>
              ))}
              {editable ? (
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn ghost sm" onClick={() => setCo((s) => [...s, { key: newPersonKey(), name: "", email: "", phone: "" }])} disabled={co.length >= 6}>
                    Add a Co-applicant
                  </button>
                  {co.length ? (
                    <button type="button" className="btn ghost sm" onClick={() => setCo((s) => s.slice(0, -1))}>
                      Remove Last
                    </button>
                  ) : null}
                </div>
              ) : null}
            </fieldset>

            <fieldset className="stack" style={{ gap: 8, border: 0, padding: 0, margin: 0 }} disabled={!editable}>
              <legend>
                <b>Guarantor</b>
              </legend>
              <label className="check-line">
                <input type="checkbox" checked={hasG} onChange={(e) => setHasG(e.target.checked)} />I have a guarantor (someone who agrees to pay the rent if I can&apos;t)
              </label>
              {hasG ? (
                <>
                  <div className="row3">
                    <div className="field">
                      <label htmlFor={`${id}-gn`}>Guarantor&apos;s full legal name</label>
                      <input id={`${id}-gn`} value={g.name} onChange={(e) => setG((s) => ({ ...s, name: e.target.value }))} />
                    </div>
                    <div className="field">
                      <label htmlFor={`${id}-ge`}>Email</label>
                      <input id={`${id}-ge`} type="email" value={g.email} onChange={(e) => setG((s) => ({ ...s, email: e.target.value }))} />
                    </div>
                    <div className="field">
                      <label htmlFor={`${id}-gp`}>Phone</label>
                      <input id={`${id}-gp`} value={g.phone} onChange={(e) => setG((s) => ({ ...s, phone: e.target.value }))} />
                    </div>
                  </div>
                  <div className="row2">
                    <div className="field">
                      <label htmlFor={`${id}-gr`}>Relationship to you</label>
                      <input id={`${id}-gr`} value={g.relationship} placeholder="e.g. Parent" onChange={(e) => setG((s) => ({ ...s, relationship: e.target.value }))} />
                    </div>
                    <div className="field">
                      <label htmlFor={`${id}-ga`}>Their address</label>
                      <input id={`${id}-ga`} value={g.address} onChange={(e) => setG((s) => ({ ...s, address: e.target.value }))} />
                    </div>
                  </div>
                  <label className="check-line">
                    <input type="checkbox" checked={Boolean(g.consent_at)} onChange={(e) => setG((s) => ({ ...s, consent_at: e.target.checked ? new Date().toISOString() : null }))} />
                    My guarantor agrees to guarantee the lease and to IRep checking their ID and credit and sharing them with the landlord for this application.
                  </label>
                </>
              ) : null}
            </fieldset>
            {editable ? (
              <div className="row">
                <button type="submit" className="btn sm" disabled={Boolean(busy)}>
                  {busy === "save" ? "Saving…" : "Save"}
                </button>
              </div>
            ) : null}
          </form>

          {coApplicants(app).length || app.guarantor ? (
            <div className="stack" style={{ gap: 10 }}>
              <b>Their Files</b>
              <p className="small" style={{ margin: 0 }}>Only IRep and the landlord reviewing this application see these. Photo ID is shown to the landlord on a secure, expiring page.</p>
              {coApplicants(app).map((c) => (
                <div key={c.key} className="stack" style={{ gap: 6 }}>
                  <span>{c.name} (co-applicant)</span>
                  {fileRow(`co:${c.key}`, c.name, "credit_report", true)}
                </div>
              ))}
              {app.guarantor ? (
                <div className="stack" style={{ gap: 6 }}>
                  <span>{app.guarantor.name} (guarantor)</span>
                  {fileRow("guarantor", app.guarantor.name, "photo_id", true)}
                  {fileRow("guarantor", app.guarantor.name, "credit_report", false)}
                </div>
              ) : null}
            </div>
          ) : null}
          {msg.text ? (
            <p className={`small ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} style={{ margin: 0 }}>
              {msg.text}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
