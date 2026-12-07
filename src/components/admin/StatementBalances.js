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
// where things stand so far (this month, as of today). Same rent charges and payments as the Rent page;
// utilities in their own column.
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
    // Utilities (0124) are kept apart from rent, like the Rent page: their own column, paid by utility payments.
    sb.from("rent_charges").select("tenancy_id, period, amount, kind").in("tenancy_id", ids).lte("period", start).lt("period", asOf),
    sb.from("payments").select("tenancy_id, amount, received_on, period, kind").in("tenancy_id", ids).eq("status", "matched").in("kind", ["rent", "utility"]).lte("received_on", asOf),
    sb.from("notices").select("tenancy_id, served_on, status").eq("form", "N4").in("tenancy_id", ids).order("served_on", { ascending: false }),
  ]);
  const rows = live
    .map((t) => {
      const all = (charges || []).filter((x) => x.tenancy_id === t.id);
      const allPays = (pays || []).filter((x) => x.tenancy_id === t.id);
      const c = all.filter((x) => x.kind !== "utility" && x.kind !== "lmr_topup");
      const p = allPays.filter((x) => x.kind === "rent");
      const uc = all.filter((x) => x.kind === "utility");
      const utilities = Math.round((uc.reduce((s, x) => s + Number(x.amount || 0), 0) - allPays.filter((x) => x.kind === "utility").reduce((s, x) => s + Number(x.amount || 0), 0)) * 100) / 100;
      const charged = c.reduce((s, x) => s + Number(x.amount || 0), 0);
      const paid = p.reduce((s, x) => s + Number(x.amount || 0), 0);
      const monthDue = c.filter((x) => x.kind === "rent" && String(x.period).slice(0, 7) === period).reduce((s, x) => s + Number(x.amount || 0), 0);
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
        utilities,
        last,
        status: [n4 ? `N4 served ${shortDate(n4.served_on)}` : "", plan ? "Payment plan" : ""].filter(Boolean).join(" · "),
      };
    })
    .filter((r) => r.owing > 0.5 || r.utilities > 0.005)
    .sort((a, b) => b.owing - a.owing || b.utilities - a.utilities);
  // Utility bills' due dates, to say when a share isn't due yet.
  const { data: dues } = await sb.from("rent_charges").select("tenancy_id, due_on").eq("kind", "utility").in("tenancy_id", ids);
  const dueOf = {};
  for (const x of dues || []) if (x.due_on && (!dueOf[x.tenancy_id] || x.due_on < dueOf[x.tenancy_id])) dueOf[x.tenancy_id] = x.due_on;
  return { rows: rows.map((r) => ({ ...r, utilitiesDue: dueOf[r.id] || null })), asOf, current: today <= end };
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
  const total = d.rows.reduce((s, r) => s + Math.max(0, r.owing), 0);
  const utilTotal = d.rows.reduce((s, r) => s + Math.max(0, r.utilities), 0);
  const showUtil = d.rows.some((r) => r.utilities > 0.005);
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
                  <th scope="col" className="r">Total rent owing</th>
                  {showUtil ? <th scope="col" className="r">Utilities owing</th> : null}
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
                    <td className="r num">{r.owing > 0.5 ? money(r.owing) : r.owing < -0.005 ? `${money(-r.owing)} credit` : "—"}</td>
                    {showUtil ? (
                      <td className="r num">
                        {r.utilities > 0.005 ? money(r.utilities) : "—"}
                        {r.utilities > 0.005 && r.utilitiesDue && r.utilitiesDue >= d.asOf ? <span className="small sub-line">due {shortDate(r.utilitiesDue)}</span> : null}
                      </td>
                    ) : null}
                    <td>{r.last ? shortDate(r.last) : "—"}</td>
                    <td>{r.status || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small">
            {money(total)} rent owing in total{d.current ? " so far; this updates as payments come in" : ` at the end of ${monthLabel(period)}`}. Total rent owing includes earlier
            months.{showUtil ? ` Utilities (${money(utilTotal)}) are tenants' shares of utility bills, kept separate from rent.` : ""}
          </p>
        </>
      )}
    </section>
  );
}
