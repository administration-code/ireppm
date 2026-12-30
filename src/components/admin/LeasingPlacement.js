"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { prettyDate, sortTenants } from "@/lib/admin-properties";

async function call(body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/admin/placed", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: JSON.stringify(body),
  }).catch(() => null);
  const out = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok) throw new Error(out.error || "That didn't save. Try again.");
  return out;
}

// Leasing-only units (0138): a button to mark the tenancy "Placed (leasing only)" once the lease is signed and
// the leasing fee is recorded, and, once placed, a card with the tenancy kept on file.
export function MarkPlaced({ tenancy, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function place() {
    if (!window.confirm("Mark this tenancy as Placed (leasing only)? It leaves the Tenants list, rent pages, PAD, Today and notice lists, and its tenants get no automated email. It stays on this page.")) return;
    setBusy(true);
    setError("");
    try {
      await call({ action: "place", tenancy_id: tenancy.id });
      onChanged?.();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }
  return (
    <section className="boxed stack" aria-label="Leasing only">
      <h2 className="sub-title" style={{ margin: 0 }}>
        Leasing Only
      </h2>
      <p className="small" style={{ margin: 0 }}>
        IRep leased this unit; the landlord manages it and collects the rent. Once the lease is signed and the leasing fee is recorded, mark
        the tenancy as placed (this also happens automatically overnight).
      </p>
      <div className="req-actions">
        <button type="button" className="btn ghost sm" onClick={place} disabled={busy}>
          {busy ? "Saving…" : "Mark as Placed (Leasing Only)"}
        </button>
        {error ? (
          <span className="small" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </section>
  );
}

export function PlacedTenancy({ tenancy, onChanged }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    getBrowserClient()
      .from("tenancies")
      .select("placed_at, placed_by_name")
      .eq("id", tenancy.id)
      .maybeSingle()
      .then(({ data }) => setInfo(data || {}));
  }, [tenancy.id]);
  async function undo() {
    if (!window.confirm("Put this tenancy back on the working lists (Tenants, rent, notices, emails)?")) return;
    setBusy(true);
    setError("");
    try {
      await call({ action: "unplace", tenancy_id: tenancy.id });
      onChanged?.();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }
  const people = sortTenants(tenancy.tenancy_tenants || []);
  return (
    <section className="boxed stack" aria-label="Placed tenancy">
      <div className="req-top" style={{ alignItems: "center" }}>
        <h2 className="sec-title" style={{ margin: 0 }}>
          Placed Tenancy
        </h2>
        <span className="pill us-leased">Placed (leasing only)</span>
      </div>
      <dl className="kv">
        <dt>Tenants</dt>
        <dd>{people.map((p) => p.full_name).join(", ") || "—"}</dd>
        <dt>Lease</dt>
        <dd>
          {prettyDate(tenancy.start_date)}
          {tenancy.end_date ? ` to ${prettyDate(tenancy.end_date)}` : " (month to month)"}
        </dd>
        <dt>Rent</dt>
        <dd>{tenancy.rent ? `${money(tenancy.rent)} a month, paid to the landlord` : "—"}</dd>
        <dt>Placed</dt>
        <dd>
          {info?.placed_at ? prettyDate(info.placed_at.slice(0, 10)) : "—"}
          {info?.placed_by_name ? ` (${info.placed_by_name})` : ""}
        </dd>
      </dl>
      <p className="small" style={{ margin: 0 }}>
        IRep&apos;s part is done: this tenancy isn&apos;t on the working lists and its tenants get no automated email. The lease, application and
        leasing fee stay on file below if the landlord asks us to re-lease.
      </p>
      <div className="req-actions">
        <button type="button" className="btn ghost sm" onClick={undo} disabled={busy}>
          Undo: Back to Working Lists
        </button>
        {error ? (
          <span className="small" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </section>
  );
}
