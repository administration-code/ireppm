"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";

const STATUS = {
  active: { label: "On PAD", cls: "us-leased", order: 0 },
  submitted: { label: "Form received: set up in PayProp", cls: "us-applicant", order: 1 },
  waiting: { label: "Waiting for signature", cls: "us-applicant", order: 2 },
  none: { label: "Not signed up", cls: "as-withdrawn", order: 3 },
};
const FILTERS = [
  ["all", "All"],
  ["active", "On PAD"],
  ["submitted", "To Set Up"],
  ["waiting", "Waiting"],
  ["none", "Not Signed Up"],
];
const day = (iso) => (iso ? new Date(String(iso).length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "");

// Staff: who pays rent by PayProp pre-authorized debit (PAD), who has sent a form, and who hasn't signed up.
// Rent-collecting tenancies only (not leasing-only or maintenance-only), practice property left out.
export default function PadEnrolment() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");

  useEffect(() => {
    (async () => {
      const sb = getBrowserClient();
      const [t, sig, docs] = await Promise.all([
        sb
          .from("tenancies")
          .select(
            "id, status, rent, rent_due_day, collects_rent, pad_status, pad_active_since, pad_set_up_by_name, unit:units!inner(id, label, management_type, property:properties!inner(address, archived, is_practice, management_package)), tenancy_tenants(full_name, email, profile_id, is_primary)"
          )
          .in("status", ["active", "notice", "upcoming"]),
        sb.from("signature_requests").select("tenancy_id, status, sent_at").eq("kind", "PAD").in("status", ["draft", "sent", "delivered"]),
        sb.from("banking_documents").select("tenancy_id, submitted_at").eq("kind", "pad").is("set_up_at", null),
      ]);
      if (t.error) return setError(/pad_status/.test(t.error.message || "") ? "Run migration 0137 first." : "Couldn't load tenancies.");
      const open = new Map((sig.data || []).map((s) => [s.tenancy_id, s]));
      const received = new Map((docs.data || []).map((d) => [d.tenancy_id, d]));
      setRows(
        (t.data || [])
          .filter((x) => {
            const p = x.unit?.property;
            return p && !p.archived && !p.is_practice && p.management_package !== "leasing_only" && x.unit.management_type !== "leasing_only" && x.collects_rent !== false;
          })
          .map((x) => {
            const status = x.pad_status === "active" ? "active" : x.pad_status === "submitted" || received.has(x.id) ? "submitted" : open.has(x.id) ? "waiting" : "none";
            const people = [...(x.tenancy_tenants || [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
            return {
              id: x.id,
              unitId: x.unit.id,
              place: [x.unit.property.address, x.unit.label].filter(Boolean).join(", "),
              tenants: people.map((p) => p.full_name).filter(Boolean).join(", ") || "—",
              portal: people.some((p) => p.profile_id),
              rent: Number(x.rent) || 0,
              status,
              since: status === "active" ? x.pad_active_since : status === "submitted" ? received.get(x.id)?.submitted_at : status === "waiting" ? open.get(x.id)?.sent_at : null,
              upcoming: x.status === "upcoming",
            };
          })
          .sort((a, b) => STATUS[a.status].order - STATUS[b.status].order || a.place.localeCompare(b.place, "en", { numeric: true }))
      );
    })();
  }, []);

  const counts = useMemo(() => {
    const c = { all: 0, active: 0, submitted: 0, waiting: 0, none: 0, rentOnPad: 0, rentAll: 0 };
    for (const r of rows || []) {
      c.all += 1;
      c[r.status] += 1;
      c.rentAll += r.rent;
      if (r.status === "active") c.rentOnPad += r.rent;
    }
    return c;
  }, [rows]);

  if (error) return <div className="warnbox">{error}</div>;
  if (!rows) return <p className="small">Loading…</p>;
  const shown = filter === "all" ? rows : rows.filter((r) => r.status === filter);
  const money = (n) => n.toLocaleString("en-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 });

  return (
    <div className="stack" style={{ gap: 16 }}>
      <p style={{ margin: 0 }}>
        <b>
          {counts.active} of {counts.all}
        </b>{" "}
        rent-paying tenancies are on PAD ({money(counts.rentOnPad)} of {money(counts.rentAll)} monthly rent).{" "}
        {counts.submitted ? `${counts.submitted} form${counts.submitted === 1 ? "" : "s"} to set up in PayProp. ` : ""}
        {counts.waiting ? `${counts.waiting} waiting for the tenant to sign. ` : ""}
        Sign-ups in by January 15 start February 1, 2027.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} role="group" aria-label="Show">
        {FILTERS.map(([k, l]) => (
          <button key={k} type="button" aria-pressed={filter === k} className={`btn ${filter === k ? "primary" : "ghost"} sm`} onClick={() => setFilter(k)}>
            {l} ({counts[k]})
          </button>
        ))}
      </div>
      <div className="table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Unit</th>
              <th scope="col">Tenants</th>
              <th scope="col" className="r">
                Rent
              </th>
              <th scope="col">PAD</th>
              <th scope="col">Since</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/admin/units/${r.unitId}#pad`}>{r.place}</Link>
                  {r.upcoming ? <span className="small"> · upcoming</span> : null}
                </td>
                <td>
                  {r.tenants}
                  {!r.portal && r.status === "none" ? <span className="small"> · no portal account (start the form from the unit page)</span> : null}
                </td>
                <td className="r num">{money(r.rent)}</td>
                <td>
                  <span className={`pill ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                </td>
                <td style={{ whiteSpace: "nowrap" }}>{day(r.since)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!shown.length ? <p className="small">None.</p> : null}
    </div>
  );
}
