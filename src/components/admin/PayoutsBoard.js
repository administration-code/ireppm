"use client";

import PayoutReminders from "./PayoutReminders";
import { HoldsBanner } from "./RentHolds";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { cents, monthLabel, thisMonth } from "@/lib/rent";
import { addMoney, signedMoney, sumBy, toPayLabel } from "@/lib/payouts";
import { RentHead } from "./RentNav";

async function loadPayouts(month) {
  const sb = getBrowserClient();
  const period = `${month}-01`;
  const gen = await sb.rpc("generate_rent_charges", { p_month: period });
  const [totals, properties, ppFees] = await Promise.all([
    sb.from("owner_statement_totals").select("*").eq("period", period),
    sb.from("properties").select("id, address, city, archived, owner:owners(id, name)"),
    sb.from("payprop_fees_by_month").select("property_id, payprop_fee").eq("period", period),
  ]);
  const byId = new Map((properties.data || []).map((p) => [p.id, p]));
  const ppBy = new Map((ppFees.data || []).map((f) => [f.property_id, Number(f.payprop_fee) || 0]));
  const rows = (totals.data || [])
    .map((t) => {
      // Marked on the statement as paid via PayProp (0107) wins; otherwise what the PayProp import shows.
      const marked = Number(t.fee_payprop || 0);
      return { ...t, property: byId.get(t.property_id), payprop_marked: marked > 0, payprop_fee: marked > 0 ? marked : ppBy.get(t.property_id) || 0 };
    })
    // Archived properties (and archived landlords' properties) aren't listed.
    .filter((r) => !r.property?.archived)
    .sort((a, b) => String(a.property?.address).localeCompare(String(b.property?.address)));
  const failed = gen.error || totals.error || properties.error;
  return { rows, error: failed ? "Some figures couldn't load. Refresh the page to try again." : "" };
}

// A payout was recorded and nothing more is owed to the owner this month.
const paidUp = (row) => cents(row.paid_out) > 0 && cents(row.to_pay) <= 0;

// All of the month's rent is in (on time or late).
const fullRent = (row) => cents(row.rent_expected) > 0 && cents(row.rent_outstanding) <= 0;

function rentBadge(row) {
  if (row.full_by_7th) return <span className="pill cs-full">Full by the 7th</span>;
  if (cents(row.rent_expected) <= 0) return <span className="pill opt">No rent due</span>;
  if (fullRent(row)) return <span className="pill cs-full">Paid in full</span>;
  return <span className="pill cs-partial">Waiting on rent</span>;
}

// The fee PayProp already took for this property and month (from the PayProp imports), and what that means.
function payPropNote(row) {
  const fee = row.fee_billed_separately ? 0 : addMoney(row.mgmt_fee, row.mgmt_fee_hst);
  const pp = Number(row.payprop_fee || 0);
  if (!pp) return null;
  if (cents(pp) > cents(fee) + 1)
    return { bad: true, text: `PayProp took ${money(pp)}, more than this month's fee (${money(fee)}). An older fee may have been collected again: check PayProp and refund the landlord the difference.` };
  if (cents(row.to_pay) > 0 && Math.abs(cents(row.to_pay) - cents(pp)) <= 1 && cents(row.paid_out) > 0)
    return { bad: true, text: `PayProp took the ${money(pp)} fee and an e-Transfer payout seems to have taken it too. The ${money(pp)} left to pay is that fee going back to the landlord.` };
  if (!row.payprop_marked)
    return { bad: true, text: `The PayProp import shows ${money(pp)} of the fee taken, but it isn't marked on the statement yet. Open the statement and mark it Paid via PayProp so it isn't deducted again from the e-Transfer payout.` };
  return { bad: false, text: `${money(pp)} of the fee was paid via PayProp. It isn't deducted again from the e-Transfer payout; "Left to pay" already accounts for it.` };
}

