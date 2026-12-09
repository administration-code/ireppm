"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/AuthProvider";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { shortDate } from "@/lib/rent";

async function call(method, body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/agent/work-orders", {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const json = res ? await res.json().catch(() => ({})) : {};
  return res?.ok ? json : { error: json.error || "Something went wrong. Try again." };
}
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const monthOf = (iso) => new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "long", year: "numeric" });

// Chuck: jobs he marked done that IRep hasn't reviewed yet (he can still change them), and his finished
// work orders with what went on his pay.
export default function AgentWorkOrders() {
  const { user, ready, openSignIn } = useAuth();
  const [d, setD] = useState(null);
  const [editing, setEditing] = useState("");
  const [msg, setMsg] = useState({ ok: false, text: "" });

  const load = useCallback(async () => setD(await call("GET")), []);
  useEffect(() => {
    if (user) load();
  }, [user, load]);

  if (!ready) return <p className="small">Loading…</p>;
  if (!user)
    return (
      <div className="empty">
        <h1>Work Orders</h1>
        <button type="button" className="btn primary" onClick={() => openSignIn("/agent/work-orders")}>
          Sign in
        </button>
      </div>
    );
  if (!d) return <p className="small">Loading…</p>;
  if (d.error) return <div className="warnbox">{d.error}</div>;

  const byMonth = [];
  for (const j of d.history || []) {
    const m = monthOf(j.completed_at || j.done_on);
    let g = byMonth.find((x) => x.m === m);
    if (!g) byMonth.push((g = { m, jobs: [], total: 0 }));
    g.jobs.push(j);
    g.total += Number(j.pay || 0);
  }

  return (
    <div className="stack" style={{ gap: 20, maxWidth: 820 }}>
      <div style={{ display: "grid", gap: 6 }}>
        <Link className="back" href="/agent">
          ← Agent Portal
        </Link>
        <h1 className="admin-title">Work Orders</h1>
      </div>
      {msg.text ? (
        <div className={msg.ok ? "okbox" : "warnbox"} role="status">
          {msg.text}
        </div>
      ) : null}

      <section className="boxed stack" aria-labelledby="wo-waiting">
        <h2 id="wo-waiting" className="sec-title" style={{ margin: 0 }}>
          Waiting for IRep&apos;s Review ({(d.waiting || []).length})
        </h2>
        <p className="small" style={{ margin: 0 }}>
          Jobs you marked done. You can change the price, date or notes until IRep reviews them. You&apos;ll get a notification when each one is approved.
        </p>
        {!(d.waiting || []).length ? (
          <p className="small">Nothing waiting.</p>
        ) : (
          d.waiting.map((j) =>
            editing === j.id ? (
              <EditJob
                key={j.id}
                j={j}
                onCancel={() => setEditing("")}
                onSaved={(text) => {
                  setEditing("");
                  setMsg({ ok: true, text });
                  load();
                }}
              />
            ) : (
              <div key={j.id} className="boxed stack" style={{ gap: 6 }}>
                <b>{j.title}</b>
                <span className="small">
                  {j.where} · finished {shortDate(j.done_on)} · {Number(j.price) > 0 ? `${money(j.price)} before HST` : "No charge"}
                </span>
                {j.notes ? <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{j.notes}</p> : null}
                <div>
                  <button type="button" className="btn ghost sm" onClick={() => (setMsg({ ok: false, text: "" }), setEditing(j.id))}>
                    Change It
                  </button>
                </div>
              </div>
            )
          )
        )}
      </section>

      <section className="boxed stack" aria-labelledby="wo-history">
        <h2 id="wo-history" className="sec-title" style={{ margin: 0 }}>
          Finished Work Orders
        </h2>
        <p className="small" style={{ margin: 0 }}>
          Approved by IRep, with the amount that went on your pay. Tap Change to fix your price or notes. See <Link href="/agent/pay">Your Pay</Link> for payments and your tax statement.
        </p>
        {!byMonth.length ? (
          <p className="small">No finished work orders yet.</p>
        ) : (
          byMonth.map((g) => (
            <details key={g.m} open={g === byMonth[0]}>
              <summary>
                <b>{g.m}</b> · {g.jobs.length} job{g.jobs.length === 1 ? "" : "s"} · {money(g.total)}
              </summary>
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">Finished</th>
                      <th scope="col">Job</th>
                      <th scope="col" className="r">On your pay</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.jobs.map((j) =>
                      editing === j.id ? (
                        <tr key={j.id}>
                          <td colSpan={3}>
                            <EditJob
                              j={j}
                              finished
                              onCancel={() => setEditing("")}
                              onSaved={(text) => {
                                setEditing("");
                                setMsg({ ok: true, text });
                                load();
                              }}
                            />
                          </td>
                        </tr>
                      ) : (
                      <tr key={j.id}>
                        <td>{shortDate(String(j.completed_at || j.done_on).slice(0, 10))}</td>
                        <td>
                          {j.title}
                          <span className="small sub-line">{j.where}</span>
                          {j.price != null && j.pay != null && Math.round(j.price * 100) !== Math.round(j.pay * 100) ? (
                            <span className="small sub-line">You entered {money(j.price)}; IRep changed it</span>
                          ) : null}
                        </td>
                        <td className="r num">
                          {Number(j.pay) > 0 ? money(j.pay) : "No charge"}
                          {Number(j.pay) > 0 && j.pay_hst ? <span className="small sub-line">+ HST</span> : null}
                          <button type="button" className="link-btn small" onClick={() => (setMsg({ ok: false, text: "" }), setEditing(j.id))}>
                            Change
                          </button>
                        </td>
                      </tr>
                      )
                    )}
                  </tbody>
                </table>
              </div>
            </details>
          ))
        )}
      </section>
    </div>
  );
}

