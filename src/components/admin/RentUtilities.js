"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { cents, primaryTenant, shortDate, tenancyAddress, todayISO } from "@/lib/rent";
import UtilityBillSplit from "./UtilityBillSplit";

// Rent page: tenants' shares of utility bills, kept apart from rent (migration 0124). Owing utilities
// aren't rent arrears; utility payments are passed to the landlord on the statement.
function statusOf(c, today) {
  if (cents(c.outstanding) <= 0) return ["Paid", "cs-full"];
  if (c.due_on && c.due_on < today) return ["Overdue", "cs-none"];
  if (cents(c.paid) > 0) return ["Partly paid", "cs-partial"];
  return [c.due_on ? `Due ${shortDate(c.due_on)}` : "Owing", "cs-late"];
}

export default function RentUtilities({ tenancies, refreshKey }) {
  const [bump, setBump] = useState(0);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState("owing");
  const [topups, setTopups] = useState([]);
  const today = todayISO();

  useEffect(() => {
    let alive = true;
    getBrowserClient()
      .from("utility_collection")
      .select("*")
      .order("due_on", { ascending: true, nullsFirst: false })
      .then(({ data, error: err }) => {
        if (!alive) return;
        if (err) setError(/utility_collection|does not exist/i.test(err.message) ? "Run migration 0124 to switch on utilities." : "Utilities couldn't load. Refresh to try again.");
        setRows(data || []);
      });
    // Last month's rent top-ups still owing (0125); nothing before it's run.
    getBrowserClient()
      .from("lmr_topup_collection")
      .select("*")
      .gt("outstanding", 0.005)
      .then(({ data, error: err }) => alive && setTopups(err ? [] : data || []));
    return () => {
      alive = false;
    };
  }, [refreshKey, bump]);

  const byTenancy = useMemo(() => new Map((tenancies || []).map((t) => [t.id, t])), [tenancies]);
  const list = useMemo(() => {
    const all = (rows || []).map((c) => ({ ...c, tenancy: byTenancy.get(c.tenancy_id) }));
    const shown = show === "owing" ? all.filter((c) => cents(c.outstanding) > 0) : all;
    return shown.sort(
      (a, b) =>
        String(a.tenancy ? tenancyAddress(a.tenancy) : "").localeCompare(String(b.tenancy ? tenancyAddress(b.tenancy) : "")) ||
        String(a.due_on || a.period).localeCompare(String(b.due_on || b.period))
    );
  }, [rows, byTenancy, show]);

  const totals = useMemo(() => {
    const all = rows || [];
    const sum = (k, f = () => true) => all.filter(f).reduce((s, c) => s + cents(c[k]), 0) / 100;
    return {
      billed: sum("amount"),
      paid: sum("paid"),
      owing: sum("outstanding"),
      overdue: sum("outstanding", (c) => c.due_on && c.due_on < today),
    };
  }, [rows, today]);


  return (
    <section className="boxed stack" aria-labelledby="sec-utilities">
      <div className="req-top">
        <h2 id="sec-utilities" className="sec-title" style={{ margin: 0 }}>
          {rows && !rows.length && topups.length ? "Last Month's Rent Top-Ups" : "Utilities"}
        </h2>
        <div className="seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={show === "owing"} onClick={() => setShow("owing")}>
            Owing
          </button>
          <button type="button" aria-pressed={show === "all"} onClick={() => setShow("all")}>
            All Bills
          </button>
        </div>
      </div>
      <p className="small" style={{ margin: 0 }}>
        Tenants&apos; shares of utility bills, kept separate from rent: owing utilities aren&apos;t rent arrears. Add a bill on the tenant&apos;s Rent Ledger (Add charge →
        Utilities). Record what they pay with <Link href="/admin/rent/new">Record a Payment</Link>, or when matching an e-Transfer, choose What it&apos;s for: Utilities.
        Utility payments are passed to the landlord on the owner statement.
      </p>
      <UtilityBillSplit tenancies={tenancies} onDone={() => setBump((n) => n + 1)} />
      {error ? <div className="warnbox">{error}</div> : null}
      {rows === null ? (
        <p className="small">Loading utilities…</p>
      ) : (
        <>
          <div className="rent-stats">
            {[
              ["Billed", totals.billed],
              ["Collected", totals.paid],
              ["Owing", totals.owing],
              ["Overdue", totals.overdue],
            ].map(([label, value]) => (
              <div key={label} className="stat">
                <span className="stat-label">{label}</span>
                <span className={`stat-value num${label === "Overdue" && value > 0 ? " is-late" : ""}`}>{money(value)}</span>
              </div>
            ))}
          </div>
          {!list.length ? (
            <p className="small">{show === "owing" ? "No utilities owing." : "No utility bills yet."}</p>
          ) : (
            <div className="table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Tenant</th>
                    <th scope="col">Rental unit</th>
                    <th scope="col">Bill</th>
                    <th scope="col" className="r">Share</th>
                    <th scope="col" className="r">Paid</th>
                    <th scope="col" className="r">Owing</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((c) => {
                    const [label, cls] = statusOf(c, today);
                    return (
                      <tr key={c.id} className={label === "Overdue" ? "late-row" : undefined}>
                        <td className="addr">{c.tenancy ? primaryTenant(c.tenancy) : "Unknown tenancy"}</td>
                        <td>
                          {c.tenancy?.unit ? <Link href={`/admin/units/${c.tenancy.unit.id}`}>{tenancyAddress(c.tenancy)}</Link> : "—"}
                        </td>
                        <td className="small">{c.description || "Utility bill"}</td>
                        <td className="r num">{money(c.amount)}</td>
                        <td className="r num">{money(c.paid)}</td>
                        <td className={`r num${cents(c.outstanding) > 0 ? " owing" : ""}`}>{money(c.outstanding)}</td>
                        <td>
                          <span className={`pill ${cls}`}>{label}</span>
                          {c.last_paid_on && cents(c.paid) > 0 ? <span className="small sub-line">Last paid {shortDate(c.last_paid_on)}</span> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {topups.length ? (
        <div className="stack" style={{ gap: 6 }}>
          <h3 className="sub-title" style={{ margin: 0 }}>
            Last Month&apos;s Rent Top-Ups Owing
          </h3>
          <p className="small" style={{ margin: 0 }}>
            Not rent, so not arrears and never on an N4. Record the tenant&apos;s payment as &ldquo;Last month&apos;s rent deposit&rdquo; and it clears here.
          </p>
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Tenant</th>
                  <th scope="col">Rental unit</th>
                  <th scope="col">Top-up</th>
                  <th scope="col" className="r">Amount</th>
                  <th scope="col" className="r">Paid</th>
                  <th scope="col" className="r">Owing</th>
                </tr>
              </thead>
              <tbody>
                {topups.map((c) => {
                  const t = byTenancy.get(c.tenancy_id);
                  return (
                    <tr key={c.id}>
                      <td className="addr">{t ? primaryTenant(t) : "Unknown tenancy"}</td>
                      <td>{t?.unit ? <Link href={`/admin/units/${t.unit.id}`}>{tenancyAddress(t)}</Link> : "—"}</td>
                      <td className="small">{c.description || "Last month's rent top-up"}</td>
                      <td className="r num">{money(c.amount)}</td>
                      <td className="r num">{money(c.paid)}</td>
                      <td className="r num owing">{money(c.outstanding)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
