"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";
import { emailChangedSince, letterPeople } from "@/lib/payprop-letter-status";

const day = (ts) => (ts ? shortDate(new Date(ts).toLocaleDateString("en-CA", { timeZone: "America/Toronto" })) : "");
const STATUS_ORDER = { none: 0, changed: 1, uploaded: 2, emailed: 3 };

// Staff: every current or upcoming rent-collecting tenancy on a managed property, with its PayProp
// welcome letter status (No letter / Uploaded, not emailed / Emailed <date>), so it's clear who still needs one.
export default function PaypropLetterStatus() {
  const [rows, setRows] = useState(null);
  const [show, setShow] = useState("todo");

  useEffect(() => {
    (async () => {
      const sb = getBrowserClient();
      const { data: ts } = await sb
        .from("tenancies")
        .select(
          "id, status, start_date, collects_rent, payprop_letter_path, payprop_letter_sent_at, unit:units!inner(id, label, management_type, property:properties!inner(address, archived, is_practice, management_package)), tenancy_tenants(id, full_name, email, is_primary)"
        )
        .in("status", ["active", "notice", "upcoming"]);
      const list = (ts || []).filter(
        (t) =>
          t.collects_rent !== false &&
          t.unit?.management_type !== "leasing_only" &&
          t.unit?.property?.management_package !== "leasing_only" &&
          !t.unit?.property?.archived &&
          !t.unit?.property?.is_practice
      );
      const ids = list.map((t) => t.id);
      let letters = [];
      for (let i = 0; i < ids.length; i += 150) {
        const { data, error } = await sb.from("payprop_letters").select("id, tenancy_id, label, file_name, for_all, tenant_ids, sent_at, sent_to").in("tenancy_id", ids.slice(i, i + 150));
        if (error) break;
        letters = letters.concat(data || []);
      }
      setRows(
        list
          .map((t) => {
            const people = (t.tenancy_tenants || []).slice().sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
            let mine = letters.filter((l) => l.tenancy_id === t.id);
            if (!mine.length && t.payprop_letter_path) mine = [{ id: `legacy:${t.id}`, for_all: true, tenant_ids: [], sent_at: t.payprop_letter_sent_at, sent_to: [] }];
            const covered = new Set(mine.flatMap((l) => letterPeople(l, people).map((p) => p.id)));
            const missing = mine.length ? people.filter((p) => !covered.has(p.id)) : [];
            const changed = mine.flatMap((l) => emailChangedSince(l, people));
            const emailed = mine.filter((l) => l.sent_at);
            const status = !mine.length ? "none" : changed.length ? "changed" : emailed.length < mine.length ? "uploaded" : "emailed";
            const lastSent = emailed.map((l) => l.sent_at).sort().pop();
            return { t, people, mine, missing, changed, status, lastSent };
          })
          .sort(
            (a, b) =>
              STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
              `${a.t.unit?.property?.address} ${a.t.unit?.label}`.localeCompare(`${b.t.unit?.property?.address} ${b.t.unit?.label}`, "en", { numeric: true })
          )
      );
    })();
  }, []);

  const counts = useMemo(() => {
    const c = { none: 0, uploaded: 0, emailed: 0, changed: 0 };
    for (const r of rows || []) c[r.status] += 1;
    return c;
  }, [rows]);
  const shown = (rows || []).filter((r) => (show === "todo" ? r.status !== "emailed" || r.missing.length : show === "all" ? true : r.status === show));

  return (
    <section className="boxed stack" aria-labelledby="pp-status">
      <h2 id="pp-status" className="sec-title">
        Who Has a Letter
      </h2>
      <p className="small" style={{ margin: 0 }}>
        Every current and upcoming tenancy on a managed property that pays rent through IRep (leasing-only, maintenance-only, archived and test properties
        left out).
      </p>
      {rows === null ? (
        <p className="small">Loading…</p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            <b>{counts.none}</b> no letter · <b>{counts.uploaded}</b> uploaded, not emailed · <b>{counts.emailed}</b> emailed
            {counts.changed ? (
              <>
                {" "}
                · <b className="err">{counts.changed}</b> email changed since sent
              </>
            ) : null}
          </p>
          <div className="seg">
            {[
              ["todo", "Still To Do"],
              ["none", "No Letter"],
              ["uploaded", "Not Emailed"],
              ["changed", "Email Changed"],
              ["emailed", "Emailed"],
              ["all", "All"],
            ].map(([k, l]) => (
              <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>
                {l}
              </button>
            ))}
          </div>
          {!shown.length ? (
            <p className="small">Nothing here.</p>
          ) : (
            <div className="table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Unit</th>
                    <th scope="col">Tenants</th>
                    <th scope="col">Letter</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ t, people, mine, missing, changed, status, lastSent }) => (
                    <tr key={t.id}>
                      <td>
                        <Link href={`/admin/units/${t.unit.id}`}>
                          {t.unit.property.address}
                          {t.unit.label ? `, ${t.unit.label}` : ""}
                        </Link>
                        {t.status === "upcoming" ? <span className="small"> · starts {shortDate(t.start_date)}</span> : null}
                      </td>
                      <td>{people.map((p) => p.full_name).join(", ") || "—"}</td>
                      <td>
                        {status === "none" ? (
                          <span className="pill cs-none">No letter</span>
                        ) : status === "uploaded" ? (
                          <span className="pill cs-partial">
                            Uploaded, not emailed{mine.length > 1 ? ` (${mine.filter((l) => !l.sent_at).length} of ${mine.length})` : ""}
                          </span>
                        ) : status === "changed" ? (
                          <span className="pill cs-partial">Email changed since sent: send again?</span>
                        ) : (
                          <span className="pill cs-full">Emailed {day(lastSent)}</span>
                        )}
                        {changed.length ? <span className="small sub-line">{changed.map((p) => `${p.full_name}: now ${p.email}`).join("; ")}</span> : null}
                        {missing.length ? <span className="small sub-line">No letter yet for {missing.map((p) => p.full_name).join(", ")}</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
