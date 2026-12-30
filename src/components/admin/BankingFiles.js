"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-CA", { timeZone: "America/Toronto", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const day = (iso) => (iso ? new Date(String(iso).length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "");

async function call(method, qs, body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch(`/api/admin/banking${qs || ""}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const out = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok) throw new Error(out.error || "That didn't work. Try again.");
  return out;
}

// Staff: banking details that came in through the portals, on the owner's page (payouts) or the unit page (PAD).
// Files open on a one-minute link that's logged. Never download them to email or attach anywhere.
export default function BankingFiles({ ownerId = null, tenancy = null, tenants = [] }) {
  const tenancyId = tenancy?.id || null;
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [signer, setSigner] = useState("");
  const load = useCallback(
    () => call("GET", ownerId ? `?owner=${ownerId}` : `?tenancy=${tenancyId}`).then(setState, (e) => setState({ error: e.message })),
    [ownerId, tenancyId]
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!state) return null;
  if (state.error) return <div className="warnbox">{state.error}</div>;
  const isPad = !ownerId;
  const party = state.party || {};

  async function run(key, fn, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setMsg("");
    setBusy(key);
    try {
      const out = await fn();
      if (out?.url) {
        const tab = window.open(out.url, "_blank", "noopener");
        if (!tab) setMsg("Your browser blocked the new tab. Allow pop-ups for this site.");
      }
      await load();
    } catch (err) {
      setMsg(err.message);
    }
    setBusy("");
  }

  const status = isPad
    ? party.pad_status === "active"
      ? `On PAD since ${day(party.pad_active_since)}${party.pad_set_up_by_name ? ` (${party.pad_set_up_by_name})` : ""}`
      : party.pad_status === "submitted"
        ? "PAD form received: set it up in PayProp"
        : "Not on PAD"
    : party.payouts_set_up_at
      ? `Payouts set up in PayProp ${day(party.payouts_set_up_at)}${party.payouts_set_up_by_name ? ` (${party.payouts_set_up_by_name})` : ""}`
      : state.docs.some((d) => !d.set_up_at)
        ? "Banking details received: set up payouts in PayProp"
        : "No banking details yet";

  return (
    <section className="boxed stack" id={isPad ? "pad" : "banking"} aria-label={isPad ? "Pre-Authorized Debit" : "Payout Banking Details"}>
      <div className="req-top" style={{ alignItems: "center" }}>
        <h2 className="sub-title" style={{ margin: 0 }}>
          {isPad ? "Pre-Authorized Debit (PAD)" : "Payout Banking Details"}
        </h2>
        <span className={`pill ${(isPad ? party.pad_status === "active" : party.payouts_set_up_at) ? "us-leased" : state.docs.some((d) => !d.set_up_at) ? "us-applicant" : "as-withdrawn"}`}>{status}</span>
      </div>
      <p className="small" style={{ margin: 0 }}>
        {isPad
          ? "PayProp PAD forms the tenant signed or uploaded in their portal. "
          : "Void cheques and direct deposit forms the landlord uploaded in the owner portal. "}
        Sensitive: open them here only (links last one minute and are logged). Don&apos;t download them to email or attach anywhere. Delete the
        file once it&apos;s set up in PayProp.
      </p>
      {state.docs.length ? (
        <ul className="doc-list">
          {state.docs.map((d) => (
            <li key={d.id}>
              <span className="doc-name">
                <b>{d.file_name}</b>
                <span className="small">
                  {d.source === "docusign" ? "Signed in DocuSign" : "Uploaded"} by {d.submitted_by_name || (isPad ? "the tenant" : "the landlord")}, {when(d.submitted_at)}
                  {d.set_up_at ? ` · set up ${day(d.set_up_at)}${d.set_up_by_name ? ` by ${d.set_up_by_name}` : ""}` : ""}
                  {d.file_deleted_at ? ` · file deleted ${day(d.file_deleted_at)}` : ""}
                </span>
              </span>
              <span className="req-actions">
                {d.has_file ? (
                  <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => run(`v-${d.id}`, () => call("GET", `?view=${d.id}`))}>
                    {busy === `v-${d.id}` ? "Opening…" : "View (Secure)"}
                  </button>
                ) : null}
                {!d.set_up_at ? (
                  <button
                    type="button"
                    className="btn primary sm"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      run(`s-${d.id}`, () => call("POST", "", { action: "set_up", id: d.id }), `Done in PayProp? This records today's date and emails ${isPad ? "the tenant" : "the landlord"} that it's set up.`)
                    }
                  >
                    {isPad ? "PAD Set Up" : "Set Up in PayProp"}
                  </button>
                ) : null}
                {d.has_file && d.set_up_at ? (
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={Boolean(busy)}
                    onClick={() => run(`d-${d.id}`, () => call("POST", "", { action: "delete", id: d.id }), "Delete this banking file? It can't be undone. The record of when it came in and who set it up stays.")}
                  >
                    Delete File
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small" style={{ margin: 0 }}>
          Nothing received through the portal.
        </p>
      )}

      {isPad ? (
        <div className="stack" style={{ gap: 8 }}>
          {party.pad_status !== "active" ? (
            <div className="req-actions" style={{ alignItems: "end" }}>
              {tenants.length > 1 ? (
                <div className="field" style={{ margin: 0 }}>
                  <label htmlFor={`pad-who-${tenancyId}`}>Tenant who signs</label>
                  <select id={`pad-who-${tenancyId}`} value={signer} onChange={(e) => setSigner(e.target.value)}>
                    <option value="">Primary tenant</option>
                    {tenants.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <button
                type="button"
                className="btn ghost sm"
                disabled={Boolean(busy)}
                onClick={() =>
                  run("start", async () => {
                    const out = await call("POST", "", { action: "start_pad", tenancy_id: tenancyId, tenancy_tenant_id: signer || null, send: false });
                    setMsg("Draft PAD form saved. Open it to check, then send.");
                    return out;
                  })
                }
              >
                {busy === "start" ? "Preparing…" : "Start PAD Form (DocuSign Draft)"}
              </button>
              <Link className="small" href="/admin/signatures">
                PAD forms on Signatures
              </Link>
            </div>
          ) : null}
          <div className="req-actions">
            {party.pad_status === "active" ? (
              <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => run("off", () => call("POST", "", { action: "pad_off", tenancy_id: tenancyId }), "Mark this tenancy as not on PAD any more?")}>
                Mark as Not on PAD
              </button>
            ) : (
              <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => run("on", () => call("POST", "", { action: "pad_on", tenancy_id: tenancyId }), "Mark this tenancy as on PAD (already set up in PayProp)?")}>
                Already on PAD in PayProp
              </button>
            )}
          </div>
        </div>
      ) : null}

      {state.views?.length ? (
        <details>
          <summary className="small">Who opened these files ({state.views.length})</summary>
          <ul className="plain-list small">
            {state.views.map((v, i) => (
              <li key={i}>
                {when(v.viewed_at)}: {v.viewer_name || "Staff"}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {msg ? (
        <p className="small" role="status" style={{ margin: 0 }}>
          {msg}
        </p>
      ) : null}
    </section>
  );
}
