"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { STAFF_PAY_PEOPLE, shortDate, todayISO } from "@/lib/rent";

// Commissions & Loans: rent a staff member covered for a tenant out of their pay (payment method "Deducted
// from staff pay", 0126). Each one is taken off that person's next payout, then marked taken off here.
export default function StaffPayDeductions() {
  const [rows, setRows] = useState(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState("");
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await getBrowserClient()
      .from("staff_pay_deductions")
      .select("id, person, amount, note, deducted_on, created_at, payment:payments(received_on, tenancy_id, tenancy:tenancies(unit_id))")
      .order("created_at", { ascending: false })
      .limit(300);
    if (error) return setOff(true);
    setRows(data || []);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (off) return null;
  if (!rows) return <p className="small">Loading deductions…</p>;
  const pending = rows.filter((r) => !r.deducted_on);
  const shown = showAll ? rows : pending;
  const owedBy = Object.keys(STAFF_PAY_PEOPLE)
    .map((p) => [p, pending.filter((r) => r.person === p).reduce((s, r) => s + Number(r.amount), 0)])
    .filter(([, v]) => v > 0);

  async function mark(r, value) {
    setBusy(r.id);
    await getBrowserClient().from("staff_pay_deductions").update({ deducted_on: value }).eq("id", r.id);
    setBusy("");
    load();
  }

  return (
    <section className="boxed stack" aria-labelledby="sec-staff-pay">
      <div className="req-top">
        <h2 id="sec-staff-pay" className="sec-title" style={{ margin: 0 }}>
          Deductions From Pay
        </h2>
        <button type="button" className="link-btn small" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show only to take off" : "Show all"}
        </button>
      </div>
      <p className="small" style={{ margin: 0 }}>
        Rent a staff member covered for a tenant out of their pay (recorded with the method &ldquo;Deducted from staff pay&rdquo;). The rent counts as paid; take each amount off that person&apos;s next payout, then mark it taken off.
        {owedBy.length ? ` To take off: ${owedBy.map(([p, v]) => `${STAFF_PAY_PEOPLE[p]} ${money(v)}`).join(", ")}.` : " Nothing to take off right now."}
      </p>
      {shown.length ? (
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Staff</th>
                <th scope="col">For</th>
                <th scope="col">Rent received</th>
                <th scope="col" className="r">Amount</th>
                <th scope="col">Taken off pay</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td>{STAFF_PAY_PEOPLE[r.person] || r.person}</td>
                  <td className="small">
                    {r.payment?.tenancy?.unit_id ? <Link href={`/admin/units/${r.payment.tenancy.unit_id}`}>{r.note || "Rent"}</Link> : r.note || "Rent"}
                  </td>
                  <td>{shortDate(r.payment?.received_on)}</td>
                  <td className="r num">{money(r.amount)}</td>
                  <td>
                    {r.deducted_on ? (
                      <span className="small">
                        {shortDate(r.deducted_on)}{" "}
                        <button type="button" className="link-btn small" disabled={busy === r.id} onClick={() => mark(r, null)}>
                          Undo
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="btn ghost sm" disabled={busy === r.id} onClick={() => mark(r, todayISO())}>
                        Mark Taken Off
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
