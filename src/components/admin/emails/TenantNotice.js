"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";
import EmailTabs from "./EmailTabs";

async function call(body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/admin/tenant-notices", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res) return { error: "Couldn't reach the server. Check your connection and try again." };
  return res.json().catch(() => ({ error: "Something went wrong. Try again." }));
}

const MODES = [
  ["all", "All Managed Properties"],
  ["properties", "Selected Properties"],
  ["units", "Selected Units"],
];

const fill = (text, r) =>
  String(text || "")
    .replace(/\{first_name\}/gi, String(r?.name || "").trim().split(/\s+/)[0] || "there")
    .replace(/\{name\}/gi, r?.name || "there")
    .replace(/\{address\}/gi, r?.place || "your home");

// Staff: compose one notice, pick the tenants, preview the list, then send each tenant their own copy.
export default function TenantNotice() {
  const [props, setProps] = useState(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [mode, setMode] = useState("all");
  const [propIds, setPropIds] = useState([]);
  const [unitIds, setUnitIds] = useState([]);
  const [upcoming, setUpcoming] = useState(false);
  const [test, setTest] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewKey, setPreviewKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [run, setRun] = useState(null); // { id, total, sent, failed, pending, sending, done }
  const [history, setHistory] = useState(null);

  const scope = useMemo(
    () => ({ mode, property_ids: mode === "properties" ? propIds : [], unit_ids: mode === "units" ? unitIds : [], include_upcoming: upcoming, include_test: test }),
    [mode, propIds, unitIds, upcoming, test]
  );
  const scopeKey = JSON.stringify(scope);

  const loadHistory = useCallback(async () => {
    const { data, error } = await getBrowserClient()
      .from("tenant_notices")
      .select("id, subject, status, recipient_count, sent_count, failed_count, created_at")
      .order("created_at", { ascending: false })
      .limit(20);
    setHistory(error ? { error: true } : data || []);
  }, []);

  useEffect(() => {
    (async () => {
      const { data } = await getBrowserClient()
        .from("properties")
        .select("id, address, archived, is_practice, management_package, units(id, label, management_type)")
        .eq("archived", false)
        .order("address");
      setProps(
        (data || [])
          .filter((p) => p.management_package !== "leasing_only")
          .map((p) => ({ ...p, units: (p.units || []).filter((u) => u.management_type !== "leasing_only").sort((a, b) => String(a.label).localeCompare(String(b.label), "en", { numeric: true })) }))
      );
    })();
    loadHistory();
  }, [loadHistory]);

  const toggle = (list, setList, id) => setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const stale = preview && previewKey !== scopeKey;

  async function showPreview() {
    if (mode === "properties" && !propIds.length) return setMsg("Tick at least one property.");
    if (mode === "units" && !unitIds.length) return setMsg("Tick at least one unit.");
    setMsg("");
    setBusy(true);
    const out = await call({ action: "preview", scope });
    setBusy(false);
    if (out.error) return setMsg(out.error);
    setPreview(out);
    setPreviewKey(scopeKey);
  }

  async function drain(id) {
    for (let guard = 0; guard < 400; guard++) {
      const out = await call({ action: "send", id });
      if (out.error) {
        setMsg(out.error);
        break;
      }
      setRun({ id, ...out });
      if (out.done) break;
    }
    loadHistory();
  }

  async function send() {
    if (!subject.trim()) return setMsg("Add a subject.");
    if (!body.trim()) return setMsg("Write the notice.");
    if (!preview || stale) return setMsg("Preview the recipients first.");
    const n = preview.recipients.length;
    if (!n) return setMsg("Nobody to send to.");
    if (!window.confirm(`Send "${subject.trim()}" to ${n} tenant${n === 1 ? "" : "s"}? Each gets their own copy from administration@. This can't be undone.`)) return;
    setMsg("");
    setBusy(true);
    const out = await call({ action: "create", subject, body, scope, expected_count: n });
    if (out.error) {
      setBusy(false);
      return setMsg(out.error);
    }
    setRun({ id: out.id, total: out.count, sent: 0, failed: 0, pending: out.count, sending: 0, done: false });
    await drain(out.id);
    setBusy(false);
  }

  async function resume(id, retry) {
    setBusy(true);
    setMsg("");
    if (retry) await call({ action: "retry", id });
    const st = await call({ action: "status", id });
    if (!st.error) setRun({ id, ...st });
    await drain(id);
    setBusy(false);
  }

  const sample = preview?.recipients?.[0];
  const ex = preview?.excluded || {};
  const exText = [
    ex.leasing_only ? `${ex.leasing_only} at leasing-only properties` : "",
    ex.test ? `${ex.test} test account${ex.test === 1 ? "" : "s"}` : "",
    ex.no_email ? `${ex.no_email} with no email on file` : "",
    ex.duplicate ? `${ex.duplicate} duplicate email${ex.duplicate === 1 ? "" : "s"}` : "",
  ].filter(Boolean);

  return (
    <div className="stack" style={{ gap: 20 }}>
      <EmailTabs
        title="Notice to Tenants"
        subtitle="Write one notice and send each tenant their own copy from administration@ (no CC or BCC). Each copy is logged on the tenant's and unit's Communications as a notice."
      />

      <section className="boxed stack" aria-labelledby="tn-write">
        <h2 id="tn-write" className="sec-title">
          1. Write the Notice
        </h2>
        <label className="stack" style={{ gap: 4 }}>
          <span className="small">Subject</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span className="small">Message</span>
          <textarea rows={10} value={body} onChange={(e) => setBody(e.target.value)} placeholder={"Hi {first_name},\n\n…"} />
        </label>
        <p className="small" style={{ margin: 0 }}>
          You can use {"{first_name}"}, {"{name}"} and {"{address}"}; each tenant sees their own. Our name, email and phone are added at the bottom.
        </p>
      </section>

      <section className="boxed stack" aria-labelledby="tn-who">
        <h2 id="tn-who" className="sec-title">
          2. Choose the Tenants
        </h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="group" aria-label="Send to">
          {MODES.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={mode === k} className={`btn ${mode === k ? "primary" : "ghost"} sm`} onClick={() => setMode(k)}>
              {mode === k ? "✓ " : ""}
              {l}
            </button>
          ))}
        </div>
        {props === null ? (
          <p className="small">Loading properties…</p>
        ) : mode === "properties" ? (
          <div style={{ display: "grid", gap: 6, gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
            {props
              .filter((p) => test || !p.is_practice)
              .map((p) => (
                <label key={p.id} className="check-line">
                  <input type="checkbox" checked={propIds.includes(p.id)} onChange={() => toggle(propIds, setPropIds, p.id)} />
                  {p.address}
                </label>
              ))}
          </div>
        ) : mode === "units" ? (
          <div className="stack" style={{ gap: 10 }}>
            {props
              .filter((p) => (test || !p.is_practice) && p.units.length)
              .map((p) => (
                <fieldset key={p.id} style={{ border: "1px solid var(--line)", borderRadius: 4, padding: "8px 12px" }}>
                  <legend className="small" style={{ fontWeight: 600 }}>
                    {p.address}
                  </legend>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px" }}>
                    {p.units.map((u) => (
                      <label key={u.id} className="check-line">
                        <input type="checkbox" checked={unitIds.includes(u.id)} onChange={() => toggle(unitIds, setUnitIds, u.id)} />
                        {u.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
          </div>
        ) : (
          <p className="small" style={{ margin: 0 }}>
            Every current tenant at every managed property.
          </p>
        )}
        <label className="check-line">
          <input type="checkbox" checked={upcoming} onChange={(e) => setUpcoming(e.target.checked)} />
          Also include upcoming tenants (lease signed, not moved in yet)
        </label>
        <label className="check-line">
          <input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} />
          Include test accounts (the practice property and @ireppm.ca addresses)
        </label>
        <p className="small" style={{ margin: 0 }}>Leasing-only properties are always left out.</p>
        <div className="req-actions">
          <button type="button" className="btn ghost sm" onClick={showPreview} disabled={busy}>
            Preview Recipients
          </button>
        </div>
      </section>

      {preview ? (
        <section className={`boxed stack${stale ? " muted-table" : ""}`} aria-labelledby="tn-preview">
          <h2 id="tn-preview" className="sec-title">
            3. Check and Send
          </h2>
          {stale ? <div className="warnbox">You changed who it goes to. Preview the recipients again before sending.</div> : null}
          <p style={{ margin: 0 }}>
            <b>
              {preview.recipients.length} tenant{preview.recipients.length === 1 ? "" : "s"}
            </b>{" "}
            will each get their own copy.
            {exText.length ? <span className="small"> Left out: {exText.join(", ")}.</span> : null}
          </p>
          {sample && (subject || body) ? (
            <details>
              <summary className="small">What {sample.name || sample.email} will see</summary>
              <div style={{ border: "1px solid var(--line)", borderRadius: 4, padding: 12, marginTop: 8 }}>
                <p style={{ margin: "0 0 8px" }}>
                  <b>{fill(subject, sample)}</b>
                </p>
                <p style={{ margin: 0, whiteSpace: "pre-line" }}>{fill(body, sample)}</p>
                <p className="small" style={{ margin: "12px 0 0" }}>
                  IRep Property Management
                  <br />
                  administration@ireppm.ca | 519-590-7200
                </p>
              </div>
            </details>
          ) : null}
          <div className="table-scroll" style={{ maxHeight: 360, overflowY: "auto" }}>
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Unit</th>
                  <th scope="col">Tenant</th>
                  <th scope="col">Email</th>
                </tr>
              </thead>
              <tbody>
                {preview.recipients.map((r) => (
                  <tr key={r.email}>
                    <td>{r.place}</td>
                    <td>
                      {r.name || "—"}
                      {r.upcoming ? <span className="small"> · upcoming</span> : null}
                      {r.test ? <span className="small"> · test</span> : null}
                    </td>
                    <td>{r.email}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="req-actions">
            <button type="button" className="btn primary" onClick={send} disabled={busy || stale || !preview.recipients.length || Boolean(run && !run.done)}>
              Send to {preview.recipients.length} Tenant{preview.recipients.length === 1 ? "" : "s"}
            </button>
          </div>
        </section>
      ) : null}

      {run ? (
        <div className={run.done && !run.failed ? "okbox" : run.failed ? "warnbox" : "boxed"} role="status" aria-live="polite">
          {run.done
            ? `Done: ${run.sent} of ${run.total} sent${run.failed ? `, ${run.failed} failed` : ""}${run.sending ? `, ${run.sending} cut off mid-send (check Gmail's Sent folder)` : ""}.`
            : `Sending… ${run.sent} of ${run.total} sent${run.failed ? `, ${run.failed} failed` : ""}. Keep this page open.`}
          {run.done && run.failed ? (
            <>
              {" "}
              <button type="button" className="link-btn" onClick={() => resume(run.id, true)} disabled={busy}>
                Retry Failed
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {msg ? (
        <div className="warnbox" role="alert">
          {msg}
        </div>
      ) : null}

      <section className="boxed stack" aria-labelledby="tn-history">
        <h2 id="tn-history" className="sec-title">
          Sent Notices
        </h2>
        {history === null ? (
          <p className="small">Loading…</p>
        ) : history.error ? (
          <div className="warnbox">Run migration 0111 to send notices to tenants.</div>
        ) : !history.length ? (
          <p className="small">No notices sent yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Subject</th>
                  <th scope="col" className="r">
                    Sent
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td style={{ whiteSpace: "nowrap" }}>{shortDate(new Date(h.created_at).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }))}</td>
                    <td>{h.subject}</td>
                    <td className="r num">
                      {h.sent_count} of {h.recipient_count}
                      {h.failed_count ? <span className="small"> · {h.failed_count} failed</span> : null}
                    </td>
                    <td>
                      {h.status === "sent" ? (
                        "Sent"
                      ) : h.status === "partial" ? (
                        <button type="button" className="link-btn" onClick={() => resume(h.id, true)} disabled={busy}>
                          Retry Failed
                        </button>
                      ) : (
                        <button type="button" className="link-btn" onClick={() => resume(h.id, false)} disabled={busy}>
                          Finish Sending
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
