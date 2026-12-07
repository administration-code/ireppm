"use client";

import { useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { primaryTenant, shortDate } from "@/lib/rent";
import { leasingFee } from "@/lib/payouts";

export const NO_FEE_REASONS = { roommate: "Roommate replacement", found_by_others: "Tenant found by others", waived: "Fee waived", deleted: "Fee deleted, not to be re-added" };

export default function LeasingFeeHelper({ propertyId, period, tenancies, rates, onSaved }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function add(tenancy, rateKey) {
    const { fee, total } = leasingFee(tenancy.rent, rates[rateKey], rates.hst);
    setBusy(`${tenancy.id}-${rateKey}`);
    setError("");
    const { data, error: err } = await getBrowserClient()
      .from("statement_items")
      .insert({
        property_id: propertyId,
        period: `${period}-01`,
        kind: "leasing_fee",
        tenancy_id: tenancy.id,
        description: `Leasing fee: ${primaryTenant(tenancy)}, ${tenancy.unit?.label || "unit"} (${money(fee)} + HST)`,
        amount: -total,
      })
      .select("id");
    setBusy("");
    if (err || !data?.length) return setError("The leasing fee didn't save. Try again.");
    // Charging a fee by hand overrides an earlier "no leasing fee".
    if (tenancy.no_leasing_fee) await getBrowserClient().from("tenancies").update({ no_leasing_fee: null }).eq("id", tenancy.id);
    onSaved();
  }

  async function noFee(tenancy, reason) {
    setBusy(`${tenancy.id}-none`);
    setError("");
    const { error: err } = await getBrowserClient().from("tenancies").update({ no_leasing_fee: reason || null }).eq("id", tenancy.id);
    setBusy("");
    if (err) return setError(/no_leasing_fee/.test(err.message) ? "Run migration 0125 first." : "That didn't save. Try again.");
    onSaved();
  }

  if (!tenancies.length) {
    return <p className="small">No new tenancies this month need a leasing fee.</p>;
  }

  return (
    <div className="stack">
      <ul className="lease-fee-list">
        {tenancies.map((t) => {
          const standard = leasingFee(t.rent, rates.leasing_standard, rates.hst);
          const mls = leasingFee(t.rent, rates.leasing_mls, rates.hst);
          const noRent = !(Number(t.rent) > 0);
          return (
            <li key={t.id}>
              <div>
                <b>{primaryTenant(t)}</b>, {t.unit?.label || "unit"}
                <span className="small sub-line">
                  Starts {shortDate(t.start_date)} · rent {noRent ? "not set" : money(t.rent)}
                  {t.no_leasing_fee ? ` · No leasing fee: ${NO_FEE_REASONS[t.no_leasing_fee] || t.no_leasing_fee}` : ""}
                </span>
              </div>
              <div className="req-actions">
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={noRent || Boolean(busy)}
                  onClick={() => add(t, "leasing_standard")}
                >
                  {busy === `${t.id}-leasing_standard` ? "Adding…" : `Add standard leasing fee (${money(standard.total)})`}
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={noRent || Boolean(busy)}
                  onClick={() => add(t, "leasing_mls")}
                >
                  {busy === `${t.id}-leasing_mls` ? "Adding…" : `Add MLS leasing fee (${money(mls.total)})`}
                </button>
                <select
                  aria-label="No leasing fee"
                  className="small"
                  value={t.no_leasing_fee || ""}
                  disabled={Boolean(busy)}
                  onChange={(e) => noFee(t, e.target.value)}
                >
                  <option value="">{t.no_leasing_fee ? "Charge a leasing fee" : "No leasing fee…"}</option>
                  {Object.entries(NO_FEE_REASONS).map(([k, v]) => (
                    <option key={k} value={k}>
                      No fee: {v}
                    </option>
                  ))}
                </select>
              </div>
            </li>
          );
        })}
      </ul>
      {error ? (
        <div className="warnbox" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
