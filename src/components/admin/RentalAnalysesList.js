"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getBrowserClient } from "@/lib/supabase";
import { shortDate } from "@/lib/rent";

const cad = (n) => (n == null ? "—" : `$${Number(n).toLocaleString("en-CA", { maximumFractionDigits: 0 })}`);

// Staff: rental analyses (one-page opinions of market rent for prospective and current landlords).
// With ownerId / propertyId it's the short list shown on that owner's or property's page.
export default function RentalAnalysesList({ ownerId, propertyId, compact = false }) {
  const [rows, setRows] = useState(null);
  const [off, setOff] = useState(false);

  useEffect(() => {
    (async () => {
      let q = getBrowserClient()
        .from("rental_analyses")
        .select("id, address, prepared_for_name, analysis_date, status, sent_at, rec_rent, pdf_versions, owner:owners(name), property:properties(address), inquiry:landlord_inquiries(name)")
        .order("analysis_date", { ascending: false })
        .order("created_at", { ascending: false });
      if (ownerId) q = q.eq("owner_id", ownerId);
      if (propertyId) q = q.eq("property_id", propertyId);
      const { data, error } = await q;
      if (error) {
        setOff(true);
        return setRows([]);
      }
      setRows(data || []);
    })();
  }, [ownerId, propertyId]);

  async function openPdf(v) {
    const { data } = await getBrowserClient().storage.from("rental-analyses").createSignedUrl(v.path, 300);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  const newHref = `/admin/rental-analyses/new${ownerId ? `?owner=${ownerId}` : propertyId ? `?property=${propertyId}` : ""}`;

  if (compact)
    return (
      <section className="boxed stack" aria-labelledby="ra-docs">
        <div className="req-top">
          <h2 id="ra-docs" className="sec-title" style={{ margin: 0 }}>
            Rental Analyses
          </h2>
          <Link className="btn ghost sm" href={newHref}>
            Rental Analysis
          </Link>
        </div>
        {off ? (
          <p className="small">Run migration 0117 to use Rental Analyses.</p>
        ) : rows === null ? (
          <p className="small">Loading…</p>
        ) : !rows.length ? (
          <p className="small">None yet.</p>
        ) : (
          <ul className="plain-list stack" style={{ gap: 6 }}>
            {rows.map((r) => {
              const last = (r.pdf_versions || []).slice(-1)[0];
              return (
                <li key={r.id}>
                  <Link href={`/admin/rental-analyses/${r.id}`}>{String(r.address || r.property?.address || "Rental analysis").split(",")[0]}</Link>{" "}
                  <span className="small">
                    · {shortDate(r.analysis_date)} · {r.status === "sent" ? "Sent" : "Draft"} · {cad(r.rec_rent)}
                  </span>
                  {last ? (
                    <>
                      {" "}
                      <button type="button" className="link-btn small" onClick={() => openPdf(last)}>
                        PDF
                      </button>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="admin-head">
        <div>
          <p className="eyebrow">Staff · Landlords</p>
          <h1 className="admin-title">Rental Analyses</h1>
          <p className="small">One-page opinions of market rent for prospective and current landlords, with comparables and our recommendation.</p>
        </div>
        <Link className="btn primary" href={newHref}>
          New Rental Analysis
        </Link>
      </div>
      {off ? <div className="warnbox">Run migration 0117 to use Rental Analyses.</div> : null}
      <section className="boxed stack">
        {rows === null ? (
          <p className="small">Loading…</p>
        ) : !rows.length ? (
          <p className="small">No rental analyses yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Property</th>
                  <th scope="col">Owner / prospect</th>
                  <th scope="col">Date</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="r">
                    Recommended rent
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/admin/rental-analyses/${r.id}`}>{r.address || r.property?.address || "Untitled"}</Link>
                    </td>
                    <td>{r.owner?.name || r.prepared_for_name || r.inquiry?.name || "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{shortDate(r.analysis_date)}</td>
                    <td>
                      {r.status === "sent" ? (
                        <span className="pill cs-full">Sent {shortDate(new Date(r.sent_at).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }))}</span>
                      ) : (
                        <span className="pill opt">Draft</span>
                      )}
                    </td>
                    <td className="r num">{cad(r.rec_rent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
