"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";

// "PAD" badge for a tenancy paying by PayProp pre-authorized debit (0137). Quietly nothing before the migration.
export default function PadBadge({ tenancyId }) {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let live = true;
    if (!tenancyId) return;
    getBrowserClient()
      .from("tenancies")
      .select("pad_status")
      .eq("id", tenancyId)
      .maybeSingle()
      .then(({ data, error }) => live && !error && setStatus(data?.pad_status || null));
    return () => {
      live = false;
    };
  }, [tenancyId]);
  if (!status) return null;
  return (
    <a href="#pad" className={`pill ${status === "active" ? "us-leased" : "us-applicant"}`} title={status === "active" ? "Rent paid by pre-authorized debit" : "PAD form received, not set up yet"}>
      {status === "active" ? "PAD" : "PAD Pending"}
    </a>
  );
}
