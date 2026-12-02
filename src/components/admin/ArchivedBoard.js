"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";

async function call(body) {
  const { data } = await getBrowserClient().auth.getSession();
  const res = await fetch("/api/admin/archive", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res) return { error: "Couldn't reach the server." };
  return res.json().catch(() => ({ error: "Something went wrong." }));
}

const day = (ts) => (ts ? shortDate(String(ts).slice(0, 10)) : "");

// Staff: archived landlords and properties, with Reinstate (nothing is deleted, so no re-onboarding).
export default function ArchivedBoard() {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const sb = getBrowserClient();
    const [{ data: owners, error }, { data: props }] = await Promise.all([
      sb.from("owners").select("id, name, email, archived_at, archive_note").not("archived_at", "is", null).order("name"),
      sb
        .from("properties")
        .select("id, address, city, archived_at, archived_with_owner, management_package, owner_id, owner:owners(name), units(id, tenancies(status, tenancy_tenants(full_name)))")
        .eq("archived", true)
        .order("address"),
    ]);
    if (error) return setD({ off: true });
    setD({ owners: owners || [], props: props || [] });
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function reinstate(kind, id, name) {
    if (!window.confirm(`Reinstate ${name}? ${kind === "owner" ? "Their archived properties come back too, and they" : "It comes back to the lists, and the landlord and tenants"} will get portal emails again.`)) return;
    setBusy(id);
    const out = await call({ kind, id, archive: false });
    setBusy("");
    if (out.error) return setMsg(out.error);
    setMsg(`${name} is reinstated.`);
    load();
  }

  if (!d) return <p className="small">Loading…</p>;
  const tenantsAt = (p) =>
    (p.units || [])
      .flatMap((u) => u.tenancies || [])
      .filter((t) => ["active", "notice", "upcoming"].includes(t.status))
      .flatMap((t) => (t.tenancy_tenants || []).map((x) => x.full_name))
      .filter(Boolean);
  const loose = (d.props || []).filter((p) => !d.owners?.some((o) => o.id === p.owner_id));

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="admin-head">
        <div>
          <p className="eyebrow">Staff · Landlords</p>
          <h1 className="admin-title">Archived</h1>
          <p className="small">
            Archived landlords and properties are hidden from the working lists, and the portal sends no email to them or the tenants at their properties.
            Nothing is deleted: Reinstate brings everything back as it was, so a returning landlord doesn&apos;t need to be onboarded again.
          </p>
        </div>
      </div>
      {d.off ? <div className="warnbox">Run migration 0114 to archive landlords.</div> : null}
      {msg ? <div className="okbox">{msg}</div> : null}

      <section className="boxed stack" aria-labelledby="ar-owners">
        <h2 id="ar-owners" className="sec-title">
          Landlords ({d.owners?.length || 0})
        </h2>
        {!d.owners?.length ? (
          <p className="small">No archived landlords. To archive one, open their page under Owners and click Archive Landlord.</p>
        ) : (
          <ul className="plain-list stack" style={{ gap: 12 }}>
            {d.owners.map((o) => {
              const theirs = d.props.filter((p) => p.owner_id === o.id);
              return (
                <li key={o.id} className="stack" style={{ gap: 4 }}>
                  <div className="req-top">
                    <span>
                      <Link href={`/admin/owners/${o.id}`}>
                        <b>{o.name}</b>
                      </Link>
                      <span className="small"> · archived {day(o.archived_at)}</span>
                    </span>
                    <button type="button" className="btn ghost sm" onClick={() => reinstate("owner", o.id, o.name)} disabled={busy === o.id}>
                      Reinstate
                    </button>
                  </div>
                  <span className="small">
                    {theirs.length
                      ? theirs.map((p) => `${p.address}${p.management_package === "leasing_only" ? " (leasing only)" : ""}${tenantsAt(p).length ? `: ${tenantsAt(p).join(", ")}` : ""}`).join(" · ")
                      : "No properties"}
                  </span>
                  {o.archive_note ? <span className="small">Note: {o.archive_note}</span> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="boxed stack" aria-labelledby="ar-props">
        <h2 id="ar-props" className="sec-title">
          Properties Archived on Their Own ({loose.length})
        </h2>
        {!loose.length ? (
          <p className="small">None.</p>
        ) : (
          <ul className="plain-list stack" style={{ gap: 10 }}>
            {loose.map((p) => (
              <li key={p.id} className="req-top">
                <span>
                  <Link href={`/admin/properties/${p.id}`}>
                    <b>{p.address}</b>
                  </Link>
                  <span className="small">
                    {p.owner?.name ? ` · ${p.owner.name}` : ""}
                    {p.archived_at ? ` · archived ${day(p.archived_at)}` : ""}
                  </span>
                </span>
                <button type="button" className="btn ghost sm" onClick={() => reinstate("property", p.id, p.address)} disabled={busy === p.id}>
                  Reinstate
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
