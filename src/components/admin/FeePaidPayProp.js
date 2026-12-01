"use client";

import { useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { cents, monthLabel, shortDate, todayISO } from "@/lib/rent";
import { nextPeriodStart } from "@/lib/payouts";

const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};

// Mark this month's management fee (with HST) as taken by PayProp, in full or in part.
// The fee stays on the statement; the part PayProp took isn't deducted again from e-Transfer payouts.
export default function FeePaidPayProp({ propertyId, period, feeTotal, record, ready, importedFee, hasPayPropPayout = false, onSaved }) {
  const full = cents(feeTotal) / 100;
  const [f, setF] = useState(() =>
    record
      ? { mode: cents(record.amount) >= cents(full) ? "full" : "partial", amount: String(record.amount), paid_on: record.paid_on, reference: record.reference || "" }
      : { mode: "full", amount: "", paid_on: todayISO(), reference: "" }
  );
  const [editing, setEditing] = useState(!record);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const start = `${period}-01`;
  const end = addDays(nextPeriodStart(period), -1);
  const amount = f.mode === "full" ? full : Number(f.amount);
  const offMonth = f.paid_on && (f.paid_on < addDays(start, -7) || f.paid_on > end);

  if (!ready) return <div className="warnbox">Run migration 0107 to mark the management fee as paid via PayProp.</div>;
  if (!(full > 0)) return <p className="small">No management fee on this statement, so there&apos;s nothing to mark.</p>;

  async function save(e) {
    e.preventDefault();
    if (!(amount > 0)) return setMsg("Enter the amount PayProp took.");
    if (cents(amount) > cents(full)) return setMsg(`That's more than this month's fee and HST (${money(full)}).`);
    if (!f.paid_on) return setMsg("Enter the date PayProp took it.");
    setBusy(true);
    const row = { property_id: propertyId, period: start, amount, paid_on: f.paid_on, reference: f.reference.trim() || null };
    const { error } = await getBrowserClient().from("mgmt_fee_payprop").upsert(row, { onConflict: "property_id,period" });
    setBusy(false);
    if (error) return setMsg("That didn't save. Try again.");
    setMsg("");
    setEditing(false);
    onSaved?.();
  }

  async function clear() {
    if (!window.confirm("Remove the PayProp mark? The full fee will be deducted from e-Transfer payouts again.")) return;
    setBusy(true);
    const { error } = await getBrowserClient().from("mgmt_fee_payprop").delete().eq("id", record.id);
    setBusy(false);
    if (error) return setMsg("That didn't remove. Try again.");
    setF({ mode: "full", amount: "", paid_on: todayISO(), reference: "" });
    setEditing(true);
    onSaved?.();
  }

  if (record && !editing)
    return (
      <div className="stack" style={{ gap: 8 }}>
        <p style={{ margin: 0 }}>
          <b>{cents(record.amount) >= cents(full) ? "Paid in full" : "Partly paid"} via PayProp:</b> {money(record.amount)} of {money(full)} on{" "}
          {shortDate(record.paid_on)}
          {record.reference ? ` · Ref ${record.reference}` : ""}
        </p>
        <p className="small" style={{ margin: 0 }}>
          {hasPayPropPayout
            ? "The PayProp payout recorded below is already the owner's share after this fee, so Still to pay doesn't change."
            : cents(record.amount) >= cents(full)
              ? "The fee isn't deducted from e-Transfer payouts this month."
              : `Only the unpaid ${money((cents(full) - cents(record.amount)) / 100)} is deducted from e-Transfer payouts.`}
        </p>
        <div className="req-actions">
          <button type="button" className="btn ghost sm" onClick={() => setEditing(true)} disabled={busy}>
            Change
          </button>
          <button type="button" className="link-btn small danger" onClick={clear} disabled={busy}>
            Remove
          </button>
        </div>
        {msg ? <span className="small">{msg}</span> : null}
      </div>
    );

  return (
    <form className="stack" onSubmit={save} style={{ gap: 12 }}>
      <p className="small" style={{ margin: 0 }}>
        If PayProp took this month&apos;s fee in a payout run, mark it here. A fee PayProp takes in a payout run belongs to the month being paid out
        (the Dec 1 release covers December&apos;s fee), so mark it on that month&apos;s statement. This month&apos;s fee and HST: <b>{money(full)}</b>.
        {cents(importedFee) > 0 ? ` The PayProp import shows ${money(importedFee)} taken for ${monthLabel(start)}.` : ""}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="group" aria-label="How much">
        {[
          ["full", `Full Amount (${money(full)})`],
          ["partial", "Partial Amount"],
        ].map(([k, l]) => (
          <button key={k} type="button" aria-pressed={f.mode === k} className={`btn ${f.mode === k ? "primary" : "ghost"} sm`} onClick={() => setF((s) => ({ ...s, mode: k }))}>
            {f.mode === k ? "✓ " : ""}
            {l}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        {f.mode === "partial" ? (
          <label className="stack" style={{ gap: 4 }}>
            <span className="small">Amount PayProp took (with HST)</span>
            <input inputMode="decimal" value={f.amount} onChange={(e) => setF((s) => ({ ...s, amount: e.target.value }))} />
          </label>
        ) : null}
        <label className="stack" style={{ gap: 4 }}>
          <span className="small">Date paid</span>
          <input type="date" value={f.paid_on} onChange={(e) => setF((s) => ({ ...s, paid_on: e.target.value }))} />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span className="small">PayProp ref</span>
          <input value={f.reference} onChange={(e) => setF((s) => ({ ...s, reference: e.target.value }))} />
        </label>
      </div>
      {offMonth ? (
        <div className="warnbox">
          {shortDate(f.paid_on)} isn&apos;t in the {monthLabel(start)} payout run. Check this is the right month&apos;s statement: a fee belongs to the payout
          month PayProp was processing.
        </div>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          Mark Paid via PayProp
        </button>
        {record ? (
          <button type="button" className="link-btn small" onClick={() => setEditing(false)}>
            Cancel
          </button>
        ) : null}
        {msg ? <span className="small">{msg}</span> : null}
      </div>
    </form>
  );
}
