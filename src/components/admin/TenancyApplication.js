"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import AppFileButton from "@/components/AppFileButton";
import ApplicationPeopleView from "@/components/ApplicationPeopleView";
import { docLabel } from "@/lib/application-client";
import { APPLICANT_SOURCE } from "@/lib/applicants";

const BASE =
  "id, applicant_name, applicant_email, applicant_phone, income_type, documents, status, staff_notes, reference_notes, owner_decision_note, owner_decided_at, credit_summary, credit_checked_at, credit_report_path, id_verified_by_name, id_verified_on, created_at, decided_at, listing:listings(address, unit)";
const RETENTION_DAYS = 90;

const day = (iso) =>
  iso ? new Date(String(iso).length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "";

async function token() {
  const { data } = await getBrowserClient().auth.getSession();
  return data?.session?.access_token || "";
}

// The application a tenancy came from, on the unit's page: the website application (notes, references,
// decision, documents, co-applicants and guarantor) and any applicant staff added by hand. Files are kept
// during the tenancy and deleted 90 days after it ends; notes stay.
export default function TenancyApplication({ tenancy }) {
  const [state, setState] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const sb = getBrowserClient();
      let app = null;
      if (tenancy.application_id) {
        for (const cols of [`${BASE}, co_applicants, guarantor, people_documents, credit_reports, docs_deleted_at`, `${BASE}, co_applicants, guarantor, people_documents, credit_reports`, BASE]) {
          const r = await sb.from("applications").select(cols).eq("id", tenancy.application_id).maybeSingle();
          if (!r.error) {
            app = r.data;
            break;
          }
        }
      }
      const m = await sb.from("applicants").select("id, people, notes, source, documents, first_received_on, converted_at, docs_deleted_at, created_at").eq("tenancy_id", tenancy.id);
      if (live) setState({ app, manual: m.error ? [] : m.data || [] });
    })();
    return () => {
      live = false;
    };
  }, [tenancy.id, tenancy.application_id]);

  if (!state || (!state.app && !state.manual.length)) return null;
  const { app, manual } = state;
  const ended = tenancy.status === "ended";

  return (
    <section className="boxed stack" id="application" aria-label="Application">
      <h2 className="sub-title" style={{ margin: 0 }}>
        Application
      </h2>
      <p className="small" style={{ margin: 0 }}>
        How this tenancy was approved. Files are kept during the tenancy and deleted {RETENTION_DAYS} days after it ends, as our privacy policy
        says. Notes stay.{ended ? " This tenancy has ended." : ""}
      </p>
      {app ? <WebApplication app={app} /> : null}
      {manual.map((a) => (
        <ManualApplicant key={a.id} a={a} />
      ))}
    </section>
  );
}

function WebApplication({ app }) {
  const docs = (Array.isArray(app.documents) ? app.documents : []).filter((d) => d.path);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <dl className="kv">
        <dt>Applicant</dt>
        <dd>
          {app.applicant_name || app.applicant_email}
          {app.listing ? <span className="small"> · applied for {[app.listing.address, app.listing.unit].filter(Boolean).join(", ")}</span> : null}
        </dd>
        <dt>Applied</dt>
        <dd>{day(app.created_at)}</dd>
        <dt>Approved</dt>
        <dd>
          {day(app.decided_at) || "Yes"}
          {app.owner_decided_at ? <span className="small"> · landlord approved {day(app.owner_decided_at)}</span> : null}
        </dd>
        {app.id_verified_by_name ? (
          <>
            <dt>ID checked</dt>
            <dd>
              By {app.id_verified_by_name}
              {app.id_verified_on ? ` on ${day(app.id_verified_on)}` : ""}
            </dd>
          </>
        ) : null}
        {app.credit_summary ? (
          <>
            <dt>Credit</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{app.credit_summary}</dd>
          </>
        ) : null}
        {app.staff_notes ? (
          <>
            <dt>Staff notes</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{app.staff_notes}</dd>
          </>
        ) : null}
        {app.reference_notes ? (
          <>
            <dt>References</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{app.reference_notes}</dd>
          </>
        ) : null}
        {app.owner_decision_note ? (
          <>
            <dt>Landlord&apos;s note</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{app.owner_decision_note}</dd>
          </>
        ) : null}
      </dl>
      {app.docs_deleted_at ? (
        <p className="small retention-note">Files deleted on {day(app.docs_deleted_at)}, as promised in our privacy policy.</p>
      ) : docs.length || app.credit_report_path ? (
        <ul className="doc-list">
          {docs.map((d) => (
            <li key={d.path}>
              <span className="doc-name">
                <b>{docLabel(d.type, app.income_type)}</b>
                <span className="small">{d.name}</span>
              </span>
              <AppFileButton appId={app.id} doc={d.type} label={`View ${docLabel(d.type, app.income_type)}`} />
            </li>
          ))}
          {app.credit_report_path ? (
            <li>
              <span className="doc-name">
                <b>Credit report</b>
              </span>
              <AppFileButton appId={app.id} doc="credit" label="View Credit Report" />
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="small">No files on the application.</p>
      )}
      {app.co_applicants || app.guarantor ? <ApplicationPeopleView app={app} role="staff" /> : null}
      <Link className="small" href="/admin/requests?tab=applications">
        Open in Applications (Closed)
      </Link>
    </div>
  );
}

function ManualApplicant({ a }) {
  const [msg, setMsg] = useState("");
  const names = (Array.isArray(a.people) ? a.people : []).map((p) => p?.name || p?.full_name).filter(Boolean).join(", ");
  const docs = (Array.isArray(a.documents) ? a.documents : []).filter((d) => d.path);
  async function open(path) {
    setMsg("");
    const tab = window.open("about:blank", "_blank");
    const res = await fetch(`/api/admin/applicants/${a.id}/files?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${await token()}` } });
    const out = await res.json().catch(() => ({}));
    if (out.url && tab) {
      tab.opener = null;
      tab.location.href = out.url;
    } else {
      tab?.close();
      setMsg(out.error || "Couldn't open it.");
    }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      <dl className="kv">
        <dt>Applicant</dt>
        <dd>
          {names || "Added by staff"}
          <span className="small"> · added by staff{a.source ? ` (${APPLICANT_SOURCE?.[a.source] || a.source})` : ""}</span>
        </dd>
        {a.first_received_on ? (
          <>
            <dt>Received</dt>
            <dd>{day(a.first_received_on)}</dd>
          </>
        ) : null}
        {a.notes ? (
          <>
            <dt>Notes</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{a.notes}</dd>
          </>
        ) : null}
      </dl>
      {a.docs_deleted_at ? (
        <p className="small retention-note">Files deleted on {day(a.docs_deleted_at)}, as promised in our privacy policy.</p>
      ) : docs.length ? (
        <ul className="doc-list">
          {docs.map((d) => (
            <li key={d.path}>
              <span className="doc-name">
                <b>{d.name || "Document"}</b>
              </span>
              <button type="button" className="btn ghost sm" onClick={() => open(d.path)}>
                View
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {msg ? <p className="small" role="alert">{msg}</p> : null}
    </div>
  );
}
