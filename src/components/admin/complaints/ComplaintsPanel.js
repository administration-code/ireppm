"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { COMPLAINT_SELECT, OPEN_STATUSES, REPEAT_DAYS, loadRepeatUnits } from "@/lib/complaints";
import { ComplaintRow } from "./ComplaintsBoard";

// Staff: complaints made by or about a tenancy, unit or property, with the repeat flag and an N5 shortcut.
export default function ComplaintsPanel({ tenancyId, unitId, propertyId, title = "Complaints" }) {
  const [rows, setRows] = useState(null);
  const [unitTenancy, setUnitTenancy] = useState(null);
  const [repeats, setRepeats] = useState(() => new Map());

  useEffect(() => {
    let live = true;
    (async () => {
      const sb = getBrowserClient();
      const ors = [];
      if (tenancyId) ors.push(`complainant_tenancy_id.eq.${tenancyId}`, `subject_tenancy_id.eq.${tenancyId}`);
      if (unitId) ors.push(`unit_id.eq.${unitId}`, `subject_unit_id.eq.${unitId}`);
      if (propertyId) {
        ors.push(`property_id.eq.${propertyId}`);
        const { data: us } = await sb.from("units").select("id").eq("property_id", propertyId);
        if (us?.length) ors.push(`subject_unit_id.in.(${us.map((u) => u.id).join(",")})`);
      }
      if (!ors.length) return;
      const { data, error } = await sb.from("complaints").select(COMPLAINT_SELECT).or(ors.join(",")).order("received_at", { ascending: false }).limit(200);
      if (!live) return;
      setRows(error ? [] : data || []);
      if (!error) loadRepeatUnits().then((m) => live && setRepeats(m));
      if (unitId) {
        const { data: t } = await sb.from("tenancies").select("id").eq("unit_id", unitId).in("status", ["active", "notice"]).order("start_date", { ascending: false }).limit(1);
        if (live) setUnitTenancy(t?.[0]?.id || null);
      }
    })();
    return () => {
      live = false;
    };
  }, [tenancyId, unitId, propertyId]);

  if (!rows) return null;

  const role = (c) =>
    tenancyId
      ? c.complainant_tenancy_id === tenancyId && c.subject_tenancy_id === tenancyId
        ? ""
        : c.subject_tenancy_id === tenancyId
          ? "About them"
          : "They complained"
      : unitId
        ? c.subject_unit_id === unitId
          ? "About this unit"
          : "From this unit"
        : "";
  const unitRepeat = unitId ? repeats.get(unitId) || 0 : 0;
  const open = rows.filter((c) => OPEN_STATUSES.includes(c.status)).length;
  const newHref = `/admin/complaints/new${tenancyId ? `?tenancy=${tenancyId}` : unitId ? `?unit=${unitId}` : ""}`;

  return (
    <section id="complaints" className="stack" style={{ gap: 10 }}>
      <div className="req-top">
        <h2 className="sec-title" style={{ margin: 0 }}>
          {title} {rows.length ? <span className="small">({open} open, {rows.length} in all)</span> : null}
        </h2>
        <Link className="btn ghost sm" href={newHref}>
          Log a Complaint
        </Link>
      </div>
      {unitRepeat >= 2 ? (
        <div className="warnbox">
          Repeat: this unit is the subject of {unitRepeat} complaints in the last {REPEAT_DAYS} days.{" "}
          {unitTenancy ? <Link href={`/admin/signatures/new?kind=N5&tenancy=${unitTenancy}`}>Start an N5</Link> : "No current tenancy to serve an N5 on."}
        </div>
      ) : null}
      {rows.length ? (
        <ul className="req-list">
          {rows.map((c) => (
            <ComplaintRow key={c.id} c={c} role={role(c)} repeat={repeats.get(c.subject_unit_id) || 0} />
          ))}
        </ul>
      ) : (
        <p className="small">No complaints.</p>
      )}
    </section>
  );
}
