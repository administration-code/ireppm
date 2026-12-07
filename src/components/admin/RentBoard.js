"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import {
  RENT_TENANCY_SELECT,
  cents,
  countUnmatched,
  monthLabel,
  primaryTenant,
  shortDate,
  tenancyAddress,
  thisMonth,
  todayISO,
  methodText,
} from "@/lib/rent";
import RentNav, { RentHead } from "./RentNav";
import FrontLobbyReport from "./FrontLobbyReport";
import CreditReports from "./CreditReports";
import RentUtilities from "./RentUtilities";
import { loadCredits, markCredit, OUTSIDE } from "@/lib/payprop-credits";

async function loadBoard(month) {
  const sb = getBrowserClient();
  const period = `${month}-01`;
  const gen = await sb.rpc("generate_rent_charges", { p_month: period });
  const [collection, balances, tenancies, unmatched, reports, utilities] = await Promise.all([
    sb.from("rent_collection").select("*").eq("period", period),
    sb.from("tenancy_balances").select("tenancy_id, charged, paid, balance, last_paid_on"),
    sb.from("tenancies").select(RENT_TENANCY_SELECT),
    countUnmatched(),
    sb.from("rent_reports").select("tenancy_id, reported_at").order("reported_at", { ascending: false }),
    // Utilities owing per tenancy (migration 0124), shown in their own column; empty before it's run.
    sb.from("utility_collection").select("tenancy_id, outstanding").gt("outstanding", 0.005),
  ]);
  const utilOwing = {};
  for (const u of utilities.data || []) utilOwing[u.tenancy_id] = Math.round(((utilOwing[u.tenancy_id] || 0) + Number(u.outstanding)) * 100) / 100;
  const lastReported = {};
  for (const r of reports.data || []) if (!lastReported[r.tenancy_id]) lastReported[r.tenancy_id] = r.reported_at;
  const failed = gen.error || collection.error || balances.error || tenancies.error;
  return {
    collection: collection.data || [],
    balances: balances.data || [],
    tenancies: tenancies.data || [],
    unmatched,
    lastReported,
    utilOwing,
    error: failed ? "Some rent figures couldn't load. Refresh the page to try again." : "",
  };
}

function collectionStatus({ due, paid, by7 }) {
  if (cents(due) <= 0 || cents(by7) >= cents(due)) return ["Full by the 7th", "cs-full"];
  if (cents(paid) >= cents(due)) return ["Full, late", "cs-late"];
  if (cents(paid) > 0) return ["Partial", "cs-partial"];
  return ["Nothing yet", "cs-none"];
}

const sum = (list, key) => list.reduce((s, x) => s + cents(x[key]), 0) / 100;
const owing = (v) => Math.max(0, Number(v || 0));

