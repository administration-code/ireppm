"use client";

import { useState } from "react";
import AppFileButton from "@/components/AppFileButton";
import { getBrowserClient } from "@/lib/supabase";
import { SCREENING_ACCEPT, SCREENING_BUCKET } from "@/lib/application-client";
import { PERSON_FILE, coApplicants } from "@/lib/application-people";

// Co-applicants and guarantor on an application, with their files. Staff can attach a credit report for
// each person (FrontLobby report); landlords see the same, read-only. role: "staff" | "owner".
export default function ApplicationPeopleView({ app, role = "staff", onChange }) {
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const co = coApplicants(app);
  const g = app.guarantor;
  if (!co.length && !g) return null;
  const files = Array.isArray(app.people_documents) ? app.people_documents : [];
  const reports = Array.isArray(app.credit_reports) ? app.credit_reports : [];
  const people = [...co.map((c) => ({ person: `co:${c.key}`, name: c.name, role: "Co-applicant", c })), ...(g ? [{ person: "guarantor", name: g.name, role: "Guarantor", c: g }] : [])];

  async function upload(p, e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) return setMsg({ kind: "err", text: "Upload a PDF, JPG or PNG." });
    setBusy(p.person);
    const sb = getBrowserClient();
    const path = `${app.id}/credit-${p.person.replace(":", "-")}-${Date.now()}.${file.name.split(".").pop().toLowerCase()}`;
    const { error: upErr } = await sb.storage.from(SCREENING_BUCKET).upload(path, file, { contentType: file.type || undefined });
    if (upErr) {
      setBusy("");
      return setMsg({ kind: "err", text: "The upload didn't work. Try again." });
    }
    const old = reports.find((r) => r.person === p.person);
    const next = [...reports.filter((r) => r.person !== p.person), { id: crypto.randomUUID(), person: p.person, person_name: p.name, path, uploaded_at: new Date().toISOString() }];
    const { error } = await sb.from("applications").update({ credit_reports: next }).eq("id", app.id);
    if (error) {
      await sb.storage.from(SCREENING_BUCKET).remove([path]);
      setBusy("");
      return setMsg({ kind: "err", text: "The report uploaded but didn't attach. Try again." });
    }
    if (old?.path) await sb.storage.from(SCREENING_BUCKET).remove([old.path]);
    setBusy("");
    setMsg({ kind: "ok", text: `Credit report attached for ${p.name}.` });
    onChange?.({ ...app, credit_reports: next });
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <h4 className="eyebrow">Co-applicants &amp; Guarantor</h4>
      {people.map((p) => {
        const mine = files.filter((f) => f.person === p.person);
        const report = reports.find((r) => r.person === p.person);
        return (
          <div key={p.person} className="stack" style={{ gap: 6, borderLeft: "3px solid var(--surface-2)", paddingLeft: 10 }}>
            <span>
              <b>{p.name}</b> · {p.role}
              {p.c.relationship ? ` (${p.c.relationship})` : ""}
            </span>
            <span className="small">
              {[p.c.email, p.c.phone, role === "staff" ? p.c.address : null].filter(Boolean).join(" · ") || "No contact details"}
              {role === "staff" && p.person === "guarantor" && p.c.consent_at ? ` · agreed ${String(p.c.consent_at).slice(0, 10)}` : ""}
            </span>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {mine.map((f) => (
                <AppFileButton
                  key={f.id}
                  appId={app.id}
                  doc={`person:${f.id}`}
                  label={`${PERSON_FILE[f.type] || f.type}${f.type === "photo_id" && role === "owner" ? " (Secure)" : ""}`}
                />
              ))}
              {report ? <AppFileButton appId={app.id} doc={`credit:${report.id}`} label="IRep credit report" /> : null}
              {!mine.length && !report ? <span className="small">No files yet</span> : null}
              {p.person === "guarantor" && !mine.some((f) => f.type === "photo_id") ? <span className="pill req">Photo ID needed</span> : null}
              {p.person !== "guarantor" && !mine.some((f) => f.type === "credit_report") && !report ? <span className="pill req">Credit report needed</span> : null}
            </div>
            {role === "staff" ? (
              <div className="row" style={{ gap: 8 }}>
                <label htmlFor={`cr-${app.id}-${p.person}`} className="btn ghost sm" aria-disabled={busy === p.person}>
                  {busy === p.person ? "Uploading…" : report ? "Replace credit report" : "Upload credit report"}
                </label>
                <input id={`cr-${app.id}-${p.person}`} type="file" accept={SCREENING_ACCEPT} className="visually-hidden" onChange={(e) => upload(p, e)} disabled={Boolean(busy)} />
              </div>
            ) : null}
          </div>
        );
      })}
      {msg.text ? (
        <p className={`small ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} style={{ margin: 0 }}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
