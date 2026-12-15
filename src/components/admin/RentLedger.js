"use client";

import { billName, emailUtilityShare } from "@/lib/utility-notice";
import { allocateRentLedger } from "@/lib/rent-allocation";
import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import ClearedTag, { useClearing } from "./accounting/ClearedTag";
import { lockedMessage } from "@/lib/accounting";
import {
  CHARGE_KIND_LABEL,
  MANUAL_CHARGE_KINDS,
  METHOD_LABEL,
  PAYMENT_KIND_LABEL,
  cents,
  checkAmount,
  monthLabel,
  periodOf,
  savePayment,
  shortDate,
  thisMonth,
  todayISO,
  methodText,
} from "@/lib/rent";

const CHARGE_FIELDS = "id, period, kind, description, amount, maintenance_request_id, created_at";
const CHARGE_FIELDS_DUE = "id, period, kind, description, amount, maintenance_request_id, created_at, due_on";
const PAYMENT_FIELDS = "id, received_on, amount, method, kind, period, payer_name, received_by, source, status, notes, created_at";

// Matches tenancy_balances: every charge, and matched rent payments only.
const REFUND_FIELDS = "id, reason, rent_period, amount, funding, status, sent_on, note, created_at";
const REFUND_LABEL = {
  overpaid: "Refund of overpayment",
  rent: "Rent refunded",
  last_month_rent: "Last month's rent refunded",
  other: "Refund",
};
const countsTowardBalance = (p) => p.status === "matched" && p.kind === "rent";
// Utilities (migration 0124) have their own balance: utility charges less matched utility payments.
const isUtility = (e) => e.row.kind === "utility" && (e.type === "charge" || e.row.status === "matched");
// Last month's rent top-ups (0125): not rent; cleared by Last month's rent deposit payments.
const isTopupCharge = (e) => e.type === "charge" && e.row.kind === "lmr_topup";

async function loadLedger(tenancyId) {
  const sb = getBrowserClient();
  const [c, p, r] = await Promise.all([
    sb
      .from("rent_charges")
      .select(CHARGE_FIELDS_DUE)
      .eq("tenancy_id", tenancyId)
      .then((res) => (res.error ? sb.from("rent_charges").select(CHARGE_FIELDS).eq("tenancy_id", tenancyId) : res)),
    sb.from("payments").select(PAYMENT_FIELDS).eq("tenancy_id", tenancyId),
    sb.from("refunds").select(REFUND_FIELDS).eq("tenancy_id", tenancyId).eq("recipient", "tenant"),
  ]);
  if (c.error || p.error) throw new Error("We couldn't load the rent ledger. Refresh the page to try again.");
  const entries = [
    ...(c.data || []).map((x) => ({ type: "charge", key: `c-${x.id}`, date: x.period, row: x })),
    ...(p.data || []).map((x) => ({ type: "payment", key: `p-${x.id}`, date: x.received_on, row: x })),
    ...(r.data || []).map((x) => ({ type: "refund", key: `r-${x.id}`, date: x.sent_on || String(x.created_at).slice(0, 10), row: x })),
  ].sort(
    (a, b) =>
      String(a.date).localeCompare(String(b.date)) ||
      Number(a.type === "payment") - Number(b.type === "payment") ||
      String(a.row.created_at).localeCompare(String(b.row.created_at))
  );
  let running = 0;
  let utilities = 0;
  let topups = 0;
  const firstTopup = entries.filter(isTopupCharge).map((e) => String(e.row.created_at || e.row.period).slice(0, 10)).sort()[0];
  const topupFrom = firstTopup ? new Date(new Date(`${firstTopup}T12:00:00`).getTime() - 30 * 86400000).toISOString().slice(0, 10) : null;
  const paysTopup = (e) =>
    topupFrom && e.type === "payment" && e.row.kind === "last_month_rent" && e.row.status === "matched" && e.row.method !== "last_month_applied" && e.row.received_on >= topupFrom;
  return entries.map((e) => {
    if (isTopupCharge(e) || paysTopup(e)) {
      topups += isTopupCharge(e) ? cents(e.row.amount) : -cents(e.row.amount);
      return { ...e, balance: running / 100, utilities: utilities / 100, topups: Math.max(0, topups) / 100, paysTopup: !isTopupCharge(e) };
    }
    if (e.type !== "refund" && isUtility(e)) {
      utilities += e.type === "charge" ? cents(e.row.amount) : -cents(e.row.amount);
      return { ...e, balance: running / 100, utilities: utilities / 100, topups: Math.max(0, topups) / 100 };
    }
    if (e.type === "charge") running += cents(e.row.amount);
    // An overpayment refund uses up the tenant's credit. A rent refund cancels that month's charge and
    // payment together, so it doesn't move the balance (the same as tenancy_balances).
    else if (e.type === "refund") running += e.row.reason === "overpaid" ? cents(e.row.amount) : 0;
    else if (countsTowardBalance(e.row)) running -= cents(e.row.amount);
    return { ...e, balance: running / 100, utilities: utilities / 100, topups: Math.max(0, topups) / 100 };
  });
}

