"use client";

import { useLiveRefresh } from "@/lib/useLiveRefresh";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { refreshStaffCounts } from "@/lib/admin-nav";
import { money } from "@/lib/format";
import {
  METHOD_LABEL,
  PAYMENT_KIND_LABEL,
  cents,
  checkAmount,
  loadTenancyOptions,
  periodOf,
  savePayment,
  shortDate,
  tenancyAddress,
  primaryTenant,
} from "@/lib/rent";
import PendingETransfers from "./PendingETransfers";
import RentNav, { RentHead } from "./RentNav";
import TenancyPicker from "./TenancyPicker";

const PAYMENT_SELECT =
  "id, received_on, amount, method, kind, period, payer_name, memo, reference, source, suggested_tenancy_id, status, notes, created_at";

async function loadToMatch() {
  const [payments, tenancies] = await Promise.all([
    getBrowserClient()
      .from("payments")
      .select(PAYMENT_SELECT)
      .eq("status", "unmatched")
      .order("received_on", { ascending: false })
      .order("created_at", { ascending: false }),
    loadTenancyOptions({ rentOnly: true }),
  ]);
  if (payments.error) throw new Error("load failed");
  return { payments: payments.data || [], tenancies };
}

export default function MatchPayments() {
  const [state, setState] = useState({ loading: true, payments: [], tenancies: [], error: "" });
  const [done, setDone] = useState("");

  useLiveRefresh(() => loadToMatch().then((data) => setState({ loading: false, error: "", ...data })), 60000);

  useEffect(() => {
    let alive = true;
    loadToMatch().then(
      (data) => alive && setState({ loading: false, error: "", ...data }),
      () => alive && setState((s) => ({ ...s, loading: false, error: "We couldn't load payments. Refresh the page to try again." }))
    );
    return () => {
      alive = false;
    };
  }, []);

  const finish = (id, message) => {
    setState((s) => ({ ...s, payments: s.payments.filter((p) => p.id !== id) }));
    setDone(message);
  };

  const { loading, payments, tenancies, error } = state;

  return (
    <div className="stack" style={{ gap: 24 }}>
      <RentHead
        title="To Match"
        intro="Payments we couldn't tie to a tenancy automatically. Once you match an e-Transfer, we remember the sender's name for next time."
      />
      <RentNav current="/admin/rent/match" unmatched={payments.length} />
      <PendingETransfers tenancies={tenancies} />

      {error ? <div className="warnbox">{error}</div> : null}
      {done ? (
        <div className="okbox" role="status">
          {done}
        </div>
      ) : null}

      {loading ? (
        <p className="small">Loading payments…</p>
      ) : !payments.length && !error ? (
        <div className="empty">
          <h2>All Caught Up</h2>
          <p>Every payment is matched to a tenancy.</p>
        </div>
      ) : (
        <ul className="req-list">
          {payments.map((p) => (
            <MatchCard key={p.id} payment={p} tenancies={tenancies} onDone={finish} />
          ))}
        </ul>
      )}
    </div>
  );
}