function FeeCell({ row }) {
  if (row.fee_billed_separately) return <span className="small">Paid separately</span>;
  const note = payPropNote(row);
  return (
    <span className="num">
      {signedMoney(-addMoney(row.mgmt_fee, row.mgmt_fee_hst))}
      {note ? (
        <span className={`small${note.bad ? " is-late" : ""}`} style={{ display: "block", whiteSpace: "normal", maxWidth: 260 }} title={note.text}>
          {note.bad ? "⚠ " : ""}
          {row.payprop_marked ? "Paid via PayProp" : "PayProp import"}: {money(row.payprop_fee)}
        </span>
      ) : null}
    </span>
  );
}

function ToPay({ value }) {
  const { text, cls } = toPayLabel(value);
  return <span className={`num ${cls}`}>{text}</span>;
}

export default function PayoutsBoard({ initialMonth }) {
  const [month, setMonth] = useState(() => initialMonth || thisMonth());
  const [onlyToSend, setOnlyToSend] = useState(false);
  const [onlyFull, setOnlyFull] = useState(false);
  const [showPaid, setShowPaid] = useState(false);
  const [state, setState] = useState({ loading: true, rows: [], error: "" });

  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return undefined;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    loadPayouts(month).then(
      (data) => alive && setState({ loading: false, ...data }),
      () => alive && setState({ loading: false, rows: [], error: "We couldn't load payouts. Refresh the page to try again." })
    );
    return () => {
      alive = false;
    };
  }, [month]);

  const { loading, rows, error } = state;
  // Totals cover the whole month; properties already paid out drop off the table unless shown.
  const shown = useMemo(
    () => rows.filter((r) => (!onlyToSend || cents(r.to_pay) > 0) && (!onlyFull || fullRent(r))),
    [rows, onlyToSend, onlyFull]
  );
  const paidCount = shown.filter(paidUp).length;
  const visible = showPaid ? shown : shown.filter((r) => !paidUp(r));

  const totals = useMemo(
    () => ({
      expected: sumBy(shown, "rent_expected"),
      collected: sumBy(shown, "rent_collected"),
      lmr: sumBy(shown, "last_month_forwarded"),
      fee: -addMoney(
        ...shown.filter((r) => !r.fee_billed_separately).flatMap((r) => [r.mgmt_fee, r.mgmt_fee_hst])
      ),
      workOrders: -sumBy(shown, "work_orders"),
      items: sumBy(shown, "items_total"),
      net: sumBy(shown, "net_due"),
      paidOut: sumBy(shown, "paid_out"),
      toPay: sumBy(shown, "to_pay"),
      payPropFees: sumBy(shown.filter((r) => !r.fee_billed_separately), "payprop_fee"),
    }),
    [shown]
  );

  return (
    <div className="stack" style={{ gap: 24 }}>
      <RentHead
        title="Landlord Payouts"
        intro="What each owner is owed for the month after fees, work orders and statement items, and what's been sent."
      >
        <Link className="btn ghost sm" href="/admin/rent">
          Rent Collection
        </Link>
      </RentHead>

      <PayoutReminders />
      <HoldsBanner />

      <div className="filters">
        <div className="field" style={{ flex: "0 1 220px" }}>
          <label htmlFor="payout-month">Month</label>
          <input id="payout-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <label className="check" style={{ flex: "1 1 240px", alignSelf: "center" }}>
          <input type="checkbox" checked={onlyToSend} onChange={(e) => setOnlyToSend(e.target.checked)} />
          Only properties with money to send
        </label>
        <label className="check" style={{ flex: "1 1 240px", alignSelf: "center" }}>
          <input type="checkbox" checked={onlyFull} onChange={(e) => setOnlyFull(e.target.checked)} />
          Only properties with full rent received
        </label>
        <label className="check" style={{ flex: "1 1 240px", alignSelf: "center" }}>
          <input type="checkbox" checked={showPaid} onChange={(e) => setShowPaid(e.target.checked)} />
          Show properties already paid out{paidCount ? ` (${paidCount})` : ""}
        </label>
      </div>

      {error ? <div className="warnbox">{error}</div> : null}

      <div className="rent-stats" aria-live="polite">
        {[
          ["Collected", money(totals.collected)],
          ["Net due to owners", money(totals.net)],
          ["Paid out", money(totals.paidOut)],
          ["Left to pay", toPayLabel(totals.toPay).text],
          ["IRep fees taken by PayProp", money(totals.payPropFees)],
          ["IRep fees to move from trust", money(Math.max(0, -totals.fee - totals.payPropFees))],
        ].map(([label, value]) => (
          <div key={label} className="stat">
            <span className="stat-label">{label}</span>
            <span className={`stat-value num${label === "Left to pay" && cents(totals.toPay) > 0 ? " is-late" : ""}`}>
              {loading ? "…" : value}
            </span>
          </div>
        ))}
      </div>

      <section className="boxed stack" aria-labelledby="sec-payouts">
        <h2 id="sec-payouts" className="sec-title">
          {monthLabel(`${month}-01`)} statements
        </h2>
        {loading ? (
          <p className="small">Loading statements…</p>
        ) : !visible.length ? (
          <p className="small">
            {paidCount
              ? `Every owner here has been paid for this month (${paidCount}). Tick “Show properties already paid out” to see them.`
              : onlyToSend && rows.length
                ? "Every owner is paid up for this month."
                : "No statements for this month yet."}
          </p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table rent-table payouts-table">
              <thead>
                <tr>
                  <th scope="col">Property</th>
                  <th scope="col">Owner</th>
                  <th scope="col" className="r">Expected</th>
                  <th scope="col" className="r">Collected</th>
                  <th scope="col">Rent</th>
                  <th scope="col" className="r">Last month&apos;s rent</th>
                  <th scope="col" className="r">Mgmt fee + HST</th>
                  <th scope="col" className="r">Work orders</th>
                  <th scope="col" className="r">Fees, expenses &amp; adjustments</th>
                  <th scope="col" className="r">Net due</th>
                  <th scope="col" className="r">Paid out</th>
                  <th scope="col" className="r">To pay</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.property_id}>
                    <td className="addr">
                      <Link href={`/admin/payouts/${r.property_id}/${month}`}>
                        {r.property?.address || "Unknown property"}
                      </Link>
                      {paidUp(r) ? <span className="pill cs-full inline-pill">Paid out</span> : null}
                    </td>
                    <td>{r.property?.owner?.name || "—"}</td>
                    <td className="r num">{money(r.rent_expected)}</td>
                    <td className="r num">{money(r.rent_collected)}</td>
                    <td>{rentBadge(r)}</td>
                    <td className="r num">{money(r.last_month_forwarded)}</td>
                    <td className="r">
                      <FeeCell row={r} />
                    </td>
                    <td className="r num">{signedMoney(-Number(r.work_orders || 0))}</td>
                    <td className="r num">{signedMoney(r.items_total)}</td>
                    <td className="r num">{money(r.net_due)}</td>
                    <td className="r num">{money(r.paid_out)}</td>
                    <td className="r">
                      <ToPay value={r.to_pay} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="totals-row">
                  <th scope="row" colSpan={2}>
                    {visible.length === shown.length
                      ? `Total (${shown.length} ${shown.length === 1 ? "property" : "properties"})`
                      : `Month total, all ${shown.length} properties (incl. ${paidCount} paid out)`}
                  </th>
                  <td className="r num">{money(totals.expected)}</td>
                  <td className="r num">{money(totals.collected)}</td>
                  <td />
                  <td className="r num">{money(totals.lmr)}</td>
                  <td className="r num">{signedMoney(totals.fee)}</td>
                  <td className="r num">{signedMoney(totals.workOrders)}</td>
                  <td className="r num">{signedMoney(totals.items)}</td>
                  <td className="r num">{money(totals.net)}</td>
                  <td className="r num">{money(totals.paidOut)}</td>
                  <td className="r">
                    <ToPay value={totals.toPay} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