// What's still owing, item by item, e.g. "$1,100.00 – rent, Dec · $72.06 – utilities, Dec".
// Rent-ledger charges are paid oldest first (other charges before rent in the same month, like the Rent
// page); utilities are paid only by utility payments.
const monthShort = (iso) => new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "short", year: "numeric" });
function owingItems(entries) {
  const charges = entries.filter((e) => e.type === "charge").map((e) => e.row);
  const pays = entries.filter((e) => e.type === "payment").map((e) => e.row);
  const allocate = (list, pool) =>
    list
      .slice()
      .sort((a, b) => String(a.due_on || a.period).localeCompare(String(b.due_on || b.period)) || Number(a.kind === "rent") - Number(b.kind === "rent"))
      .map((c) => {
        const due = cents(c.amount);
        const paid = Math.max(0, Math.min(pool, due));
        pool -= paid;
        return { c, left: due - paid };
      })
      .filter((x) => x.left > 0);
  const refundRows = entries.filter((e) => e.type === "refund").map((e) => e.row);
  const utilPool = pays.filter((p) => p.kind === "utility" && p.status === "matched").reduce((s, p) => s + cents(p.amount), 0);
  const label = (c) => {
    if (c.kind === "rent") return "rent";
    if (c.kind === "utility") return "utilities";
    if (c.kind === "lmr_topup") return "last month's rent top-up";
    const d = String(c.description || "").split(/[(:]/)[0].trim();
    return d ? (d.length > 40 ? `${d.slice(0, 38)}…` : d) : (CHARGE_KIND_LABEL[c.kind] || "charge").toLowerCase();
  };
  const today = todayISO();
  const topupPool = entries.filter((e) => e.paysTopup).reduce((s, e) => s + cents(e.row.amount), 0);
  return [
    ...allocateRentLedger(charges, pays, refundRows, { asOf: today }).filter((x) => x.left > 0).map((x) => ({ c: x.charge, left: x.left })),
    ...allocate(charges.filter((c) => c.kind === "lmr_topup"), topupPool),
    ...allocate(charges.filter((c) => c.kind === "utility"), utilPool),
  ].map(({ c, left }) => ({ amount: left / 100, text: `${label(c)}, ${monthShort(c.period)}`, utility: c.kind === "utility" || c.kind === "lmr_topup" }));
}

const chargeLabel = (c) => c.description || `${CHARGE_KIND_LABEL[c.kind] || "Charge"}, ${monthLabel(c.period)}`;

function paymentLabel(p) {
  const parts = [methodText(p.method)];
  parts.push(p.kind === "rent" ? `for ${monthLabel(p.period)}` : PAYMENT_KIND_LABEL[p.kind]);
  if (p.received_by) parts.push(`received by ${p.received_by}`);
  return parts.join(" · ");
}

export default function RentLedger({ tenancy }) {
  const [state, setState] = useState({ loading: true, entries: [], error: "" });
  const [editing, setEditing] = useState("");
  const [deleting, setDeleting] = useState("");
  const [adding, setAdding] = useState(false);
  const [range, setRange] = useState(() => ({ from: `${thisMonth()}-01`, to: todayISO() }));

  const reload = useCallback(async () => {
    try {
      setState({ loading: false, entries: await loadLedger(tenancy.id), error: "" });
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err.message }));
    }
  }, [tenancy.id]);

  useEffect(() => {
    let alive = true;
    loadLedger(tenancy.id).then(
      (entries) => alive && setState({ loading: false, entries, error: "" }),
      (err) => alive && setState({ loading: false, entries: [], error: err.message })
    );
    return () => {
      alive = false;
    };
  }, [tenancy.id]);

  const { loading, entries, error } = state;
  const clearing = useClearing({ paymentIds: entries.filter((e) => e.type === "payment").map((e) => e.row.id) });
  const balance = entries.length ? entries[entries.length - 1].balance : 0;
  const utilitiesOwed = entries.length ? entries[entries.length - 1].utilities || 0 : 0;
  const owing = owingItems(entries);
  const hasUtilities = entries.some((e) => e.type !== "refund" && e.row.kind === "utility");
  const topupsOwed = entries.length ? entries[entries.length - 1].topups || 0 : 0;
  const hasTopups = entries.some(isTopupCharge);

  async function remove(entry) {
    const table = entry.type === "charge" ? "rent_charges" : "payments";
    const { data, error: delError } = await getBrowserClient().from(table).delete().eq("id", entry.row.id).select("id");
    setDeleting("");
    if (delError || !data?.length)
      return setState((s) => ({ ...s, error: lockedMessage(delError, "That didn't delete. Try again.") }));
    return reload();
  }

  const receiptHref = `/admin/rent/receipt?tenancy=${tenancy.id}&from=${range.from}&to=${range.to}`;

  return (
    <section className="boxed stack" aria-labelledby={`ledger-${tenancy.id}`}>
      <div className="req-top">
        <h2 id={`ledger-${tenancy.id}`} className="sec-title">
          Rent Ledger
        </h2>
        {!loading ? (
          <span className={`num ledger-balance${cents(balance) > 0 ? " owing" : ""}`}>
            {cents(balance) > 0 ? `Owes ${money(balance)}` : cents(balance) < 0 ? `In credit ${money(-balance)}` : "Paid up"}
          </span>
        ) : null}
        {!loading && hasTopups ? (
          <span className={`num ledger-balance${cents(topupsOwed) > 0 ? " owing" : ""}`}>
            LMR top-up: {cents(topupsOwed) > 0 ? `owes ${money(topupsOwed)}` : "paid"}
          </span>
        ) : null}
        {!loading && hasUtilities ? (
          <span className={`num ledger-balance${cents(utilitiesOwed) > 0 ? " owing" : ""}`}>
            Utilities: {cents(utilitiesOwed) > 0 ? `owes ${money(utilitiesOwed)}` : cents(utilitiesOwed) < 0 ? `in credit ${money(-utilitiesOwed)}` : "paid up"}
          </span>
        ) : null}
      </div>

      {!loading && owing.length ? (
        <p className="small" style={{ margin: 0 }}>
          <b>Owing:</b>{" "}
          {owing.map((o, i) => (
            <span key={i} style={{ whiteSpace: "nowrap" }}>
              {i ? " · " : ""}
              {money(o.amount)} – {o.text}
            </span>
          ))}
          {owing.some((o) => o.utility) ? <span className="sub-line">Utilities and last month&apos;s rent top-ups aren&apos;t rent arrears and can&apos;t go on an N4.</span> : null}
        </p>
      ) : null}

      {error ? <div className="warnbox">{error}</div> : null}

      {loading ? (
        <p className="small">Loading the ledger…</p>
      ) : !entries.length ? (
        <p className="small">No charges or payments yet. Rent charges are added when a month opens on the Rent page.</p>
      ) : (
        <div className="table-scroll">
          <table className="admin-table ledger-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Item</th>
                <th scope="col" className="r">Charge</th>
                <th scope="col" className="r">Payment</th>
                <th scope="col" className="r">Balance</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                if (e.type === "refund") {
                  const f = e.row;
                  return (
                    <tr key={e.key} className={f.reason === "overpaid" ? undefined : "muted-row"}>
                      <td>{shortDate(e.date)}</td>
                      <td>
                        {REFUND_LABEL[f.reason]}
                        {f.reason === "rent" ? `: ${monthLabel(f.rent_period)}` : ""} · {f.funding === "irep" ? "not off the landlord’s payout" : "taken off the landlord’s payout"}
                        {f.status === "to_send" ? " · not sent yet" : ""}
                        <span className="sub-line small">
                          {f.reason === "rent"
                            ? "That month's charge and payment are both cancelled, so the balance doesn't change."
                            : f.reason === "overpaid"
                              ? "Uses up the tenant's credit."
                              : "Not part of the rent balance."}
                        </span>
                        {f.note ? <span className="sub-line small">{f.note}</span> : null}
                      </td>
                      <td className="r num">{f.reason === "overpaid" ? money(f.amount) : ""}</td>
                      <td className="r num">{f.reason === "overpaid" ? "" : <span className="small">{money(f.amount)} out</span>}</td>
                      <td className={`r num${cents(e.balance) > 0 ? " owing" : ""}`}>{money(e.balance)}</td>
                      <td>
                        <div className="row-actions">
                          <Link href="/admin/rent/refunds">Refunds</Link>
                        </div>
                      </td>
                    </tr>
                  );
                }
                const isCharge = e.type === "charge";
                const utility = e.row.kind === "utility";
                const counted = isCharge || countsTowardBalance(e.row) || (utility && e.row.status === "matched") || e.paysTopup;
                return (
                  <Fragment key={e.key}>
                    <tr className={!counted ? "muted-row" : undefined}>
                      <td>{shortDate(e.date)}</td>
                      <td>
                        {isCharge ? chargeLabel(e.row) : paymentLabel(e.row)}
                        {!isCharge ? (
                          <>
                            {" "}
                            <ClearedTag kind="payment" row={e.row} clearing={clearing} />
                          </>
                        ) : null}
                        {e.row.kind === "lmr_topup" && isCharge ? (
                          <span className="sub-line small">Last month&apos;s rent top-up: not rent. Cleared by a Last month&apos;s rent deposit payment.</span>
                        ) : null}
                        {e.paysTopup ? <span className="sub-line small">Held as last month&apos;s rent; pays the top-up</span> : null}
                        {utility && (isCharge || e.row.status === "matched") ? (
                          <span className="sub-line small">
                            Utilities, kept separate from rent{isCharge && e.row.due_on ? ` · due ${shortDate(e.row.due_on)}` : ""}
                          </span>
                        ) : null}
                        {!isCharge && !counted ? (
                          <span className="sub-line small">
                            {e.row.status === "matched" ? "Held, not counted toward rent" : `Not counted (${e.row.status})`}
                          </span>
                        ) : null}
                        {e.row.notes ? <span className="sub-line small">{e.row.notes}</span> : null}
                      </td>
                      <td className="r num">{isCharge ? money(e.row.amount) : ""}</td>
                      <td className="r num">{isCharge ? "" : money(e.row.amount)}</td>
                      <td className={`r num${cents(e.balance) > 0 ? " owing" : ""}`}>{money(e.balance)}</td>
                      <td>
                        <div className="row-actions">
                          {!isCharge && !["split", "ignored"].includes(e.row.status) ? (
                            <Link href={`/admin/rent/receipt?payment=${e.row.id}`}>Receipt</Link>
                          ) : null}
                          <button type="button" className="link-btn" onClick={() => (setDeleting(""), setEditing(e.key))}>
                            Edit
                          </button>
                          <button type="button" className="link-btn" onClick={() => (setEditing(""), setDeleting(e.key))}>
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                    {deleting === e.key ? (
                      <tr className="editing-row">
                        <td colSpan={6}>
                          <div className="req-actions">
                            <span>
                              <b>Delete this {isCharge ? "charge" : "payment"}?</b> This can&apos;t be undone.
                            </span>
                            <button type="button" className="btn primary sm" onClick={() => remove(e)}>
                              Yes, delete
                            </button>
                            <button type="button" className="btn ghost sm" onClick={() => setDeleting("")}>
                              Keep it
                            </button>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                    {editing === e.key ? (
                      <tr className="editing-row">
                        <td colSpan={6}>
                          {isCharge ? (
                            <ChargeForm
                              tenancyId={tenancy.id}
                              charge={e.row}
                              onCancel={() => setEditing("")}
                              onSaved={async () => {
                                setEditing("");
                                await reload();
                              }}
                            />
                          ) : (
                            <PaymentEditForm
                              payment={e.row}
                              onCancel={() => setEditing("")}
                              onSaved={async () => {
                                setEditing("");
                                await reload();
                              }}
                            />
                          )}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {adding ? (
        <div className="confirm-box">
          <ChargeForm
            tenancyId={tenancy.id}
            onCancel={() => setAdding(false)}
            onSaved={async () => {
              setAdding(false);
              await reload();
            }}
          />
        </div>
      ) : (
        <div className="req-actions">
          <button type="button" className="btn ghost sm" onClick={() => setAdding(true)}>
            Add a charge
          </button>
          <Link className="btn ghost sm" href={`/admin/rent/new?tenancy=${tenancy.id}`}>
            Record a Payment
          </Link>
        </div>
      )}

      <div className="range-receipt">
        <span className="label-text">Receipt for a Date Range</span>
        <div className="row3">
          <div className="field">
            <label htmlFor={`rr-from-${tenancy.id}`}>From</label>
            <input
              id={`rr-from-${tenancy.id}`}
              type="date"
              value={range.from}
              onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
            />
          </div>
          <div className="field">
            <label htmlFor={`rr-to-${tenancy.id}`}>To</label>
            <input
              id={`rr-to-${tenancy.id}`}
              type="date"
              value={range.to}
              onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
            />
          </div>
          <div className="field split-remove">
            {range.from && range.to && range.from <= range.to ? (
              <Link className="btn ghost sm" href={receiptHref}>
                Make Receipt
              </Link>
            ) : (
              <span className="small err">Pick a start date before the end date.</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function ChargeForm({ tenancyId, charge, onCancel, onSaved }) {
  const isRent = charge?.kind === "rent";
  const [form, setForm] = useState(() => ({
    kind: charge?.kind || "opening_balance",
    month: String(charge?.period || `${thisMonth()}-01`).slice(0, 7),
    description: charge?.description || "",
    amount: charge ? String(Number(charge.amount)) : "",
    due_on: charge?.due_on || "",
    notify: true,
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    const problem = checkAmount(form.amount, "amount", { allowNegative: true });
    if (problem) return setError(problem);
    if (!form.month) return setError("Choose the month this charge belongs to.");
    setBusy(true);
    setError("");
    const row = {
      period: periodOf(form.month),
      description: form.description.trim() || null,
      amount: Math.round(Number(form.amount) * 100) / 100,
      ...(isRent ? {} : { kind: form.kind }),
      ...(form.kind === "utility" ? { due_on: form.due_on || null } : charge?.due_on ? { due_on: null } : {}),
    };
    const sb = getBrowserClient().from("rent_charges");
    const { data, error: saveError } = charge
      ? await sb.update(row).eq("id", charge.id).select("id")
      : await sb.insert({ ...row, tenancy_id: tenancyId }).select("id");
    setBusy(false);
    if (saveError?.code === "23505") return setError("There's already a rent charge for that month.");
    if (saveError || !data?.length) return setError(lockedMessage(saveError, "That charge didn't save. Try again."));
    // A new utility charge: email the tenants their share, amount and due date (if ticked).
    if (!charge && form.kind === "utility" && form.notify && row.amount > 0) {
      setBusy(true);
      const problem = await emailUtilityShare({ tenancyId, chargeId: data[0].id, bill: billName(row.description), amount: row.amount, dueOn: form.due_on });
      setBusy(false);
      if (problem) {
        setError(`The charge is saved, but the email didn't go: ${problem}`);
        return;
      }
    }
    return onSaved();
  }

  return (
    <form className="stack" onSubmit={submit} noValidate aria-label={charge ? "Edit charge" : "Add a charge"}>
      <div className="row4">
        <div className="field">
          <label htmlFor={`ck-${charge?.id || "new"}`}>Type</label>
          {isRent ? (
            <input id={`ck-${charge.id}`} value="Rent" disabled />
          ) : (
            <select id={`ck-${charge?.id || "new"}`} value={form.kind} onChange={set("kind")}>
              {MANUAL_CHARGE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {CHARGE_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="field">
          <label htmlFor={`cm-${charge?.id || "new"}`}>Month</label>
          <input id={`cm-${charge?.id || "new"}`} type="month" value={form.month} onChange={set("month")} />
        </div>
        <div className="field">
          <label htmlFor={`ca-${charge?.id || "new"}`}>Amount</label>
          <input id={`ca-${charge?.id || "new"}`} inputMode="decimal" value={form.amount} onChange={set("amount")} />
        </div>
        <div className="field">
          <label htmlFor={`cd-${charge?.id || "new"}`}>Description</label>
          <input
            id={`cd-${charge?.id || "new"}`}
            value={form.description}
            onChange={set("description")}
            placeholder={form.kind === "utility" ? "e.g. ENWIN bill (Oct 22–Nov 3), 3 of 5 shares" : "e.g. Drain repair chargeback"}
          />
        </div>
        {form.kind === "utility" ? (
          <div className="field">
            <label htmlFor={`cdue-${charge?.id || "new"}`}>Due date</label>
            <input id={`cdue-${charge?.id || "new"}`} type="date" value={form.due_on} onChange={set("due_on")} />
          </div>
        ) : null}
      </div>
      {form.kind === "lmr_topup" ? (
        <p className="small" style={{ margin: 0 }}>
          A last month&apos;s rent top-up isn&apos;t rent: it&apos;s left out of rent arrears and N4s, and it&apos;s cleared when the tenant&apos;s payment is recorded as
          &ldquo;Last month&apos;s rent deposit&rdquo;.
        </p>
      ) : null}
      {form.kind === "utility" && !charge ? (
        <label className="consent">
          <input type="checkbox" checked={form.notify} onChange={(e) => setForm((f) => ({ ...f, notify: e.target.checked }))} />
          <span className="small">Email the tenants their share, the amount and the due date (from administration@)</span>
        </label>
      ) : null}
      {form.kind === "utility" ? (
        <p className="small" style={{ margin: 0 }}>
          Utilities are kept separate from rent: they don&apos;t count as rent arrears, and the tenant&apos;s utility payments (What it&apos;s for: Utilities) are passed to the landlord on the statement.
        </p>
      ) : null}
      {error ? (
        <div className="warnbox" role="alert">
          {error}
        </div>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? "Saving…" : charge ? "Save charge" : "Add charge"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PaymentEditForm({ payment, onCancel, onSaved }) {
  const [form, setForm] = useState(() => ({
    date: payment.received_on,
    amount: String(Number(payment.amount)),
    method: payment.method,
    kind: payment.kind,
    month: payment.period ? String(payment.period).slice(0, 7) : "",
    receivedBy: payment.received_by || "",
    notes: payment.notes || "",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const id = payment.id;

  async function submit(e) {
    e.preventDefault();
    const problem = checkAmount(form.amount);
    if (problem) return setError(problem);
    if (!form.date) return setError("Add the date received.");
    setBusy(true);
    setError("");
    try {
      await savePayment(id, {
        received_on: form.date,
        amount: Math.round(Number(form.amount) * 100) / 100,
        method: form.method,
        kind: form.kind,
        period: periodOf(form.month),
        received_by: form.receivedBy.trim() || null,
        notes: form.notes.trim() || null,
      });
      await onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate aria-label="Edit payment">
      <div className="row4">
        <div className="field">
          <label htmlFor={`pd-${id}`}>Date received</label>
          <input id={`pd-${id}`} type="date" value={form.date} onChange={set("date")} />
        </div>
        <div className="field">
          <label htmlFor={`pa-${id}`}>Amount</label>
          <input id={`pa-${id}`} inputMode="decimal" value={form.amount} onChange={set("amount")} />
        </div>
        <div className="field">
          <label htmlFor={`pm-${id}`}>Method</label>
          <select id={`pm-${id}`} value={form.method} onChange={set("method")}>
            {Object.entries(METHOD_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`pk-${id}`}>What it&apos;s for</label>
          <select id={`pk-${id}`} value={form.kind} onChange={set("kind")}>
            {Object.entries(PAYMENT_KIND_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row3">
        <div className="field">
          <label htmlFor={`pp-${id}`}>Rent month</label>
          <input id={`pp-${id}`} type="month" value={form.month} onChange={set("month")} />
        </div>
        <div className="field">
          <label htmlFor={`pb-${id}`}>Received by</label>
          <input id={`pb-${id}`} value={form.receivedBy} onChange={set("receivedBy")} />
        </div>
        <div className="field">
          <label htmlFor={`pn-${id}`}>Notes</label>
          <input id={`pn-${id}`} value={form.notes} onChange={set("notes")} />
        </div>
      </div>
      {error ? (
        <div className="warnbox" role="alert">
          {error}
        </div>
      ) : null}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy}>
          {busy ? "Saving…" : "Save payment"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
