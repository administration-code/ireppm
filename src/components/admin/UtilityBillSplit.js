"use client";

import { useMemo, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { CURRENT_STATUSES, primaryTenant, thisMonth } from "@/lib/rent";
import { emailUtilityShare } from "@/lib/utility-notice";

const cents = (v) => Math.round(Number(v || 0) * 100);

// Rent page: one utility bill split across the tenancies at a property, by shares (e.g. one per tenant).
// Adds a Utilities charge to each tenancy, and can email each tenancy their share, amount and due date.
export default function UtilityBillSplit({ tenancies, onDone }) {
  const [open, setOpen] = useState(false);
  const [propertyId, setPropertyId] = useState("");
  const [f, setF] = useState({ bill: "", total: "", due_on: "", month: thisMonth(), notify: true });
  const [shares, setShares] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState({ ok: false, text: "" });

  const props = useMemo(() => {
    const m = new Map();
    for (const t of tenancies || []) if (CURRENT_STATUSES.includes(t.status) && t.collects_rent !== false && t.unit?.property) m.set(t.unit.property.id, t.unit.property.address);
    return [...m].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  }, [tenancies]);
  const here = useMemo(
    () =>
      (tenancies || [])
        .filter((t) => CURRENT_STATUSES.includes(t.status) && t.collects_rent !== false && t.unit?.property?.id === propertyId)
        .sort((a, b) => String(a.unit?.label).localeCompare(String(b.unit?.label), "en", { numeric: true })),
    [tenancies, propertyId]
  );
  const shareOf = (t) => (shares[t.id] ?? Math.max(1, (t.tenancy_tenants || []).length));
  const totalShares = here.reduce((s, t) => s + Number(shareOf(t) || 0), 0);
  // Amounts in cents; any rounding cent goes to the last tenancy with a share.
  const amounts = useMemo(() => {
    const out = {};
    const total = cents(f.total);
    if (!total || !totalShares) return out;
    let given = 0;
    const withShares = here.filter((t) => Number(shareOf(t)) > 0);
    withShares.forEach((t, i) => {
      const a = i === withShares.length - 1 ? total - given : Math.round((total * Number(shareOf(t))) / totalShares);
      out[t.id] = a;
      given += a;
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.total, here, shares, totalShares]);

  async function save(e) {
    e.preventDefault();
    setMsg({ ok: false, text: "" });
    if (!propertyId) return setMsg({ ok: false, text: "Choose the property." });
    if (!f.bill.trim()) return setMsg({ ok: false, text: "Name the bill, e.g. Enbridge gas (Nov 1–30)." });
    if (!(cents(f.total) > 0)) return setMsg({ ok: false, text: "Enter the bill total." });
    if (!totalShares) return setMsg({ ok: false, text: "Give at least one tenancy a share." });
    if (!f.due_on) return setMsg({ ok: false, text: "Choose the due date." });
    setBusy(true);
    const sb = getBrowserClient();
    const rows = here
      .filter((t) => amounts[t.id] > 0)
      .map((t) => ({
        tenancy_id: t.id,
        period: `${f.month}-01`,
        kind: "utility",
        due_on: f.due_on,
        amount: amounts[t.id] / 100,
        description: `${f.bill.trim()}, ${shareOf(t)} of ${totalShares} share${totalShares === 1 ? "" : "s"} (${primaryTenant(t)}). Due ${new Date(`${f.due_on}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}.`,
      }));
    const { data, error } = await sb.from("rent_charges").insert(rows).select("id, tenancy_id, amount");
    if (error) {
      setBusy(false);
      return setMsg({ ok: false, text: error.message });
    }
    const failed = [];
    if (f.notify) {
      for (const c of data || []) {
        const problem = await emailUtilityShare({ tenancyId: c.tenancy_id, chargeId: c.id, bill: f.bill.trim(), amount: Number(c.amount), dueOn: f.due_on });
        if (problem) failed.push(`${primaryTenant(here.find((t) => t.id === c.tenancy_id) || {})}: ${problem}`);
      }
    }
    setBusy(false);
    setMsg({
      ok: !failed.length,
      text: `Added ${rows.length} utility charge${rows.length === 1 ? "" : "s"}${f.notify ? `, emailed ${rows.length - failed.length}` : ""}.${failed.length ? ` Not emailed: ${failed.join("; ")}` : ""}`,
    });
    setF({ bill: "", total: "", due_on: "", month: thisMonth(), notify: true });
    setShares({});
    setOpen(false);
    onDone?.();
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      {msg.text && !open ? <div className={msg.ok ? "okbox" : "warnbox"}>{msg.text}</div> : null}
      {!open ? (
        <div>
          <button type="button" className="btn ghost sm" onClick={() => (setMsg({ ok: false, text: "" }), setOpen(true))}>
            Split a Utility Bill
          </button>
        </div>
      ) : (
        <form className="boxed stack" style={{ gap: 12 }} onSubmit={save} noValidate>
          <b>Split a Utility Bill</b>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="ub-prop">Property</label>
              <select id="ub-prop" value={propertyId} onChange={(e) => (setPropertyId(e.target.value), setShares({}))}>
                <option value="">Choose…</option>
                {props.map(([id, a]) => (
                  <option key={id} value={id}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ub-bill">Bill</label>
              <input id="ub-bill" value={f.bill} onChange={(e) => setF((s) => ({ ...s, bill: e.target.value }))} placeholder="Enbridge gas (Nov 1–30)" />
            </div>
            <div className="field">
              <label htmlFor="ub-total">Bill total</label>
              <input id="ub-total" inputMode="decimal" value={f.total} onChange={(e) => setF((s) => ({ ...s, total: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="ub-due">Due date</label>
              <input id="ub-due" type="date" value={f.due_on} onChange={(e) => setF((s) => ({ ...s, due_on: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="ub-month">Ledger month</label>
              <input id="ub-month" type="month" value={f.month} onChange={(e) => setF((s) => ({ ...s, month: e.target.value }))} />
            </div>
          </div>
          {propertyId ? (
            here.length ? (
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">Tenancy</th>
                      <th scope="col">Shares</th>
                      <th scope="col" className="r">Their share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {here.map((t) => (
                      <tr key={t.id}>
                        <td>
                          {t.unit?.label} · {primaryTenant(t)}
                          <span className="small sub-line">{(t.tenancy_tenants || []).length} on the lease</span>
                        </td>
                        <td>
                          <input
                            aria-label={`Shares for ${t.unit?.label}`}
                            inputMode="numeric"
                            style={{ width: 70 }}
                            value={shareOf(t)}
                            onChange={(e) => setShares((m) => ({ ...m, [t.id]: e.target.value.replace(/[^\d]/g, "") }))}
                          />
                        </td>
                        <td className="r num">{amounts[t.id] ? money(amounts[t.id] / 100) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="small">No current tenancies at this property.</p>
            )
          ) : null}
          <p className="small" style={{ margin: 0 }}>
            Shares start at one per tenant on the lease; set 0 for a tenancy that isn&apos;t on this bill.
          </p>
          <label className="consent">
            <input type="checkbox" checked={f.notify} onChange={(e) => setF((s) => ({ ...s, notify: e.target.checked }))} />
            <span className="small">Email each tenancy their share, the amount and the due date (from administration@)</span>
          </label>
          {msg.text ? <p className="err">{msg.text}</p> : null}
          <div className="req-actions">
            <button type="submit" className="btn primary sm" disabled={busy}>
              {busy ? "Saving…" : f.notify ? "Add Charges and Email" : "Add Charges"}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
