"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { monthLabel, primaryTenant, shortDate } from "@/lib/rent";

const torontoToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const monthEnd = (start) => {
  const d = new Date(`${start}T12:00:00`);
  d.setMonth(d.getMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
};

// Tenant balances on the owner statement: who owed rent at the end of the month (a past month), or
// where things stand so far (this month, as of today). Same rent charges and payments as the Rent page.
async function loadBalances(propertyId, period) {
  const sb = getBrowserClient();
  const start = `${period}-01`;
  const end = monthEnd(start);
  const today = torontoToday();
  const asOf = today < end ? today : end;
  const { data: tens } = await sb
    .from("tenancies")
    .select("id, status, start_date, move_out_date, collects_rent, notes, unit:units!inner(label, property_id), tenancy_tenants(full_name, is_primary, created_at)")
    .eq("unit.property_id", propertyId)
    .lte("start_date", end);
  const live = (tens || []).filter((t) => t.collects_rent !== false && (!t.move_out_date || t.move_out_date >= start || t.status !== "ended"));
  const ids = live.map((t) => t.id);
  if (!ids.length) return { rows: [], asOf, current: today <= end };
  const [{ data: charges }, { data: pays }, { data: n4s }] = await Promise.all([
    // Rent due on the 1st isn't arrears until the 2nd: only charges due before the as-of date.
    sb.from("rent_charges").select("tenancy_id, period, amount").in("tenancy_id", ids).lte("period", start).lt("period", asOf),
    sb.from("payments").select("tenancy_id, amount, received_on, period").in("tenancy_id", ids).eq("status", "matched").eq("kind", "rent").lte("received_on", asOf),
    sb.from("notices").select("tenancy_id, served_on, status").eq("form", "N4").in("tenancy_id", ids).order("served_on", { ascending: false }),
  ]);
  const rows = live
    .map((t) => {
      const c = (charges || []).filter((x) => x.tenancy_id === t.id);
      const p = (pays || []).filter((x) => x.tenancy_id === t.id);
      const charged = c.reduce((s, x) => s + Number(x.amount || 0), 0);
      const paid = p.reduce((s, x) => s + Number(x.amount || 0), 0);
      const monthDue = c.filter((x) => String(x.period).slice(0, 7) === period).reduce((s, x) => s + Number(x.amount || 0), 0);
      const monthPaid = p.filter((x) => String(x.period || "").slice(0, 7) === period).reduce((s, x) => s + Number(x.amount || 0), 0);
      const last = p.map((x) => x.received_on).sort().pop() || null;
      const n4 = (n4s || []).find((n) => n.tenancy_id === t.id && n.status === "served");
      const plan = /payment plan/i.test(t.notes || "");
      return {
        id: t.id,
        unit: t.unit?.label || "",
        tenant: primaryTenant(t),
        owing: Math.round((charged - paid) * 100) / 100,
        monthOwing: Math.max(0, Math.round((monthDue - monthPaid) * 100) / 100),
        last,
        status: [n4 ? `N4 served ${shortDate(n4.served_on)}` : "", plan ? "Payment plan" : ""].filter(Boolean).join(" · "),
      };
    })
    .filter((r) => r.owing > 0.5)
    .sort((a, b) => b.owing - a.owing);
  return { rows, asOf, current: today <= end };
}

export default function StatementBalances({ propertyId, period }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    let alive = true;
    loadBalances(propertyId, period).then(
      (x) => alive && setD(x),
      () => alive && setD({ rows: [], error: true })
    );
    return () => {
      alive = false;
    };
  }, [propertyId, period]);
  if (!d) return null;
  const total = d.rows.reduce((s, r) => s + r.owing, 0);
  return (
    <section className="stmt-section" aria-labelledby="stmt-arrears">
      <h2 id="stmt-arrears">{d.current ? `Tenant Balances So Far (as of ${shortDate(d.asOf)})` : `Tenant Balances at the End of ${monthLabel(period)}`}</h2>
      {d.error ? (
        <p className="small">Balances couldn&apos;t load. Refresh to try again.</p>
      ) : !d.rows.length ? (
        <p className="small">{d.current ? "Every tenant is paid up so far this month." : `Every tenant was paid up at the end of ${monthLabel(period)}.`}</p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="receipt-table">
              <thead>
                <tr>
                  <th scope="col">Unit</th>
                  <th scope="col">Tenant</th>
                  <th scope="col" className="r">{monthLabel(period)} rent owing</th>
                  <th scope="col" className="r">Total owing</th>
                  <th scope="col">Last paid</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.unit || "—"}</td>
                    <td>{r.tenant || "—"}</td>
                    <td className="r num">{r.monthOwing > 0.5 ? money(r.monthOwing) : "—"}</td>
                    <td className="r num">{money(r.owing)}</td>
                    <td>{r.last ? shortDate(r.last) : "—"}</td>
                    <td>{r.status || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small">
            {money(total)} owing in total{d.current ? " so far; this updates as payments come in" : ` at the end of ${monthLabel(period)}`}. Total owing includes earlier
            months.
          </p>
        </>
      )}
    </section>
  );
}
