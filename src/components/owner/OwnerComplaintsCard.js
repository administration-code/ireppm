"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";

const CAT = {
  noise: "Noise",
  harassment: "Harassment or threats",
  safety: "Safety",
  cleanliness: "Cleanliness",
  guests: "Guests",
  parking: "Parking",
  smoking: "Smoking",
  pets: "Pets",
  damage: "Damage",
  other: "Other",
};
const ST = { open: "Open", in_progress: "In progress", resolved: "Resolved", escalated: "Escalated to N5/LTB", closed_no_action: "Closed" };

// Landlord portal: only complaints IRep staff chose to share, without who complained or staff notes.
export default function OwnerComplaintsCard() {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let alive = true;
    getBrowserClient()
      .rpc("owner_complaints")
      .then(({ data }) => alive && setRows(Array.isArray(data) ? data : []));
    return () => {
      alive = false;
    };
  }, []);
  if (!rows.length) return null;
  return (
    <section className="boxed stack" aria-labelledby="sec-own-cmp">
      <h2 id="sec-own-cmp" className="sec-title">
        Tenant Concerns
      </h2>
      <p className="small" style={{ margin: 0 }}>
        Concerns about your property that IRep is handling and has shared with you.
      </p>
      <ul className="req-list">
        {rows.map((r) => (
          <li key={r.id} className="req">
            <div className="req-top">
              <b>
                {CAT[r.category] || "Concern"}: {[r.address, r.unit && !/^whole/i.test(r.unit) ? r.unit : ""].filter(Boolean).join(", ")}
              </b>
              <span className="pill sub">{ST[r.status] || r.status}</span>
            </div>
            <span className="small">Received {shortDate(String(r.received_at).slice(0, 10))}</span>
            {r.description ? <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{r.description}</p> : null}
            {(r.updates || []).length ? (
              <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                {r.updates.map((u, i) => (
                  <li key={i}>
                    {shortDate(u.on)}: {u.text}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
