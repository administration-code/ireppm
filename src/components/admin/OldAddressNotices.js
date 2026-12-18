"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";

const REASON = { staff: "Stopped by staff", paid_new_address: "Paid to payment@ireppm.ca", replied: "Replied" };
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "");

// Staff: tenants getting the daily "Send rent to payment@ireppm.ca" notice (sent by a scheduled task).
// tenancyId: just that tenancy (unit page). Otherwise the whole list.
export default function OldAddressNotices({ tenancyId = null }) {
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    let q = getBrowserClient()
      .from("etransfer_notice_list")
      .select("tenancy_id, first_name, email, active, started_on, stopped_at, stop_reason, note, tenancy:tenancies(unit_id)")
      .order("active", { ascending: false })
      .order("started_on", { ascending: false });
    if (tenancyId) q = q.eq("tenancy_id", tenancyId);
    const { data, error } = await q;
    setRows(error ? [] : data || []);
  }, [tenancyId]);
  useEffect(() => {
    load();
  }, [load]);

  async function stop(r) {
    if (!window.confirm(`Stop the daily e-Transfer address notices to ${r.first_name || r.email}?`)) return;
    const sb = getBrowserClient();
    const { data: u } = await sb.auth.getUser();
    const { error } = await sb
      .from("etransfer_notice_list")
      .update({ active: false, stopped_at: new Date().toISOString(), stop_reason: "staff", stopped_by: u?.user?.id || null })
      .eq("tenancy_id", r.tenancy_id);
    setMsg(error ? "That didn't save. Try again." : `Stopped. ${r.first_name || r.email} won't get the notice from the next run.`);
    load();
  }

  const shown = (rows || []).filter((r) => (tenancyId ? r.active : true));
  if (!shown.length) return null;
  if (tenancyId) {
    const r = shown[0];
    return (
      <div className="warnbox small" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <span>
          Getting the daily &quot;Send rent to payment@ireppm.ca&quot; notice since {day(r.started_on)} ({r.email}). It stops on its own when their next e-Transfer arrives
          at payment@ireppm.ca.
        </span>
        <button type="button" className="btn sm" onClick={() => stop(r)}>
          Stop Reminders
        </button>
        {msg ? <span role="status">{msg}</span> : null}
      </div>
    );
  }
  return (
    <section className="boxed stack" aria-labelledby="sec-oldaddr">
      <h2 id="sec-oldaddr" className="sec-title">
        Daily Old-Address Notices
      </h2>
      <p className="small" style={{ margin: 0 }}>
        Tenants who sent rent to the old address get an URGENT notice each business day until they reply, until their next e-Transfer arrives at
        payment@ireppm.ca (automatic), or until you click Stop Reminders.
      </p>
      <ul className="req-list">
        {shown.map((r) => (
          <li key={r.tenancy_id} className="req" style={{ padding: "8px 12px" }}>
            <div className="req-top" style={{ alignItems: "center" }}>
              <span>
                <b>{r.first_name || r.email}</b> · {r.note || ""} · {r.email}
                <span className="small sub-line">
                  {r.active ? `Getting the notice since ${day(r.started_on)}` : `${REASON[r.stop_reason] || "Stopped"} ${day(r.stopped_at)}`}
                </span>
              </span>
              <span className="req-actions">
                {r.tenancy?.unit_id ? (
                  <Link className="small" href={`/admin/units/${r.tenancy.unit_id}`}>
                    Unit
                  </Link>
                ) : null}
                {r.active ? (
                  <button type="button" className="btn sm" onClick={() => stop(r)}>
                    Stop Reminders
                  </button>
                ) : null}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {msg ? (
        <p className="small ok" role="status" style={{ margin: 0 }}>
          {msg}
        </p>
      ) : null}
    </section>
  );
}
