"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import {
  ASSIGNEES,
  CATEGORIES,
  COMPLAINT_SELECT,
  OPEN_STATUSES,
  REPEAT_DAYS,
  STATUSES,
  VIA,
  aboutText,
  repeatUnits,
  when,
  whereText,
  whoComplained,
} from "@/lib/complaints";

// One row of the complaints list (used on the Complaints page and the tenant, unit and property pages).
export function ComplaintRow({ c, repeat, role }) {
  return (
    <li className={`req${c.severity === "urgent" && OPEN_STATUSES.includes(c.status) ? " cmp-row-urgent" : ""}`}>
      {role ? <span className="eyebrow" style={{ fontSize: ".7rem" }}>{role}</span> : null}
      <div className="req-top">
        <Link href={`/admin/complaints/${c.id}`}>
          <b>
            {CATEGORIES[c.category]}: {whereText(c) || "No property"}
          </b>
        </Link>
        <span className="row" style={{ gap: 6 }}>
          {VIA[c.submitted_via] ? <span className="pill sub">{VIA[c.submitted_via]}</span> : null}
          {c.severity === "urgent" ? <span className="pill cmp-urgent">Urgent</span> : null}
          {repeat ? <span className="pill cmp-repeat" title={`${repeat} complaints about this unit in ${REPEAT_DAYS} days`}>Repeat</span> : null}
          <span className={`pill cmp-${c.status}`}>{STATUSES[c.status]}</span>
        </span>
      </div>
      <span className="small">
        {when(c.received_at)} · From {whoComplained(c)} · About {aboutText(c)}
        {c.assignee ? ` · ${ASSIGNEES[c.assignee]}` : " · Not assigned"}
        {c.share_with_landlord ? " · Shared with landlord" : ""}
      </span>
      {c.description ? <p className="small" style={{ margin: "4px 0 0" }}>{c.description.length > 220 ? `${c.description.slice(0, 217)}…` : c.description}</p> : null}
    </li>
  );
}

const SCOPES = { open: "Open", urgent: "Urgent", repeat: "Repeat", all: "All" };

export default function ComplaintsBoard() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [scope, setScope] = useState("open");
  const [assignee, setAssignee] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    getBrowserClient()
      .from("complaints")
      .select(COMPLAINT_SELECT)
      .order("received_at", { ascending: false })
      .limit(1000)
      .then(({ data, error: err }) => {
        if (err) setError(/does not exist/i.test(err.message) ? "Run migration 0121 to switch on the complaints log." : "We couldn't load complaints. Refresh to try again.");
        setRows(data || []);
      });
  }, []);

  const repeats = useMemo(() => repeatUnits(rows || []), [rows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rows || []).filter((c) => {
      if (scope === "open" && !OPEN_STATUSES.includes(c.status)) return false;
      if (scope === "urgent" && !(c.severity === "urgent" && OPEN_STATUSES.includes(c.status))) return false;
      if (scope === "repeat" && !repeats.has(c.subject_unit_id)) return false;
      if (assignee && c.assignee !== assignee) return false;
      if (q) {
        const hay = [whoComplained(c), aboutText(c), whereText(c), c.description, CATEGORIES[c.category]].join(" ").toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }, [rows, scope, assignee, search, repeats]);

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="req-top" style={{ alignItems: "flex-end" }}>
        <div style={{ display: "grid", gap: 6 }}>
          <span className="eyebrow">Staff · Tenants</span>
          <h1 className="admin-title">Complaints</h1>
          <p className="small" style={{ margin: 0 }}>
            Complaints from tenants, neighbours and others, with what was done about each. Staff only: landlords see a complaint only when you tick Share with Landlord on it, and never who complained.
          </p>
        </div>
        <Link className="btn primary sm" href="/admin/complaints/new">
          Log a Complaint
        </Link>
      </div>
      <div className="row" style={{ gap: 12 }}>
        <div className="seg" role="group" aria-label="Show">
          {Object.entries(SCOPES).map(([k, v]) => (
            <button key={k} type="button" aria-pressed={scope === k} onClick={() => setScope(k)}>
              {v}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Assigned to">
          <button type="button" aria-pressed={!assignee} onClick={() => setAssignee("")}>
            Everyone
          </button>
          {Object.entries(ASSIGNEES).map(([k, v]) => (
            <button key={k} type="button" aria-pressed={assignee === k} onClick={() => setAssignee(k)}>
              {v}
            </button>
          ))}
        </div>
        <input type="search" aria-label="Search complaints" placeholder="Search name, address, description" value={search} onChange={(e) => setSearch(e.target.value)} style={{ padding: "8px 12px", border: "1px solid var(--line)", borderRadius: "var(--radius)", minWidth: 240 }} />
      </div>
      {error ? <div className="warnbox">{error}</div> : null}
      {rows === null ? (
        <p className="small">Loading…</p>
      ) : !shown.length ? (
        <p className="small">{scope === "open" ? "No open complaints." : "Nothing matches."}</p>
      ) : (
        <ul className="req-list">
          {shown.map((c) => (
            <ComplaintRow key={c.id} c={c} repeat={repeats.get(c.subject_unit_id) || 0} />
          ))}
        </ul>
      )}
    </div>
  );
}