export default function RentBoard() {
  const [month, setMonth] = useState(thisMonth);
  const [state, setState] = useState({ loading: true, collection: [], balances: [], tenancies: [], unmatched: 0, error: "" });
  const [open, setOpen] = useState(() => new Set());
  const [who, setWho] = useState("all");
  const [how, setHow] = useState("");
  const [find, setFind] = useState("");
  const [copied, setCopied] = useState("");

  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return undefined;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    loadBoard(month).then(
      (data) => alive && setState({ loading: false, ...data }),
      () => alive && setState((s) => ({ ...s, loading: false, error: "We couldn't load rent. Refresh the page to try again." }))
    );
    return () => {
      alive = false;
    };
  }, [month]);

  const { loading, collection, balances, tenancies, unmatched, error } = state;
  const pastSeventh = todayISO() > `${month}-07`;

  const { groups, totals, arrears, people } = useMemo(() => {
    const byTenancy = new Map(tenancies.map((t) => [t.id, t]));
    const balanceOf = new Map(balances.map((b) => [b.tenancy_id, b]));
    const map = new Map();
    collection.forEach((c) => {
      const tenancy = byTenancy.get(c.tenancy_id);
      const property = tenancy?.unit?.property || { id: c.property_id, address: "Unknown property" };
      if (!map.has(property.id)) map.set(property.id, { property, items: [] });
      map.get(property.id).items.push({ c, tenancy, balance: balanceOf.get(c.tenancy_id) });
    });
    const list = [...map.values()]
      .map((g) => ({
        ...g,
        items: g.items.sort((a, b) => String(a.tenancy?.unit?.label).localeCompare(String(b.tenancy?.unit?.label))),
        due: sum(g.items.map((i) => i.c), "due"),
        paid: sum(g.items.map((i) => i.c), "paid"),
        by7: sum(g.items.map((i) => i.c), "paid_by_7th"),
        outstanding: g.items.reduce((s, i) => s + cents(owing(i.c.outstanding)), 0) / 100,
      }))
      .sort((a, b) => String(a.property.address).localeCompare(String(b.property.address)));

    return {
      groups: list,
      totals: {
        due: sum(collection, "due"),
        paid: sum(collection, "paid"),
        by7: sum(collection, "paid_by_7th"),
        outstanding: collection.reduce((s, c) => s + cents(owing(c.outstanding)), 0) / 100,
      },
      arrears: balances
        .filter((b) => cents(b.balance) > 0)
        .map((b) => ({ ...b, tenancy: byTenancy.get(b.tenancy_id) }))
        .sort((a, b) => Number(b.balance) - Number(a.balance)),
      // One row per tenant: everyone charged this month, plus anyone else who still owes (moved out, say).
      people: [
        ...collection.map((c) => ({ id: c.tenancy_id, c, tenancy: byTenancy.get(c.tenancy_id), balance: balanceOf.get(c.tenancy_id) })),
        ...balances
          .filter((b) => cents(b.balance) > 0 && !collection.some((c) => c.tenancy_id === b.tenancy_id))
          .map((b) => ({ id: b.tenancy_id, c: null, tenancy: byTenancy.get(b.tenancy_id), balance: b })),
      ]
        .map((p) => ({
          ...p,
          name: p.tenancy ? primaryTenant(p.tenancy) : "Unknown tenancy",
          address: p.tenancy ? tenancyAddress(p.tenancy) : "—",
          monthOwing: p.c ? owing(p.c.outstanding) : 0,
          totalOwing: owing(p.balance?.balance),
        }))
        .map((p) => ({ ...p, behind: cents(p.monthOwing) > 0 || cents(p.totalOwing) > 0 }))
        .sort((a, b) => String(a.address).localeCompare(String(b.address)) || String(a.name).localeCompare(String(b.name))),
    };
  }, [collection, balances, tenancies]);

  const toggle = (id) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="stack" style={{ gap: 24 }}>
      <RentHead title="Rent" intro="Rent charged and collected each month, by property. Rent is on time if it's in by the 7th." />
      <RentNav current="/admin/rent" unmatched={unmatched} />

      <div className="filters">
        <div className="field" style={{ flex: "0 1 220px" }}>
          <label htmlFor="rent-month">Month</label>
          <input id="rent-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <p className="small" style={{ flex: "1 1 240px", margin: 0 }}>
          Opening a month adds any missing rent charges for it.
        </p>
      </div>

      {error ? <div className="warnbox">{error}</div> : null}

      <div className="rent-stats" aria-live="polite">
        {[
          ["Expected", totals.due],
          ["Collected", totals.paid],
          ["Collected by the 7th", totals.by7],
          ["Outstanding", totals.outstanding],
        ].map(([label, value]) => (
          <div key={label} className="stat">
            <span className="stat-label">{label}</span>
            <span className={`stat-value num${label === "Outstanding" && value > 0 && pastSeventh ? " is-late" : ""}`}>
              {loading ? "…" : money(value)}
            </span>
          </div>
        ))}
      </div>

      <section className="boxed stack" aria-labelledby="sec-collection">
        <h2 id="sec-collection" className="sec-title">
          {monthLabel(`${month}-01`)} by property
        </h2>
        {loading ? (
          <p className="small">Loading rent…</p>
        ) : !groups.length ? (
          <p className="small">No rent is charged for this month yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table rent-table">
              <thead>
                <tr>
                  <th scope="col">Property</th>
                  <th scope="col" className="r">Expected</th>
                  <th scope="col" className="r">Collected</th>
                  <th scope="col" className="r">By the 7th</th>
                  <th scope="col" className="r">Outstanding</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => {
                  const [label, cls] = collectionStatus(g);
                  const isOpen = open.has(g.property.id);
                  const late = pastSeventh && g.outstanding > 0;
                  return (
                    <Fragment key={g.property.id}>
                      <tr className={late ? "late-row" : undefined}>
                        <td className="addr">
                          <button
                            type="button"
                            className="expand-btn"
                            aria-expanded={isOpen}
                            aria-controls={`units-${g.property.id}`}
                            onClick={() => toggle(g.property.id)}
                          >
                            <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span> {g.property.address}
                            <span className="visually-hidden"> — show tenancies</span>
                          </button>
                        </td>
                        <td className="r num">{money(g.due)}</td>
                        <td className="r num">{money(g.paid)}</td>
                        <td className="r num">{money(g.by7)}</td>
                        <td className="r num">{money(g.outstanding)}</td>
                        <td>
                          <span className={`pill ${cls}`}>{label}</span>
                        </td>
                      </tr>
                      {isOpen ? (
                        <tr id={`units-${g.property.id}`} className="nested-row">
                          <td colSpan={6}>
                            <TenancyRows items={g.items} pastSeventh={pastSeventh} />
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
      </section>

      <TenantsPaid
        month={month}
        loading={loading}
        people={people}
        who={who}
        setWho={setWho}
        how={how}
        setHow={setHow}
        find={find}
        setFind={setFind}
        copied={copied}
        setCopied={setCopied}
        setMonth={setMonth}
        utilOwing={state.utilOwing || {}}
      />

      <section className="boxed stack" aria-labelledby="sec-arrears">
        <h2 id="sec-arrears" className="sec-title">
          Arrears
        </h2>
        <p className="small">Every tenancy that owes rent across all months, largest first. Utilities are tracked separately below.</p>
        {loading ? (
          <p className="small">Loading…</p>
        ) : !arrears.length ? (
          <p className="small">Nobody is behind. Nice.</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Tenant</th>
                  <th scope="col">Rental unit</th>
                  <th scope="col">Last paid</th>
                  <th scope="col" className="r">Rent owing</th>
                  {Object.keys(state.utilOwing || {}).length ? <th scope="col" className="r">Utilities owing</th> : null}
                  <th scope="col">Credit reporting</th>
                </tr>
              </thead>
              <tbody>
                {arrears.map((a) => (
                  <tr key={a.tenancy_id}>
                    <td className="addr">{a.tenancy ? primaryTenant(a.tenancy) : "Unknown tenancy"}</td>
                    <td>
                      {a.tenancy?.unit ? (
                        <Link href={`/admin/units/${a.tenancy.unit.id}`}>{tenancyAddress(a.tenancy)}</Link>
                      ) : (
                        "—"
                      )}
                      {a.tenancy?.status === "ended" ? <span className="small"> · moved out</span> : null}
                    </td>
                    <td>{shortDate(a.last_paid_on)}</td>
                    <td className="r num owing">{money(a.balance)}</td>
                    {Object.keys(state.utilOwing || {}).length ? (
                      <td className="r num">{state.utilOwing[a.tenancy_id] ? money(state.utilOwing[a.tenancy_id]) : "—"}</td>
                    ) : null}
                    <td>
                      {a.tenancy ? (
                        <FrontLobbyReport
                          tenancy={a.tenancy}
                          balance={a.balance}
                          lastPaid={a.last_paid_on}
                          lastReported={state.lastReported?.[a.tenancy_id]}
                          onReported={(at) => setState((s) => ({ ...s, lastReported: { ...(s.lastReported || {}), [a.tenancy_id]: at } }))}
                        />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <RentUtilities tenancies={state.tenancies} refreshKey={month} />

      <CreditReports arrears={arrears} balances={state.balances} tenancies={state.tenancies} refreshKey={state.lastReported} />
    </div>
  );
}

// Paid vs in arrears, one row per tenant, so staff can update PayProp quickly.
function TenantsPaid({ month, loading, people: everyone, who, setWho, how, setHow, find, setFind, copied, setCopied, setMonth, utilOwing = {} }) {
  const showUtil = Object.keys(utilOwing).length > 0;
  // PayProp credit notes for rent paid outside PayProp (0116): this month's per row, earlier months as a to-do line.
  const [credits, setCredits] = useState({ off: false, groups: new Map() });
  const [creditKey, setCreditKey] = useState(0);
  const [creditBusy, setCreditBusy] = useState("");
  const [creditMsg, setCreditMsg] = useState("");
  const backFrom = (() => {
    const d = new Date(`${month}-01T12:00:00`);
    d.setMonth(d.getMonth() - 3);
    return d.toISOString().slice(0, 7);
  })();
  useEffect(() => {
    loadCredits(backFrom).then(setCredits);
  }, [backFrom, creditKey]);
  const credit = (tenancyId) => credits.groups.get(`${tenancyId}|${month}`);
  // Who on a shared lease has paid this month (tenants who send their share separately).
  const [paidBy, setPaidBy] = useState(new Map());
  useEffect(() => {
    (async () => {
      const start = `${month}-01`;
      const d = new Date(`${start}T12:00:00`);
      d.setMonth(d.getMonth() - 1);
      const { data } = await getBrowserClient()
        .from("payments")
        .select("tenancy_id, amount, payer_name, received_on, period")
        .eq("status", "matched")
        .eq("kind", "rent")
        .gte("received_on", d.toISOString().slice(0, 10));
      const m = new Map();
      for (const p of data || []) {
        const got = String(p.received_on).slice(0, 7);
        const per = String(p.period || "").slice(0, 7);
        if ((per && per > got ? per : got) !== month) continue;
        if (!m.has(p.tenancy_id)) m.set(p.tenancy_id, []);
        m.get(p.tenancy_id).push(p);
      }
      setPaidBy(m);
    })();
  }, [month, creditKey]);
  const nameWords = (x) => String(x || "").toLowerCase().replace(/[^a-z\s'-]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  function whoPaid(p) {
    const people = p.tenancy?.tenancy_tenants || [];
    if (people.length < 2) return null;
    const pays = paidBy.get(p.tenancy?.id) || [];
    const byPerson = people.map((t) => {
      const tw = new Set(nameWords(t.full_name));
      const mine = pays.filter((x) => nameWords(x.payer_name).filter((w) => tw.has(w)).length >= Math.min(2, tw.size));
      return { name: String(t.full_name || "").split(/\s+/)[0], paid: mine.reduce((n, x) => n + Number(x.amount || 0), 0) };
    });
    const matched = new Set();
    for (const t of people) {
      const tw = new Set(nameWords(t.full_name));
      pays.forEach((x, i) => nameWords(x.payer_name).filter((w) => tw.has(w)).length >= Math.min(2, tw.size) && matched.add(i));
    }
    const other = pays.filter((_, i) => !matched.has(i));
    return [
      ...byPerson.map((b) => (b.paid > 0 ? `${b.name} paid ${money(b.paid)}` : `${b.name}: nothing yet`)),
      ...other.map((x) => `${x.payer_name || "Someone"} paid ${money(x.amount)}`),
    ].join(" · ");
  }
  const earlier = [...credits.groups.values()].filter((g) => g.month < month && g.todo.length);
  const earlierByMonth = earlier.reduce((m, g) => ((m[g.month] = (m[g.month] || 0) + 1), m), {});
  const showCredit = OUTSIDE.includes(how);
  async function tick(g, value) {
    setCreditBusy(`${g.tenancy_id}|${g.month}`);
    const out = await markCredit(g, value);
    setCreditBusy("");
    if (out.error) return setCreditMsg(out.error);
    setCreditMsg("");
    setCreditKey((k) => k + 1);
  }
  const methodsOf = (p) => p.c?.methods || [];
  const methodsUsed = [...new Set(everyone.flatMap(methodsOf))].sort((a, b) =>
    String(methodText(a)).localeCompare(String(methodText(b)))
  );
  // Every word typed must appear in the tenants' names, address, unit, email, phone or PayProp reference.
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = (p) =>
    [
      p.name,
      p.address,
      p.tenancy?.payprop_reference,
      ...(p.tenancy?.tenancy_tenants || []).flatMap((t) => [t.full_name, t.email, t.phone, String(t.phone || "").replace(/\D/g, "")]),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  const people = everyone
    .filter((p) => (!how ? true : how === "none" ? !methodsOf(p).length : methodsOf(p).includes(how)))
    .filter((p) => !words.length || words.every((w) => haystack(p).includes(w)));
  const isPartly = (p) => p.behind && cents(p.c?.paid) > 0 && cents(p.monthOwing) > 0;
  const paid = people.filter((p) => !p.behind);
  const partly = people.filter(isPartly);
  const behind = people.filter((p) => p.behind);
  const shown = who === "paid" ? paid : who === "partly" ? partly : who === "arrears" ? behind : people;

  async function copy() {
    const lines = [
      ["Tenant", "Rental unit", "Paid by", `${monthLabel(`${month}-01`)} owing`, "Total owing", "Last paid"].join("\t"),
      ...shown.map((p) =>
        [
          p.name,
          p.address,
          methodsOf(p).map((m) => methodText(m)).join(", "),
          p.monthOwing.toFixed(2),
          p.totalOwing.toFixed(2),
          p.balance?.last_paid_on || p.c?.last_paid_on || "",
        ].join("\t")
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(`Copied ${shown.length} row${shown.length === 1 ? "" : "s"}. Paste into a spreadsheet or email.`);
    } catch {
      setCopied("Your browser blocked copying. Select the table and copy it instead.");
    }
  }

  return (
    <section className="boxed stack" aria-labelledby="sec-tenants-paid">
      <div className="sec-head">
        <h2 id="sec-tenants-paid" className="sec-title" style={{ margin: 0 }}>
          Tenants: Paid or in Arrears
        </h2>
        <div className="seg" role="group" aria-label="Show tenants">
          {[
            ["all", `All (${people.length})`],
            ["paid", `Paid (${paid.length})`],
            ["partly", `Partly paid (${partly.length})`],
            ["arrears", `In arrears (${behind.length})`],
          ].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={who === k} onClick={() => (setWho(k), setCopied(""))}>
              {label}
            </button>
          ))}
        </div>
        <div className="field" style={{ minWidth: 200, flex: "1 1 200px" }}>
          <label htmlFor="tp-find" className="visually-hidden">
            Search tenants
          </label>
          <input
            id="tp-find"
            type="search"
            value={find}
            onChange={(e) => (setFind(e.target.value), setCopied(""))}
            placeholder="Search name, address, email, phone…"
          />
        </div>
        <div className="field" style={{ minWidth: 180 }}>
          <label htmlFor="tp-how" className="visually-hidden">
            How they paid
          </label>
          <select id="tp-how" value={how} onChange={(e) => (setHow(e.target.value), setCopied(""))}>
            <option value="">Any way they paid</option>
            {methodsUsed.map((m) => (
              <option key={m} value={m}>
                {methodText(m)}
              </option>
            ))}
            <option value="none">No payment this month</option>
          </select>
        </div>
        <button type="button" className="btn ghost sm" onClick={copy} disabled={loading || !shown.length}>
          Copy list
        </button>
      </div>
      <p className="small" style={{ margin: 0 }}>
        Paid means {monthLabel(`${month}-01`)} rent is in full and nothing is owing from earlier months. Partly paid means some of this
        month&apos;s rent is in (for example one tenant on a shared lease has paid their share). In arrears means anything is owing, this month or
        earlier (including tenants who have moved out, and partly paid).
      </p>
      {copied ? (
        <p className="small" role="status" style={{ margin: 0 }}>
          {copied}
        </p>
      ) : null}
      {credits.off ? (
        <p className="small" style={{ margin: 0 }}>Run migration 0116 to tick off PayProp credit notes here.</p>
      ) : showCredit ? (
        <p className="small" style={{ margin: 0 }}>
          The PayProp column is for tenants who paid outside PayProp: once you&apos;ve issued the credit note in PayProp, click Credit Note Done (or
          Not needed if they aren&apos;t in PayProp).
        </p>
      ) : null}
      {earlier.length ? (
        <div className="warnbox" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <span>
            {earlier.length} PayProp credit note{earlier.length === 1 ? "" : "s"} still to do from earlier months:
          </span>
          {Object.entries(earlierByMonth)
            .sort()
            .map(([m, n]) => (
              <button key={m} type="button" className="link-btn" onClick={() => (setMonth(m), setHow(""), setWho("all"))}>
                {monthLabel(`${m}-01`)} ({n})
              </button>
            ))}
        </div>
      ) : null}
      {creditMsg ? <span className="small err">{creditMsg}</span> : null}
      {loading ? (
        <p className="small">Loading…</p>
      ) : !shown.length ? (
        <p className="small">
          {words.length || how
            ? "No tenants match your search."
            : who === "arrears"
              ? "Nobody is behind."
              : who === "partly"
                ? "Nobody has partly paid."
              : who === "paid"
                ? "Nobody has paid in full yet."
                : "No tenants this month."}
        </p>
      ) : (
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Tenant</th>
                <th scope="col">Rental unit</th>
                <th scope="col" className="r">Due this month</th>
                <th scope="col" className="r">Paid this month</th>
                <th scope="col">Paid by</th>
                <th scope="col" className="r">Owing this month</th>
                <th scope="col" className="r">Total owing</th>
                {showUtil ? <th scope="col" className="r">Utilities owing</th> : null}
                <th scope="col">Last paid</th>
                <th scope="col">Status</th>
                {showCredit || shown.some((p) => credit(p.tenancy?.id)?.todo.length) ? <th scope="col">PayProp</th> : null}
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td className="addr">
                    {p.name}
                    {whoPaid(p) ? <span className="small sub-line">{whoPaid(p)}</span> : null}
                  </td>
                  <td>
                    {p.tenancy?.unit ? <Link href={`/admin/units/${p.tenancy.unit.id}`}>{p.address}</Link> : p.address}
                    {p.tenancy?.status === "ended" ? <span className="small"> · moved out</span> : null}
                  </td>
                  <td className="r num">{p.c ? money(p.c.due) : "—"}</td>
                  <td className="r num">{p.c ? money(p.c.paid) : "—"}</td>
                  <td className="small">{methodsOf(p).map((m) => methodText(m)).join(", ") || "—"}</td>
                  <td className={`r num${cents(p.monthOwing) > 0 ? " owing" : ""}`}>{money(p.monthOwing)}</td>
                  <td className={`r num${cents(p.totalOwing) > 0 ? " owing" : ""}`}>{money(p.totalOwing)}</td>
                  {showUtil ? (
                    <td className={`r num${cents(utilOwing[p.tenancy?.id] || 0) > 0 ? " owing" : ""}`}>{utilOwing[p.tenancy?.id] ? money(utilOwing[p.tenancy.id]) : "—"}</td>
                  ) : null}
                  <td>{shortDate(p.balance?.last_paid_on || p.c?.last_paid_on) || "—"}</td>
                  <td>
                    <span className={`pill ${!p.behind ? "cs-full" : isPartly(p) ? "cs-partial" : "cs-none"}`}>
                      {!p.behind ? "Paid" : isPartly(p) ? "Partly paid" : "In arrears"}
                    </span>
                  </td>
                  {showCredit || shown.some((x) => credit(x.tenancy?.id)?.todo.length) ? (
                    <td>
                      {(() => {
                        const g = credit(p.tenancy?.id);
                        if (!g) return <span className="small">—</span>;
                        const busyNow = creditBusy === `${g.tenancy_id}|${g.month}`;
                        if (!g.todo.length)
                          return (
                            <span className="small" style={{ whiteSpace: "nowrap" }}>
                              {g.notNeeded ? "Not needed" : "✓ Credit note done"}
                              {g.doneAt ? ` ${shortDate(String(g.doneAt).slice(0, 10))}` : ""}{" "}
                              <button type="button" className="link-btn small" onClick={() => tick(g, null)} disabled={busyNow}>
                                Undo
                              </button>
                            </span>
                          );
                        return (
                          <span style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                            <button type="button" className="btn primary sm" style={{ whiteSpace: "nowrap" }} onClick={() => tick(g, "done")} disabled={busyNow}>
                              Credit Note Done
                            </button>
                            <button type="button" className="link-btn small" onClick={() => tick(g, "not_needed")} disabled={busyNow}>
                              Not needed
                            </button>
                          </span>
                        );
                      })()}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function TenancyRows({ items, pastSeventh }) {
  return (
    <div className="table-scroll">
      <table className="admin-table nested-table">
        <thead>
          <tr>
            <th scope="col">Unit</th>
            <th scope="col">Primary tenant</th>
            <th scope="col" className="r">Due</th>
            <th scope="col" className="r">Paid</th>
            <th scope="col" className="r">By the 7th</th>
            <th scope="col">Last paid</th>
            <th scope="col">Methods</th>
            <th scope="col" className="r">This month</th>
            <th scope="col" className="r">Total balance</th>
          </tr>
        </thead>
        <tbody>
          {items.map(({ c, tenancy, balance }) => {
            const out = owing(c.outstanding);
            return (
              <tr key={c.tenancy_id} className={pastSeventh && out > 0 ? "late-row" : undefined}>
                <td>
                  {tenancy?.unit ? <Link href={`/admin/units/${tenancy.unit.id}`}>{tenancy.unit.label}</Link> : "—"}
                </td>
                <td>{tenancy ? primaryTenant(tenancy) : "—"}</td>
                <td className="r num">{money(c.due)}</td>
                <td className="r num">{money(c.paid)}</td>
                <td className="r num">{money(c.paid_by_7th)}</td>
                <td>{shortDate(c.last_paid_on)}</td>
                <td>{(c.methods || []).map((m) => methodText(m)).join(", ") || "—"}</td>
                <td className={`r num${out > 0 ? " owing" : ""}`}>{money(out)}</td>
                <td className={`r num${cents(balance?.balance) > 0 ? " owing" : ""}`}>{money(balance?.balance)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
