"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { primaryTenant, shortDate, tenancyAddress, todayISO } from "@/lib/rent";

export const REPORT_STATUS = [
  ["reported", "Reported"],
  ["payment_plan", "Payment Plan"],
  ["paid", "Paid"],
  ["removed", "Removed"],
];
const KINDS = [
  ["late_payment", "Late Payment"],
  ["collections", "Collections"],
];
const label = (list, v) => (list.find(([k]) => k === v) || [v, v])[1];

// Who has been reported to FrontLobby (credit reporting or collections) and where each stands.
// Works before migration 0105: rows then show as "Late Payment, Reported" and can't be changed.
export default function CreditReports({ arrears = [], tenancies = [], refreshKey }) {
  const [rows, setRows] = useState(null);
  const [ready105, setReady105] = useState(true);
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const sb = getBrowserClient();
    let { data, error } = await sb
      .from("rent_reports")
      .select("id, tenancy_id, period, amount_owing, service, reported_at, note, kind, status, status_at")
      .order("reported_at", { ascending: false });
    if (error) {
      setReady105(false);
      ({ data } = await sb.from("rent_reports").select("id, tenancy_id, period, amount_owing, service, reported_at, note").order("reported_at", { ascending: false }));
    }
    // One line per tenancy and kind: the latest report.
    const seen = new Set();
    const latest = [];
    for (const r of data || []) {
      const key = `${r.tenancy_id}:${r.kind || "late_payment"}`;
      if (seen.has(key)) continue;
      seen.add(key);
      latest.push({ ...r, kind: r.kind || "late_payment", status: r.status || "reported" });
    }
    setRows(latest);
  }, []);
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const byId = Object.fromEntries(tenancies.map((t) => [t.id, t]));
  const balance = Object.fromEntries(arrears.map((a) => [a.tenancy_id, Number(a.balance || 0)]));

  async function setStatus(r, status) {
    if (status === r.status) return;
    setBusy(true);
    const { error } = await getBrowserClient().from("rent_reports").update({ status, status_at: new Date().toISOString() }).eq("id", r.id);
    setBusy(false);
    if (error) return setMsg("That didn't save. Try again.");
    setMsg("");
    load();
  }

  async function logReport(e) {
    e.preventDefault();
    if (!f.tenancy_id) return setMsg("Tap the tenant.");
    if (!f.date) return setMsg("Enter the date it was reported.");
    const amount = Number(f.amount);
    if (!(amount > 0)) return setMsg("Enter the amount reported.");
    setBusy(true);
    const row = {
      tenancy_id: f.tenancy_id,
      period: `${f.date.slice(0, 7)}-01`,
      amount_owing: amount,
      service: "FrontLobby",
      reported_at: new Date(`${f.date}T12:00:00`).toISOString(),
      note: f.note.trim() || "Reported in FrontLobby directly",
      ...(ready105 ? { kind: f.kind, status: "reported", status_at: new Date().toISOString() } : {}),
    };
    const { error } = await getBrowserClient().from("rent_reports").insert(row);
    setBusy(false);
    if (error) return setMsg("That didn't save. Try again.");
    setF(null);
    setMsg("Logged.");
    load();
  }

  const open = (rows || []).filter((r) => r.status !== "removed");
  const closed = (rows || []).filter((r) => r.status === "removed");

  return (
    <section className="boxed stack" aria-labelledby="sec-credit">
      <h2 id="sec-credit" className="sec-title">
        Credit Reporting and Collections
      </h2>
      <p className="small">
        Tenants reported to FrontLobby, with where each one stands. When someone pays up, update FrontLobby, then tap Paid here.
      </p>
      {!ready105 ? <div className="warnbox">Run migration 0105 to track the status of each report.</div> : null}
      {rows === null ? (
        <p className="small">Loading…</p>
      ) : !open.length ? (
        <p className="small">Nobody is reported right now.</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Tenant</th>
                <th scope="col">Unit</th>
                <th scope="col">Type</th>
                <th scope="col">Reported</th>
                <th scope="col" className="r">Amount reported</th>
                <th scope="col" className="r">Owing now</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {open.map((r) => {
                const t = byId[r.tenancy_id];
                const now = balance[r.tenancy_id] || 0;
                const update = r.status !== "paid" && now <= 0;
                return (
                  <tr key={r.id}>
                    <td className="addr">{t ? primaryTenant(t) : "Tenancy not found"}</td>
                    <td>{t?.unit ? <Link href={`/admin/units/${t.unit.id}`}>{tenancyAddress(t)}</Link> : "—"}</td>
                    <td>{label(KINDS, r.kind)}</td>
                    <td>{shortDate(String(r.reported_at).slice(0, 10))}</td>
                    <td className="r num">{r.amount_owing != null ? money(r.amount_owing) : "—"}</td>
                    <td className={`r num${now > 0 ? " owing" : ""}`}>
                      {money(now)}
                      {update ? (
                        <>
                          <br />
                          <span className="small" style={{ color: "var(--warn)", fontWeight: 600 }}>
                            Paid up: update FrontLobby
                          </span>
                        </>
                      ) : null}
                    </td>
                    <td>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {REPORT_STATUS.map(([k, l]) => (
                          <button
                            key={k}
                            type="button"
                            aria-pressed={r.status === k}
                            className={`btn ${r.status === k ? "primary" : "ghost"} sm`}
                            onClick={() => setStatus(r, k)}
                            disabled={busy || !ready105}
                          >
                            {l}
                          </button>
                        ))}
                      </div>
                      {r.status_at && r.status !== "reported" ? <span className="small">since {shortDate(String(r.status_at).slice(0, 10))}</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {closed.length ? (
        <details>
          <summary className="small">Removed from FrontLobby ({closed.length})</summary>
          <ul className="small">
            {closed.map((r) => {
              const t = byId[r.tenancy_id];
              return (
                <li key={r.id}>
                  {t ? `${primaryTenant(t)}, ${tenancyAddress(t)}` : "Tenancy not found"} · {label(KINDS, r.kind)} reported {shortDate(String(r.reported_at).slice(0, 10))}
                  {r.status_at ? `, removed ${shortDate(String(r.status_at).slice(0, 10))}` : ""}{" "}
                  <button type="button" className="link-btn small" onClick={() => setStatus(r, "reported")} disabled={busy}>
                    Undo
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}

      {f ? (
        <form className="stack" onSubmit={logReport} style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <span className="small">Log a report you made in FrontLobby directly</span>
          <div className="stack" style={{ gap: 6 }} role="group" aria-label="Tenant">
            <span className="small">Tenant</span>
            <div style={{ display: "grid", gap: 6, gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
              {(f.all ? tenancies.filter((t) => t.status !== "draft") : arrears.map((a) => a.tenancy).filter(Boolean)).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={f.tenancy_id === t.id}
                  className={`btn ${f.tenancy_id === t.id ? "primary" : "ghost"} sm`}
                  style={{ textAlign: "left", whiteSpace: "normal" }}
                  onClick={() => setF((s) => ({ ...s, tenancy_id: t.id, amount: s.amount || (balance[t.id] > 0 ? String(balance[t.id]) : "") }))}
                >
                  {f.tenancy_id === t.id ? "✓ " : ""}
                  {primaryTenant(t)}, {tenancyAddress(t)}
                </button>
              ))}
            </div>
            <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, all: !s.all }))}>
              {f.all ? "Show only tenants in arrears" : "Not listed? Show all tenants"}
            </button>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="group" aria-label="Type">
            {KINDS.map(([k, l]) => (
              <button key={k} type="button" aria-pressed={f.kind === k} className={`btn ${f.kind === k ? "primary" : "ghost"} sm`} onClick={() => setF((s) => ({ ...s, kind: k }))}>
                {f.kind === k ? "✓ " : ""}
                {l}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <label className="stack" style={{ gap: 4 }}>
              <span className="small">Date reported</span>
              <input type="date" value={f.date} onChange={(e) => setF((s) => ({ ...s, date: e.target.value }))} />
            </label>
            <label className="stack" style={{ gap: 4 }}>
              <span className="small">Amount reported</span>
              <input inputMode="decimal" value={f.amount} onChange={(e) => setF((s) => ({ ...s, amount: e.target.value }))} />
            </label>
          </div>
          <label className="stack" style={{ gap: 4 }}>
            <span className="small">Note (optional)</span>
            <input value={f.note} onChange={(e) => setF((s) => ({ ...s, note: e.target.value }))} />
          </label>
          <div className="req-actions">
            <button type="submit" className="btn primary sm" disabled={busy}>
              Log Report
            </button>
            <button type="button" className="link-btn small" onClick={() => setF(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              setMsg("");
              setF({ tenancy_id: "", kind: "collections", date: todayISO(), amount: "", note: "", all: false });
            }}
          >
            Log a Report Made in FrontLobby
          </button>
        </div>
      )}
      {msg ? <span className="small">{msg}</span> : null}
    </section>
  );
}
