"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { monthLabel, primaryTenant, shortDate, tenancyAddress } from "@/lib/rent";

const OUTSIDE = ["etransfer", "cash", "direct_deposit"];
const METHOD = { etransfer: "e-Transfer", cash: "Cash", direct_deposit: "Direct deposit" };

// Rent paid outside PayProp (e-Transfer, cash, direct deposit) for tenants set up in PayProp. PayProp
// still shows that rent as owing until a credit note is issued there; tick each one off once it's done.
export default function PaypropCredits({ tenancies = [], refreshKey }) {
  const [rows, setRows] = useState(null);
  const [off, setOff] = useState(false);
  const [since, setSince] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1, 1);
    return d.toISOString().slice(0, 10);
  });
  const [showDone, setShowDone] = useState(false);
  const [sort, setSort] = useState("date");
  const [notes, setNotes] = useState({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const sb = getBrowserClient();
    const { data, error } = await sb
      .from("payments")
      .select("id, tenancy_id, amount, method, received_on, period, reference, payprop_credit, payprop_credit_at, payprop_credit_note")
      .eq("status", "matched")
      .eq("kind", "rent")
      .in("method", OUTSIDE)
      .gte("received_on", since)
      .order("received_on", { ascending: false });
    if (error) {
      setOff(true);
      return setRows([]);
    }
    // Only tenants who are set up in PayProp (they have a PayProp letter, or the property is linked to PayProp).
    const ids = [...new Set((data || []).map((p) => p.tenancy_id))];
    const [{ data: letters }, { data: pp }] = await Promise.all([
      ids.length ? sb.from("payprop_letters").select("tenancy_id").in("tenancy_id", ids) : { data: [] },
      sb.from("payprop_properties").select("property_id").not("property_id", "is", null),
    ]);
    const onPP = new Set((letters || []).map((l) => l.tenancy_id));
    const ppProps = new Set((pp || []).map((p) => p.property_id));
    setRows({ list: data || [], onPP, ppProps });
  }, [since]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const byId = Object.fromEntries(tenancies.map((t) => [t.id, t]));
  const inPayProp = (p) => {
    const t = byId[p.tenancy_id];
    return Boolean(rows?.onPP?.has(p.tenancy_id) || t?.payprop_letter_path || (t?.unit?.property?.id && rows?.ppProps?.has(t.unit.property.id)));
  };

  async function mark(p, value) {
    setBusy(p.id);
    const { error } = await getBrowserClient()
      .from("payments")
      .update(
        value
          ? { payprop_credit: value, payprop_credit_at: new Date().toISOString(), payprop_credit_note: String(notes[p.id] || "").trim() || null }
          : { payprop_credit: null, payprop_credit_at: null, payprop_credit_note: null }
      )
      .eq("id", p.id);
    setBusy("");
    if (error) return setMsg("That didn't save. Try again.");
    setMsg("");
    load();
  }

  const nameOf = (p) => (byId[p.tenancy_id] ? primaryTenant(byId[p.tenancy_id]) : "");
  const placeOf = (p) => (byId[p.tenancy_id] ? tenancyAddress(byId[p.tenancy_id]) : "");
  const cmp = {
    date: (a, b) => String(b.received_on).localeCompare(String(a.received_on)),
    name: (a, b) => nameOf(a).localeCompare(nameOf(b)) || String(b.received_on).localeCompare(String(a.received_on)),
    property: (a, b) =>
      placeOf(a).localeCompare(placeOf(b), "en", { numeric: true }) || String(b.received_on).localeCompare(String(a.received_on)),
  }[sort];
  const list = (rows?.list || []).filter(inPayProp).sort(cmp);
  const todo = list.filter((p) => !p.payprop_credit);
  const done = list.filter((p) => p.payprop_credit);
  const total = todo.reduce((n, p) => n + Number(p.amount || 0), 0);

  return (
    <section className="boxed stack" aria-labelledby="sec-ppcredit">
      <h2 id="sec-ppcredit" className="sec-title">
        PayProp Credit Notes
      </h2>
      <p className="small" style={{ margin: 0 }}>
        Rent paid outside PayProp (e-Transfer, cash, direct deposit) by tenants who are set up in PayProp. PayProp still shows it as owing until you
        issue a credit note there. Once you have, tick it off here.
      </p>
      {off ? <div className="warnbox">Run migration 0116 to track PayProp credit notes.</div> : null}
      <div className="req-actions" style={{ flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <p style={{ margin: 0 }}>
          <b>
            {todo.length} to do{todo.length ? ` (${money(total)})` : ""}
          </b>{" "}
          · {done.length} done
        </p>
        <div className="seg" role="group" aria-label="Sort by">
          {[
            ["date", "By Date"],
            ["name", "By Name"],
            ["property", "By Property"],
          ].map(([k, l]) => (
            <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}>
              {l}
            </button>
          ))}
        </div>
        <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Paid since
          <input type="date" value={since} onChange={(e) => e.target.value && setSince(e.target.value)} />
        </label>
      </div>
      {rows === null ? (
        <p className="small">Loading…</p>
      ) : !todo.length ? (
        <p className="small">Nothing to credit in PayProp for payments since {shortDate(since)}.</p>
      ) : (
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Paid</th>
                <th scope="col">Tenant</th>
                <th scope="col">Unit</th>
                <th scope="col">For</th>
                <th scope="col" className="r">
                  Amount
                </th>
                <th scope="col">PayProp</th>
              </tr>
            </thead>
            <tbody>
              {todo.map((p) => {
                const t = byId[p.tenancy_id];
                return (
                  <tr key={p.id}>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {shortDate(p.received_on)}
                      <span className="small sub-line">{METHOD[p.method] || p.method}</span>
                    </td>
                    <td className="addr">{t ? primaryTenant(t) : "—"}</td>
                    <td>{t?.unit ? <Link href={`/admin/units/${t.unit.id}`}>{tenancyAddress(t)}</Link> : "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{p.period ? monthLabel(p.period) : "—"}</td>
                    <td className="r num">{money(p.amount)}</td>
                    <td>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                        <input
                          aria-label="PayProp credit note reference (optional)"
                          placeholder="Ref (optional)"
                          value={notes[p.id] || ""}
                          onChange={(e) => setNotes((n) => ({ ...n, [p.id]: e.target.value }))}
                          style={{ width: 120 }}
                        />
                        <button type="button" className="btn primary sm" style={{ whiteSpace: "nowrap" }} onClick={() => mark(p, "done")} disabled={busy === p.id || off}>
                          Credit Note Done
                        </button>
                        <button type="button" className="link-btn small" onClick={() => mark(p, "not_needed")} disabled={busy === p.id || off}>
                          Not Needed
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {done.length ? (
        <details open={showDone} onToggle={(e) => setShowDone(e.currentTarget.open)}>
          <summary className="small">Done ({done.length})</summary>
          <ul className="small">
            {done.map((p) => {
              const t = byId[p.tenancy_id];
              return (
                <li key={p.id}>
                  {shortDate(p.received_on)} · {t ? `${primaryTenant(t)}, ${tenancyAddress(t)}` : "—"} · {money(p.amount)} ·{" "}
                  {p.payprop_credit === "done" ? "credit note done" : "not needed"} {p.payprop_credit_at ? shortDate(String(p.payprop_credit_at).slice(0, 10)) : ""}
                  {p.payprop_credit_note ? ` (${p.payprop_credit_note})` : ""}{" "}
                  <button type="button" className="link-btn small" onClick={() => mark(p, null)} disabled={busy === p.id}>
                    Undo
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {msg ? <span className="small err">{msg}</span> : null}
    </section>
  );
}
