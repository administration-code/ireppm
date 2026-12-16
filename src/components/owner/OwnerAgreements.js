"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { money } from "@/lib/format";
import { AGREEMENT_OPTION, addonsText, day, termLabel, termStatus } from "@/lib/agreements";

// Landlord portal: the management-agreement terms for each property (read-only), with the signed contracts.
export default function OwnerAgreements() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    getBrowserClient()
      .from("my_property_agreements")
      .select("id, property_id, address, term_no, term_start, term_end, option, monthly_fee, addons, discount, signed_on, has_contract")
      .order("address")
      .order("term_no")
      .then(({ data, error }) => alive && setRows(error ? [] : data || []));
    return () => {
      alive = false;
    };
  }, []);
  if (!rows?.length) return null;

  async function download(id) {
    setErr("");
    const { data } = await getBrowserClient().auth.getSession();
    const res = await fetch(`/api/agreements/file?id=${id}`, { headers: { Authorization: `Bearer ${data?.session?.access_token || ""}` } });
    const out = await res.json().catch(() => ({}));
    if (out.url) window.open(out.url, "_blank", "noopener");
    else setErr(out.error || "We couldn't open that contract. Try again.");
  }

  const byProperty = rows.reduce((m, r) => m.set(r.property_id, [...(m.get(r.property_id) || []), r]), new Map());
  return (
    <section className="boxed stack" aria-labelledby="sec-own-agree" id="agreements">
      <h2 id="sec-own-agree" className="sec-title">
        Agreement History
      </h2>
      <p className="small" style={{ margin: 0 }}>
        Each term of your management agreement. Fees are monthly, before HST.
      </p>
      {[...byProperty.values()].map((terms) => (
        <div key={terms[0].property_id} className="stack" style={{ gap: 6 }}>
          <h3 className="sub-title" style={{ margin: 0 }}>
            {terms[0].address}
          </h3>
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Term</th>
                  <th scope="col">Start – End</th>
                  <th scope="col">Option</th>
                  <th scope="col" className="r">
                    Monthly fee
                  </th>
                  <th scope="col">Add-ons</th>
                  <th scope="col" className="r">
                    Discount
                  </th>
                  <th scope="col">Signed</th>
                  <th scope="col">Contract</th>
                </tr>
              </thead>
              <tbody>
                {terms.map((r) => {
                  const st = termStatus(r, terms);
                  return (
                    <tr key={r.id}>
                      <td>
                        {termLabel(r.term_no)}
                        {st === "in_force" ? (
                          <span className="pill ts-active" style={{ marginLeft: 6 }}>
                            In force
                          </span>
                        ) : st === "upcoming" ? (
                          <span className="pill us-applicant" style={{ marginLeft: 6 }}>
                            Upcoming
                          </span>
                        ) : null}
                      </td>
                      <td className="nowrap">
                        {r.term_start ? day(r.term_start) : "—"} – {r.term_end ? day(r.term_end) : "Open"}
                      </td>
                      <td>{AGREEMENT_OPTION[r.option] || r.option}</td>
                      <td className="r num">{r.monthly_fee != null ? money(r.monthly_fee) : "—"}</td>
                      <td className="small">{addonsText(r.addons) || "None"}</td>
                      <td className="r num">{Number(r.discount) > 0 ? money(r.discount) : "—"}</td>
                      <td className="nowrap">{r.signed_on ? day(r.signed_on) : "—"}</td>
                      <td>
                        {r.has_contract ? (
                          <button type="button" className="link-btn small" onClick={() => download(r.id)}>
                            Download
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {err ? (
        <p className="err small" role="alert">
          {err}
        </p>
      ) : null}
    </section>
  );
}
