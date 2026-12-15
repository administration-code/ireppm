"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { NO_FEE_REASONS } from "./LeasingFeeHelper";

// Unit page: whether a leasing fee is charged for this tenancy (0125). "No leasing fee" stops the daily
// job adding one; deleting a tenancy's leasing fee sets it automatically.
export default function LeasingFeeSetting({ tenancyId }) {
  const [value, setValue] = useState(undefined);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let alive = true;
    getBrowserClient()
      .from("tenancies")
      .select("no_leasing_fee")
      .eq("id", tenancyId)
      .maybeSingle()
      .then(({ data, error }) => alive && setValue(error ? null : data?.no_leasing_fee || ""));
    return () => {
      alive = false;
    };
  }, [tenancyId]);
  if (value === undefined || value === null) return null;
  async function save(v) {
    setMsg("");
    const { error } = await getBrowserClient().from("tenancies").update({ no_leasing_fee: v || null }).eq("id", tenancyId);
    if (error) return setMsg("That didn't save.");
    setValue(v);
    setMsg("Saved.");
  }
  return (
    <div>
      <dt>Leasing fee</dt>
      <dd>
        <select aria-label="Leasing fee" value={value} onChange={(e) => save(e.target.value)} style={{ width: "100%", maxWidth: "100%", minWidth: 0 }} title="Charged: added automatically when first and last are in">
          <option value="">Charged</option>
          {Object.entries(NO_FEE_REASONS).map(([k, v]) => (
            <option key={k} value={k}>
              None: {v}
            </option>
          ))}
        </select>
        {msg ? <span className="small"> {msg}</span> : null}
      </dd>
    </div>
  );
}