function EditJob({ j, finished = false, onCancel, onSaved }) {
  const start = finished ? (j.pay ?? j.price) : j.price;
  const [f, setF] = useState({ done_on: j.done_on || String(j.completed_at || "").slice(0, 10) || today(), notes: j.notes || "", price: Number(start) > 0 ? String(start) : "", no_charge: !(Number(start) > 0) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e) {
    e.preventDefault();
    setError("");
    if ((f.no_charge || !(Number(f.price) > 0)) && !window.confirm("Are you sure you want to mark this as completed with a $0 charge?\n\nIRep won't pay you or bill the landlord for it.")) return;
    setBusy(true);
    const out = await call("POST", { id: j.id, ...f });
    setBusy(false);
    if (out.error) return setError(out.error);
    onSaved(finished ? `Saved. The office has been told. ${out.landlord || ""}`.trim() : "Saved. The office has been told what changed.");
  }
  return (
    <form className="boxed stack" style={{ gap: 10 }} onSubmit={save} noValidate>
      <b>{j.title}</b>
      <span className="small">{j.where}</span>
      {finished ? (
        <p className="small" style={{ margin: 0 }}>
          IRep already approved this job. Changing your price changes your pay, and the landlord&apos;s charge if their statement isn&apos;t paid out yet. The office is told what you changed.
        </p>
      ) : (
        <div className="field">
          <label htmlFor={`wd-${j.id}`}>Date you finished</label>
          <input id={`wd-${j.id}`} type="date" max={today()} value={f.done_on} onChange={(e) => setF((s) => ({ ...s, done_on: e.target.value }))} />
        </div>
      )}
      <div className="field">
        <label htmlFor={`wn-${j.id}`}>What you did</label>
        <textarea id={`wn-${j.id}`} rows={3} value={f.notes} onChange={(e) => setF((s) => ({ ...s, notes: e.target.value }))} />
      </div>
      <label className="consent">
        <input type="checkbox" checked={f.no_charge} onChange={(e) => setF((s) => ({ ...s, no_charge: e.target.checked }))} />
        <span className="small">No charge</span>
      </label>
      {!f.no_charge ? (
        <div className="field">
          <label htmlFor={`wp-${j.id}`}>Your price before HST</label>
          <input id={`wp-${j.id}`} inputMode="decimal" value={f.price} onChange={(e) => setF((s) => ({ ...s, price: e.target.value }))} />
        </div>
      ) : null}
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "Saving…" : "Save Changes"}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