// The first month from `month` on that this tenancy hasn't fully paid (up to 3 months ahead),
// so early rent from a tenant who already paid this month goes to next month.
// Rent is counted oldest month first: the earliest month still owing, or if nothing earlier is owing,
// the month itself (or the next unpaid one after it).
async function firstUnpaidMonth(tenancyId, month) {
  const { data } = await getBrowserClient()
    .from("rent_collection")
    .select("period, outstanding")
    .eq("tenancy_id", tenancyId)
    .order("period");
  const rows = (data || []).map((r) => ({ m: String(r.period).slice(0, 7), owing: cents(r.outstanding) > 0 }));
  const earlier = rows.find((r) => r.m < month && r.owing);
  if (earlier) return earlier.m;
  const paid = new Set(rows.filter((r) => !r.owing).map((r) => r.m));
  let m = month;
  for (let i = 0; i < 3 && paid.has(m); i++) {
    const [y, mo] = m.split("-").map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  return m;
}

const newSplitRow = (month, tenancyId = "") => ({ key: Math.random().toString(36).slice(2), tenancyId, amount: "", month, kind: "rent" });

function MatchCard({ payment, tenancies, onDone }) {
  const defaultMonth = String(payment.period || payment.received_on).slice(0, 7);
  const suggested = tenancies.find((t) => t.id === payment.suggested_tenancy_id);
  const [mode, setMode] = useState("");
  const [tenancyId, setTenancyId] = useState("");
  const [month, setMonth] = useState(defaultMonth);
  const [monthTouched, setMonthTouched] = useState(false);
  const [monthNote, setMonthNote] = useState("");
  const [kind, setKind] = useState(payment.kind || "rent");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState(() => [newSplitRow(defaultMonth)]);
  const [receivedBy, setReceivedBy] = useState("Chuck");
  // Split rows are either parts of this e-Transfer (one tenant paying rent, deposit and utilities at once)
  // or cash Chuck collected and sent on as one e-Transfer.
  const [splitAs, setSplitAs] = useState("parts");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const describe = `${money(payment.amount)} from ${payment.payer_name || "unknown sender"}`;

  async function run(action, message) {
    setBusy(true);
    setError("");
    try {
      await action();
      refreshStaffCounts();
      onDone(payment.id, message);
    } catch (err) {
      setError(err.message || "That didn't save. Try again.");
      setBusy(false);
    }
  }

  const match = (id) => {
    if (!id) return setError("Choose the tenancy this payment is for.");
    if (!month && kind === "rent") return setError("Choose the rent month this pays for.");
    const t = tenancies.find((x) => x.id === id);
    return run(async () => {
      const m = kind === "rent" && !monthTouched ? await firstUnpaidMonth(id, month) : month;
      await savePayment(payment.id, { tenancy_id: id, kind, period: periodOf(m) });
    }, `Matched ${describe} to ${t ? primaryTenant(t) : "the tenancy"}.`);
  };

  const pickTenancy = async (id) => {
    setTenancyId(id);
    setMonthNote("");
    if (!id || kind !== "rent" || monthTouched) return;
    const m = await firstUnpaidMonth(id, defaultMonth);
    setMonth(m);
    if (m !== defaultMonth) setMonthNote(`${defaultMonth} is already paid, so this goes toward ${m}.`);
  };

  const ignore = (e) => {
    e.preventDefault();
    if (!note.trim()) return setError("Add a short note saying what this payment is.");
    return run(() => savePayment(payment.id, { status: "ignored", notes: note.trim() }), `Marked ${describe} as not rent.`);
  };

  const splitTotal = rows.reduce((s, r) => s + cents(r.amount), 0);
  const remaining = cents(payment.amount) - splitTotal;

  const saveSplit = (e) => {
    e.preventDefault();
    for (const r of rows) {
      if (!r.tenancyId) return setError("Choose a tenancy on every row.");
      const problem = checkAmount(r.amount);
      if (problem) return setError(problem);
      if (r.kind === "rent" && !r.month) return setError("Choose the rent month on every rent row.");
    }
    const cash = splitAs === "cash";
    if (remaining !== 0) return setError(`The rows must add up to ${money(payment.amount)}.`);

    return run(async () => {
      const sb = getBrowserClient();
      const children = rows.map((r) => ({
        tenancy_id: r.tenancyId,
        amount: cents(r.amount) / 100,
        period: r.kind === "rent" && r.month ? periodOf(r.month) : null,
        received_on: payment.received_on,
        method: cash ? "cash" : payment.method || "etransfer",
        kind: r.kind || "rent",
        source: "split",
        received_by: cash ? receivedBy.trim() || null : null,
        payer_name: payment.payer_name,
        parent_id: payment.id,
      }));
      const { data, error: insError } = await sb.from("payments").insert(children).select("id");
      if (insError || data?.length !== children.length) throw new Error("The split didn't save. Try again.");
      try {
        await savePayment(payment.id, { status: "split" });
      } catch (err) {
        await sb.from("payments").delete().in("id", data.map((d) => d.id));
        throw err;
      }
    }, cash
      ? rows.length === 1 ? `Recorded ${describe} as cash for one tenancy.` : `Split ${describe} into ${rows.length} cash payments.`
      : `Split ${describe} into ${rows.length} payments (${[...new Set(rows.map((r) => PAYMENT_KIND_LABEL[r.kind] || r.kind))].join(", ")}).`);
  };

  const setRow = (key, changes) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...changes } : r)));

  return (
    <li className="req stack">
      <div className="req-top">
        <b className="num">
          {money(payment.amount)} <span className="small">· {shortDate(payment.received_on)}</span>
        </b>
        <span className="pill req">{METHOD_LABEL[payment.method] || payment.method}</span>
      </div>
      <dl className="req-facts">
        <div>
          <dt>Payer</dt>
          <dd>{payment.payer_name || "Not given"}</dd>
        </div>
        <div>
          <dt>Message</dt>
          <dd>{payment.memo || "—"}</dd>
        </div>
        {payment.reference ? (
          <div>
            <dt>Reference</dt>
            <dd>{payment.reference}</dd>
          </div>
        ) : null}
      </dl>

      {suggested && !mode ? (
        <div className="suggest">
          <p>
            Looks like <b>{primaryTenant(suggested)}</b>, {tenancyAddress(suggested)}
          </p>
          {payment.notes && /doesn't match this payer/.test(payment.notes) ? (
            <p className="small" style={{ margin: 0 }}>
              {payment.notes.slice(payment.notes.indexOf("Amount "))} Choose what it&apos;s for below, then confirm.
            </p>
          ) : null}
          <button type="button" className="btn primary sm" onClick={() => match(suggested.id)} disabled={busy}>
            {busy ? "Saving…" : `Confirm as ${PAYMENT_KIND_LABEL[kind] || kind}`}
          </button>
        </div>
      ) : null}

      {mode === "" ? (
        <div className="stack">
          <TenancyPicker id={`t-${payment.id}`} tenancies={tenancies} value={tenancyId} onChange={pickTenancy} />
          <div className="row2">
            <div className="field">
              <label htmlFor={`k-${payment.id}`}>What it&apos;s for</label>
              <select id={`k-${payment.id}`} value={kind} onChange={(e) => setKind(e.target.value)}>
                {Object.entries(PAYMENT_KIND_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`m-${payment.id}`}>Rent month</label>
              <input
                id={`m-${payment.id}`}
                type="month"
                value={month}
                onChange={(e) => {
                  setMonth(e.target.value);
                  setMonthTouched(true);
                  setMonthNote("");
                }}
              />
              {monthNote ? <span className="small">{monthNote}</span> : null}
            </div>
          </div>
          <div className="req-actions">
            <button type="button" className="btn primary sm" onClick={() => match(tenancyId)} disabled={busy}>
              {busy ? "Saving…" : "Match"}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => (setError(""), setMode("split"))} disabled={busy}>
              Split / Cash Collected
            </button>
            <button type="button" className="btn ghost sm" onClick={() => (setError(""), setMode("invoice"))} disabled={busy}>
              Match to Invoice
            </button>
            <button type="button" className="btn ghost sm" onClick={() => (setError(""), setMode("ignore"))} disabled={busy}>
              Ignore (not rent)
            </button>
          </div>
        </div>
      ) : mode === "invoice" ? (
        <InvoiceMatch payment={payment} busy={busy} onCancel={() => setMode("")} run={run} describe={describe} setError={setError} />
      ) : mode === "ignore" ? (
        <form className="confirm-box stack" onSubmit={ignore} noValidate aria-label="Ignore this payment">
          <div className="field">
            <label htmlFor={`n-${payment.id}`}>What is this payment?</label>
            <input
              id={`n-${payment.id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Owner top-up, refund, sent by mistake"
            />
          </div>
          <div className="req-actions">
            <button type="submit" className="btn primary sm" disabled={busy}>
              {busy ? "Saving…" : "Ignore payment"}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setMode("")} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <form className="confirm-box stack" onSubmit={saveSplit} noValidate aria-label="Split this payment">
          <div className="seg" role="group" aria-label="What this e-Transfer is">
            <button type="button" aria-pressed={splitAs === "parts"} onClick={() => setSplitAs("parts")}>
              One e-Transfer, several things
            </button>
            <button type="button" aria-pressed={splitAs === "cash"} onClick={() => setSplitAs("cash")}>
              Cash Chuck collected
            </button>
          </div>
          <p className="small">
            {splitAs === "parts"
              ? "Use this when one e-Transfer pays for more than one thing, e.g. rent, a last month's rent top-up and utilities. Each row becomes its own payment, with its type."
              : "Use this when someone (like Chuck) collected cash and sent it as one e-Transfer, for one tenant or several. Each row becomes a cash payment for that tenant."}{" "}
            Unlike Match, this doesn&apos;t teach the site to send the sender&apos;s future e-Transfers to that tenancy.
          </p>
          {rows.map((r, i) => (
            <fieldset key={r.key} className="split-row">
              <legend className="small">Row {i + 1}</legend>
              <TenancyPicker
                id={`s-${payment.id}-${r.key}`}
                tenancies={tenancies}
                value={r.tenancyId}
                onChange={(v) => setRow(r.key, { tenancyId: v })}
              />
              <div className="row4">
                <div className="field">
                  <label htmlFor={`sa-${r.key}`}>Amount</label>
                  <input
                    id={`sa-${r.key}`}
                    inputMode="decimal"
                    value={r.amount}
                    onChange={(e) => setRow(r.key, { amount: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`sk-${r.key}`}>What it&apos;s for</label>
                  <select id={`sk-${r.key}`} value={r.kind} onChange={(e) => setRow(r.key, { kind: e.target.value })}>
                    {Object.entries(PAYMENT_KIND_LABEL).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                {r.kind === "rent" ? (
                  <div className="field">
                    <label htmlFor={`sm-${r.key}`}>Rent month</label>
                    <input id={`sm-${r.key}`} type="month" value={r.month} onChange={(e) => setRow(r.key, { month: e.target.value })} />
                  </div>
                ) : null}
                <div className="field split-remove">
                  {rows.length > 1 ? (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
                    >
                      Remove row
                    </button>
                  ) : null}
                </div>
              </div>
            </fieldset>
          ))}
          <div className="row2">
            {splitAs === "cash" ? (
              <div className="field">
                <label htmlFor={`rb-${payment.id}`}>Cash received by</label>
                <input id={`rb-${payment.id}`} value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} />
              </div>
            ) : (
              <span />
            )}
            <p className={`small split-sum${remaining ? " err" : " ok"}`} aria-live="polite">
              {money(splitTotal / 100)} of {money(payment.amount)}
              {remaining ? ` · ${money(Math.abs(remaining) / 100)} ${remaining > 0 ? "left to assign" : "too much"}` : " · adds up"}
            </p>
          </div>
          <div className="req-actions">
            <button type="button" className="btn ghost sm" onClick={() => setRows((list) => [...list, newSplitRow(defaultMonth, splitAs === "parts" ? list[list.length - 1]?.tenancyId || "" : "")])}>
              Add a row
            </button>
            <button type="submit" className="btn primary sm" disabled={busy}>
              {busy ? "Saving…" : "Save split"}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setMode("")} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {error ? (
        <div className="warnbox" role="alert">
          {error}
        </div>
      ) : null}
    </li>
  );
}

// Match an e-Transfer to an unpaid invoice (0126): the invoice is marked paid with the e-Transfer's date and
// reference, and the payment is set aside from rent (linked to the invoice) so it leaves To Match.
function InvoiceMatch({ payment, busy, onCancel, run, describe, setError }) {
  const [list, setList] = useState(null);
  const [pick, setPick] = useState("");
  useEffect(() => {
    let alive = true;
    (async () => {
      const sb = getBrowserClient();
      const { data: inv } = await sb
        .from("invoices")
        .select("id, invoice_no, status, bill_to_name, title, issue_date")
        .in("status", ["sent", "draft"])
        .order("issue_date", { ascending: false })
        .limit(200);
      const ids = (inv || []).map((i) => i.id);
      const { data: tot } = ids.length ? await sb.from("invoice_totals").select("invoice_id, total").in("invoice_id", ids) : { data: [] };
      const totalOf = new Map((tot || []).map((t) => [t.invoice_id, Number(t.total)]));
      const amt = cents(payment.amount);
      const rows = (inv || [])
        .map((i) => ({ ...i, total: totalOf.get(i.id) ?? 0 }))
        .map((i) => ({ ...i, same: cents(i.total) === amt }))
        .sort((a, b) => Number(b.same) - Number(a.same) || Number(a.status === "draft") - Number(b.status === "draft") || String(b.issue_date).localeCompare(String(a.issue_date)));
      if (!alive) return;
      setList(rows);
      const exact = rows.filter((r) => r.same && r.status === "sent");
      if (exact.length === 1) setPick(exact[0].id);
    })();
    return () => {
      alive = false;
    };
  }, [payment.amount]);

  const save = (e) => {
    e.preventDefault();
    const inv = (list || []).find((i) => i.id === pick);
    if (!inv) return setError("Choose the invoice this pays.");
    const label = inv.invoice_no ? `INV-${String(inv.invoice_no).padStart(5, "0")}` : "a draft invoice";
    return run(async () => {
      const sb = getBrowserClient();
      const { data: done, error: invErr } = await sb
        .from("invoices")
        .update({ status: "paid", paid_on: payment.received_on, paid_method: "etransfer", paid_reference: payment.reference || payment.payer_name || null })
        .eq("id", inv.id)
        .select("id");
      if (invErr || !done?.length) throw new Error("The invoice didn't update. Try again.");
      const note = `Paid invoice ${label}${inv.title ? ` (${inv.title})` : ""}.`;
      try {
        await savePayment(payment.id, { status: "ignored", invoice_id: inv.id, notes: note });
      } catch {
        // Before migration 0126 there's no invoice_id: keep the note.
        await savePayment(payment.id, { status: "ignored", notes: note });
      }
    }, `Matched ${describe} to ${label}. The invoice is marked paid.`);
  };

  return (
    <form className="confirm-box stack" onSubmit={save} noValidate aria-label="Match to an invoice">
      <p className="small">Unpaid invoices, the ones for {money(payment.amount)} first. Matching marks the invoice paid on {payment.received_on} by e-Transfer.</p>
      {list === null ? (
        <p className="small">Loading invoices…</p>
      ) : !list.length ? (
        <p className="small">No unpaid invoices.</p>
      ) : (
        <div className="field">
          <label htmlFor={`inv-${payment.id}`}>Invoice</label>
          <select id={`inv-${payment.id}`} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose an invoice…</option>
            {list.map((i) => (
              <option key={i.id} value={i.id}>
                {i.invoice_no ? `INV-${String(i.invoice_no).padStart(5, "0")}` : "Draft"} · {i.bill_to_name} · {money(i.total)}
                {i.same ? " · same amount" : ""}
                {i.status === "draft" ? " · not sent yet" : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="req-actions">
        <button type="submit" className="btn primary sm" disabled={busy || !pick}>
          {busy ? "Saving…" : "Mark Invoice Paid"}
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
