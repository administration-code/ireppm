"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";
import RentalAnalysisSheet from "@/components/RentalAnalysisSheet";
import { sheetToPdf } from "@/lib/rental-analysis-pdf";
import {
  COMP_STATUS,
  MAX_COMPS,
  PACKAGES,
  PROP_TYPES,
  applyMap,
  blankAnalysis,
  compStats,
  emptyComp,
  fromRow,
  ownerIncome,
  parseComps,
  toRow,
} from "@/lib/rental-analysis";

const BUCKET = "rental-analyses";
const cad = (n) => (n == null ? "—" : `$${Number(n).toLocaleString("en-CA", { maximumFractionDigits: 2 })}`);
const MAP_FIELDS = [
  ["address", "Address"],
  ["type", "Type"],
  ["bed", "Beds"],
  ["bath", "Baths"],
  ["sqft", "Sq ft"],
  ["rent", "Rent"],
  ["utilities", "Utilities"],
  ["status", "Status"],
  ["date", "Date"],
  ["dom", "Days on market"],
];

function Field({ id, label, children, wide }) {
  return (
    <div className="field" style={wide ? { gridColumn: "1 / -1" } : undefined}>
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

// Staff: create or edit a rental analysis, preview the one-page sheet, print it, save PDF versions and
// email it (as a draft to review) to the landlord.
export default function RentalAnalysisEditor({ id }) {
  const router = useRouter();
  const params = useSearchParams();
  const [f, setF] = useState(null);
  const [rates, setRates] = useState({});
  const [links, setLinks] = useState({ inquiry: null, owner: null, property: null });
  const [paste, setPaste] = useState("");
  const [parsed, setParsed] = useState(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const captureRef = useRef(null);

  const load = useCallback(async () => {
    const sb = getBrowserClient();
    const { data: r } = await sb.from("service_rates").select("key, amount");
    setRates(Object.fromEntries((r || []).map((x) => [x.key, Number(x.amount)])));
    if (id) {
      const { data, error } = await sb.from("rental_analyses").select("*").eq("id", id).maybeSingle();
      if (error) return setF({ off: true });
      if (!data) return setF({ missing: true });
      setF(fromRow(data));
      return;
    }
    // New: fill in what we know from the inquiry, owner or property.
    const pre = {};
    const inquiryId = params.get("inquiry");
    const ownerId = params.get("owner");
    const propertyId = params.get("property");
    if (inquiryId) {
      const { data: q } = await sb.from("landlord_inquiries").select("id, name, email, property_address").eq("id", inquiryId).maybeSingle();
      if (q) Object.assign(pre, { inquiry_id: q.id, prepared_for_name: q.name || "", prepared_for_email: q.email || "", address: q.property_address || "" });
    }
    if (propertyId) {
      const { data: p } = await sb.from("properties").select("id, address, city, owner_id, owner:owners(id, name, email)").eq("id", propertyId).maybeSingle();
      if (p) {
        Object.assign(pre, { property_id: p.id, address: [p.address, p.city, "ON"].filter(Boolean).join(", ") });
        if (p.owner) Object.assign(pre, { owner_id: p.owner.id, prepared_for_name: p.owner.name || "", prepared_for_email: p.owner.email || "" });
      }
    }
    if (ownerId) {
      const { data: o } = await sb.from("owners").select("id, name, email").eq("id", ownerId).maybeSingle();
      if (o) Object.assign(pre, { owner_id: o.id, prepared_for_name: o.name || "", prepared_for_email: o.email || "" });
    }
    setF(blankAnalysis(pre));
  }, [id, params]);
  useEffect(() => {
    load();
  }, [load]);

  // Names for the "linked to" line.
  useEffect(() => {
    if (!f || f.off || f.missing) return;
    const sb = getBrowserClient();
    (async () => {
      const [q, o, p] = await Promise.all([
        f.inquiry_id ? sb.from("landlord_inquiries").select("id, name").eq("id", f.inquiry_id).maybeSingle() : { data: null },
        f.owner_id ? sb.from("owners").select("id, name").eq("id", f.owner_id).maybeSingle() : { data: null },
        f.property_id ? sb.from("properties").select("id, address").eq("id", f.property_id).maybeSingle() : { data: null },
      ]);
      setLinks({ inquiry: q.data, owner: o.data, property: p.data });
    })();
  }, [f?.inquiry_id, f?.owner_id, f?.property_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const stats = useMemo(() => (f && !f.off && !f.missing ? compStats(f.comps) : null), [f]);
  const income = useMemo(() => (f && !f.off && !f.missing ? ownerIncome(f, rates) : null), [f, rates]);

  if (!f) return <p className="small">Loading…</p>;
  if (f.off) return <div className="warnbox">Run migration 0117 to use Rental Analyses.</div>;
  if (f.missing) return <div className="warnbox">That rental analysis wasn&apos;t found.</div>;

  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const setComp = (i, k, v) => setF((s) => ({ ...s, comps: s.comps.map((c, j) => (j === i ? { ...c, [k]: v } : c)) }));
  const setNote = (k, i, v) => setF((s) => ({ ...s, [k]: s[k].map((x, j) => (j === i ? v : x)) }));

  async function save({ quiet } = {}) {
    setBusy("save");
    const sb = getBrowserClient();
    const row = toRow(f);
    const write = (r) => (f.id ? sb.from("rental_analyses").update(r).eq("id", f.id).select("*").single() : sb.from("rental_analyses").insert(r).select("*").single());
    let res = await write(row);
    // Before migration 0118 there are no basement columns.
    if (res.error && /basement_/.test(res.error.message || "")) {
      const { basement_bedrooms, basement_bathrooms, ...rest } = row;
      res = await write(rest);
    }
    setBusy("");
    if (res.error) {
      setMsg({ kind: "err", text: "That didn't save. Try again." });
      return null;
    }
    const saved = fromRow(res.data);
    setF(saved);
    if (!quiet) setMsg({ kind: "ok", text: "Saved." });
    if (!f.id) router.replace(`/admin/rental-analyses/${saved.id}`);
    return saved;
  }

  async function savePdf() {
    const saved = await save({ quiet: true });
    if (!saved) return null;
    setBusy("pdf");
    try {
      await new Promise((r) => setTimeout(r, 50));
      const blob = await sheetToPdf(captureRef.current);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const short = String(saved.address || "property").split(",")[0].replace(/[^\w .-]/g, "").trim() || "property";
      const name = `Rental Analysis - ${short}.pdf`;
      const path = `${saved.id}/${stamp} ${name}`;
      const sb = getBrowserClient();
      const { error: upErr } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: "application/pdf", upsert: false });
      if (upErr) throw new Error(upErr.message);
      const versions = [...(saved.pdf_versions || []), { path, name, saved_at: new Date().toISOString() }];
      await sb.from("rental_analyses").update({ pdf_versions: versions }).eq("id", saved.id);
      setF((s) => ({ ...s, pdf_versions: versions }));
      setMsg({ kind: "ok", text: "PDF saved. It's listed below and on the owner and property pages." });
      return { path, name, id: saved.id, saved };
    } catch (err) {
      console.error("[rental analysis] PDF failed:", err);
      setMsg({ kind: "err", text: "The PDF couldn't be made. Try again, or use Print / Save as PDF." });
      return null;
    } finally {
      setBusy("");
    }
  }

  async function emailIt() {
    if (!String(f.prepared_for_email || "").includes("@")) return setMsg({ kind: "err", text: "Add the landlord's email under Prepared For first." });
    const pdf = await savePdf();
    if (!pdf) return;
    setBusy("email");
    const sb = getBrowserClient();
    const { data: t } = await sb.from("email_templates").select("key, subject, body").eq("key", "rental_analysis").maybeSingle();
    const a = pdf.saved;
    const values = {
      first_name: String(a.prepared_for_name || "").trim().split(/\s+/)[0] || "there",
      name: a.prepared_for_name || "",
      address: String(a.address || "your property").split(",")[0],
      rent: a.rec_rent ? cad(Number(a.rec_rent)) : "",
    };
    const fill = (s) => String(s || "").replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : m));
    const { data: d, error } = await sb
      .from("email_drafts")
      .insert({
        template_key: t ? "rental_analysis" : null,
        to_emails: [String(a.prepared_for_email).trim().toLowerCase()],
        subject: fill(t?.subject || "Your rental analysis for {{address}}"),
        body: fill(t?.body || "Hi {{first_name}},\n\nAttached is our rental analysis for {{address}}.\n\nThank you,\nRishi Bakshi, Broker\nIRep Property Management"),
        owner_id: a.owner_id || null,
        property_id: a.property_id || null,
        lead_id: a.inquiry_id || null,
        rental_analysis_id: a.id,
        attachments: [{ bucket: BUCKET, path: pdf.path, name: pdf.name }],
      })
      .select("id")
      .single();
    setBusy("");
    if (error) return setMsg({ kind: "err", text: "The email draft couldn't be made. Try again." });
    router.push(`/admin/emails/${d.id}`);
  }

  function printIt() {
    setPreview(true);
    document.body.classList.add("ra-printing");
    const done = () => {
      document.body.classList.remove("ra-printing");
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    setTimeout(() => window.print(), 100);
  }

  async function openPdf(v) {
    const { data } = await getBrowserClient().storage.from(BUCKET).createSignedUrl(v.path, 300);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  function readPaste() {
    const out = parseComps(paste);
    if (!out.rows.length) return setMsg({ kind: "err", text: "Nothing to read. Paste rows copied from the MLS export." });
    setParsed(out);
    setMsg({ kind: "", text: "" });
  }
  function usePaste() {
    const rows = applyMap(parsed.rows, parsed.map);
    setF((s) => ({ ...s, comps: [...s.comps, ...rows].slice(0, MAX_COMPS) }));
    setParsed(null);
    setPaste("");
  }

  // "(draft)" on the sheet until there is a recommended rent.
  const draftSheet = !(Number(String(f.rec_rent || "").replace(/[$,]/g, "")) > 0);

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="admin-head no-print">
        <div>
          <p className="eyebrow">
            Staff · Landlords · <Link href="/admin/rental-analyses">Rental Analyses</Link>
          </p>
          <h1 className="admin-title">{f.address ? `Rental Analysis: ${String(f.address).split(",")[0]}` : "New Rental Analysis"}</h1>
          <p className="small">
            {f.status === "sent" ? `Sent ${new Date(f.sent_at).toLocaleDateString("en-CA", { timeZone: "America/Toronto" })}` : "Draft"}
            {links.inquiry ? (
              <>
                {" "}
                · Inquiry: <Link href="/admin/requests">{links.inquiry.name}</Link>
              </>
            ) : null}
            {links.owner ? (
              <>
                {" "}
                · Owner: <Link href={`/admin/owners/${links.owner.id}`}>{links.owner.name}</Link>
              </>
            ) : null}
            {links.property ? (
              <>
                {" "}
                · Property: <Link href={`/admin/properties/${links.property.id}`}>{links.property.address}</Link>
              </>
            ) : null}
          </p>
        </div>
      </div>

      <div className="ra-editor stack no-print" style={{ gap: 20 }}>
        <section className="boxed stack" aria-labelledby="ra-1">
          <h2 id="ra-1" className="sec-title">
            1. Prepared For
          </h2>
          <div className="form-grid">
            <Field id="ra-pf" label="Prepared for (name)">
              <input id="ra-pf" value={f.prepared_for_name || ""} onChange={set("prepared_for_name")} />
            </Field>
            <Field id="ra-pe" label="Their email">
              <input id="ra-pe" type="email" value={f.prepared_for_email || ""} onChange={set("prepared_for_email")} />
            </Field>
            <Field id="ra-pb" label="Prepared by">
              <input id="ra-pb" value={f.prepared_by || ""} onChange={set("prepared_by")} />
            </Field>
            <Field id="ra-dt" label="Date">
              <input id="ra-dt" type="date" value={f.analysis_date || ""} onChange={set("analysis_date")} />
            </Field>
          </div>
        </section>

        <section className="boxed stack" aria-labelledby="ra-2">
          <h2 id="ra-2" className="sec-title">
            2. The Property
          </h2>
          <div className="form-grid">
            <Field id="ra-ad" label="Address" wide>
              <input id="ra-ad" value={f.address || ""} onChange={set("address")} placeholder="2362 Barkley Ave, Windsor, ON" />
            </Field>
            <Field id="ra-nb" label="Neighbourhood">
              <input id="ra-nb" value={f.neighbourhood || ""} onChange={set("neighbourhood")} />
            </Field>
            <Field id="ra-ty" label="Type">
              <select id="ra-ty" value={f.prop_type || ""} onChange={set("prop_type")}>
                <option value="">Choose…</option>
                {PROP_TYPES.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="ra-bd" label="Bedrooms (main floors)">
              <input id="ra-bd" inputMode="decimal" value={f.bedrooms || ""} onChange={set("bedrooms")} />
            </Field>
            <Field id="ra-ba" label="Bathrooms (main floors)">
              <input id="ra-ba" inputMode="decimal" value={f.bathrooms || ""} onChange={set("bathrooms")} />
            </Field>
            <Field id="ra-bbd" label="Basement bedrooms (the +1)">
              <input id="ra-bbd" inputMode="decimal" value={f.basement_bedrooms || ""} onChange={set("basement_bedrooms")} placeholder="0" />
            </Field>
            <Field id="ra-bba" label="Basement bathrooms (the +1)">
              <input id="ra-bba" inputMode="decimal" value={f.basement_bathrooms || ""} onChange={set("basement_bathrooms")} placeholder="0" />
            </Field>
            <Field id="ra-sf" label="Sq ft (about)">
              <input id="ra-sf" inputMode="numeric" value={f.sq_ft || ""} onChange={set("sq_ft")} />
            </Field>
            <Field id="ra-sn" label="Size note (optional)">
              <input id="ra-sn" value={f.size_note || ""} onChange={set("size_note")} placeholder="plus finished basement" />
            </Field>
            <Field id="ra-fe" label="Features" wide>
              <input id="ra-fe" value={f.features || ""} onChange={set("features")} placeholder="Finished basement, fenced yard…" />
            </Field>
            <Field id="ra-pk" label="Parking">
              <input id="ra-pk" value={f.parking || ""} onChange={set("parking")} />
            </Field>
            <Field id="ra-ld" label="Laundry">
              <input id="ra-ld" value={f.laundry || ""} onChange={set("laundry")} />
            </Field>
            <Field id="ra-ac" label="A/C">
              <input id="ra-ac" value={f.air_conditioning || ""} onChange={set("air_conditioning")} />
            </Field>
            <Field id="ra-co" label="Condition">
              <input id="ra-co" value={f.condition || ""} onChange={set("condition")} />
            </Field>
          </div>
        </section>

        <section className="boxed stack" aria-labelledby="ra-3">
          <h2 id="ra-3" className="sec-title">
            3. Comparable Rentals ({f.comps.length} of {MAX_COMPS})
          </h2>
          <details>
            <summary className="small">Paste rows from an MLS export</summary>
            <div className="stack" style={{ gap: 8, marginTop: 8 }}>
              <textarea rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Copy the rows (with the header row if you have it) from the MLS export or spreadsheet and paste them here." />
              <div className="req-actions">
                <button type="button" className="btn ghost sm" onClick={readPaste}>
                  Read Rows
                </button>
              </div>
              {parsed ? (
                <div className="stack" style={{ gap: 8 }}>
                  <p className="small" style={{ margin: 0 }}>
                    {parsed.rows.length} row{parsed.rows.length === 1 ? "" : "s"} found{parsed.rows.length > MAX_COMPS - f.comps.length ? ` (only ${Math.max(0, MAX_COMPS - f.comps.length)} will fit)` : ""}. Check which column goes where:
                  </p>
                  <div className="form-grid">
                    {MAP_FIELDS.map(([k, l]) => (
                      <Field key={k} id={`ra-map-${k}`} label={l}>
                        <select
                          id={`ra-map-${k}`}
                          value={parsed.map[k] ?? ""}
                          onChange={(e) => setParsed((p) => ({ ...p, map: { ...p.map, [k]: e.target.value === "" ? undefined : Number(e.target.value) } }))}
                        >
                          <option value="">(none)</option>
                          {parsed.columns.map((c, i) => (
                            <option key={i} value={i}>
                              {c}
                              {parsed.rows[0]?.[i] ? ` (e.g. ${String(parsed.rows[0][i]).slice(0, 24)})` : ""}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ))}
                  </div>
                  <div className="req-actions">
                    <button type="button" className="btn primary sm" onClick={usePaste} disabled={f.comps.length >= MAX_COMPS}>
                      Add These Rows
                    </button>
                    <button type="button" className="link-btn small" onClick={() => setParsed(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </details>
          {f.comps.length ? (
            <div className="table-scroll">
              <table className="admin-table ra-comp-edit">
                <thead>
                  <tr>
                    <th scope="col">Use</th>
                    <th scope="col">Address</th>
                    <th scope="col">Type</th>
                    <th scope="col">Bed</th>
                    <th scope="col">Bath</th>
                    <th scope="col">Sq ft</th>
                    <th scope="col">Rent</th>
                    <th scope="col">Utilities</th>
                    <th scope="col">Status</th>
                    <th scope="col">Date</th>
                    <th scope="col">DOM</th>
                    <th scope="col">
                      <span className="visually-hidden">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {f.comps.map((c, i) => (
                    <tr key={i} className={c.excluded ? "muted-table" : undefined}>
                      <td>
                        <input type="checkbox" aria-label="Include this comparable" checked={!c.excluded} onChange={(e) => setComp(i, "excluded", !e.target.checked)} />
                      </td>
                      {["address", "type", "bed", "bath", "sqft", "rent", "utilities"].map((k) => (
                        <td key={k}>
                          <input aria-label={k} value={c[k] || ""} onChange={(e) => setComp(i, k, e.target.value)} style={{ width: k === "address" ? 200 : k === "type" || k === "utilities" ? 110 : 64 }} />
                        </td>
                      ))}
                      <td>
                        <select aria-label="Status" value={c.status || "Leased"} onChange={(e) => setComp(i, "status", e.target.value)}>
                          {COMP_STATUS.map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input aria-label="Date" value={c.date || ""} onChange={(e) => setComp(i, "date", e.target.value)} style={{ width: 90 }} />
                      </td>
                      <td>
                        <input aria-label="Days on market" value={c.dom || ""} onChange={(e) => setComp(i, "dom", e.target.value)} style={{ width: 48 }} />
                      </td>
                      <td>
                        <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, comps: s.comps.filter((_, j) => j !== i) }))}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="small" style={{ margin: 0 }}>
              No comparables yet. Paste them from the MLS export, or add rows one by one. A draft can be printed before they arrive.
            </p>
          )}
          <div className="req-actions">
            <button type="button" className="btn ghost sm" onClick={() => setF((s) => ({ ...s, comps: [...s.comps, emptyComp()] }))} disabled={f.comps.length >= MAX_COMPS}>
              Add a Row
            </button>
          </div>
        </section>

        <section className="boxed stack" aria-labelledby="ra-4">
          <h2 id="ra-4" className="sec-title">
            4. From the Comparables
          </h2>
          <p className="small" style={{ margin: 0 }}>
            {stats.count
              ? `${stats.count} included${stats.basis === "all" ? "; none are leased, so the averages use all of them" : "; rent averages use the leased ones"}.`
              : "Add comparables to see these."}
          </p>
          <div className="ra-tiles">
            {[
              [stats.basis === "all" ? "Average rent" : "Average leased", stats.avg != null ? cad(stats.avg) : "—"],
              [stats.basis === "all" ? "Median rent" : "Median leased", stats.median != null ? cad(stats.median) : "—"],
              ["Lowest", stats.min != null ? cad(stats.min) : "—"],
              ["Highest", stats.max != null ? cad(stats.max) : "—"],
              stats.perSqFt != null ? ["Rent / sq ft", `$${stats.perSqFt.toFixed(2)}`] : ["Avg days on market", stats.dom != null ? stats.dom : "—"],
            ].map(([k, v]) => (
              <div key={k} className="ra-tile">
                <span className="ra-cap">{k}</span>
                <p>{v}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="boxed stack" aria-labelledby="ra-5">
          <h2 id="ra-5" className="sec-title">
            5. Our Recommendation
          </h2>
          <p className="small" style={{ margin: 0 }}>
            Guide: average {stats.avg != null ? cad(stats.avg) : "—"}, median {stats.median != null ? cad(stats.median) : "—"}, range{" "}
            {stats.min != null ? `${cad(stats.min)}–${cad(stats.max)}` : "—"}
            {stats.perSqFt != null && Number(f.sq_ft) > 0 ? `, ${cad(Math.round(stats.perSqFt * Number(f.sq_ft)))} at the average rent per sq ft` : ""}. Type the final numbers.
          </p>
          <div className="form-grid">
            <Field id="ra-rr" label="Recommended asking rent ($/month)">
              <input id="ra-rr" inputMode="decimal" value={f.rec_rent || ""} onChange={set("rec_rent")} />
            </Field>
            <Field id="ra-rl" label="Range: low">
              <input id="ra-rl" inputMode="decimal" value={f.range_low || ""} onChange={set("range_low")} />
            </Field>
            <Field id="ra-rh" label="Range: high">
              <input id="ra-rh" inputMode="decimal" value={f.range_high || ""} onChange={set("range_high")} />
            </Field>
            <Field id="ra-ut" label="Utilities (who pays what)">
              <input id="ra-ut" value={f.utilities || ""} onChange={set("utilities")} placeholder="Tenant pays gas, hydro and water" />
            </Field>
            <Field id="ra-tl" label="Expected time to lease">
              <input id="ra-tl" value={f.time_to_lease || ""} onChange={set("time_to_lease")} placeholder="2–4 weeks" />
            </Field>
            <Field id="ra-mi" label="Target move-in">
              <input id="ra-mi" value={f.target_move_in || ""} onChange={set("target_move_in")} placeholder="January 1, 2027" />
            </Field>
          </div>
        </section>

        <section className="boxed stack" aria-labelledby="ra-6">
          <h2 id="ra-6" className="sec-title">
            6. How We Got There and Leasing Plan
          </h2>
          {[
            ["how_notes", "How we got there"],
            ["plan_notes", "Leasing plan"],
          ].map(([k, l]) => (
            <div key={k} className="stack" style={{ gap: 6 }}>
              <span className="small">
                <b>{l}</b> (one bullet per line; blank lines are left out)
              </span>
              {f[k].map((v, i) => (
                <div key={i} style={{ display: "flex", gap: 6 }}>
                  <input aria-label={`${l} ${i + 1}`} value={v} onChange={(e) => setNote(k, i, e.target.value)} style={{ flex: 1 }} />
                  <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, [k]: s[k].filter((_, j) => j !== i) }))}>
                    Remove
                  </button>
                </div>
              ))}
              <div>
                <button type="button" className="btn ghost sm" onClick={() => setF((s) => ({ ...s, [k]: [...s[k], ""] }))}>
                  Add a Bullet
                </button>
              </div>
            </div>
          ))}
        </section>

        <section className="boxed stack" aria-labelledby="ra-7">
          <h2 id="ra-7" className="sec-title">
            7. Estimated Owner Income
          </h2>
          <div className="form-grid">
            <Field id="ra-pkg" label="Package">
              <select id="ra-pkg" value={f.package} onChange={set("package")}>
                {PACKAGES.map(([k, l, rateKey]) => (
                  <option key={k} value={k}>
                    {l} (${rates[rateKey] ?? "—"}/month)
                  </option>
                ))}
              </select>
            </Field>
            <Field id="ra-disc" label="First-year discount ($/month)">
              <input id="ra-disc" inputMode="decimal" value={f.first_year_discount ?? ""} onChange={set("first_year_discount")} />
            </Field>
          </div>
          <dl className="ra-income" style={{ maxWidth: 520 }}>
            <div>
              <dt>Management fee</dt>
              <dd>
                {cad(income.fee)} + {income.hstPct}% HST = {cad(income.feeHst)}
              </dd>
            </div>
            <div className="ra-strong">
              <dt>Estimated monthly to owner</dt>
              <dd>{income.toOwner != null ? cad(income.toOwner) : "Add the recommended rent"}</dd>
            </div>
            <div>
              <dt>Placement fee (once)</dt>
              <dd>{income.placement != null ? cad(income.placement) : "—"}</dd>
            </div>
          </dl>
        </section>

        {f.pdf_versions?.length ? (
          <section className="boxed stack" aria-labelledby="ra-pdfs">
            <h2 id="ra-pdfs" className="sec-title">
              Saved PDFs
            </h2>
            <ul className="plain-list stack" style={{ gap: 4 }}>
              {f.pdf_versions
                .slice()
                .reverse()
                .map((v) => (
                  <li key={v.path}>
                    <button type="button" className="link-btn" onClick={() => openPdf(v)}>
                      {v.name}
                    </button>{" "}
                    <span className="small">{new Date(v.saved_at).toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" })}</span>
                  </li>
                ))}
            </ul>
          </section>
        ) : null}

        {msg.text ? <div className={msg.kind === "err" ? "warnbox" : "okbox"}>{msg.text}</div> : null}
        <div className="req-actions" style={{ flexWrap: "wrap", position: "sticky", bottom: 0, background: "var(--bg)", padding: "10px 0" }}>
          <button type="button" className="btn ghost" onClick={() => setPreview((v) => !v)}>
            {preview ? "Hide Preview" : "Preview"}
          </button>
          <button type="button" className="btn ghost" onClick={printIt}>
            Print / Save as PDF
          </button>
          <button type="button" className="btn ghost" onClick={() => save()} disabled={Boolean(busy)}>
            {busy === "save" ? "Saving…" : "Save Draft"}
          </button>
          <button type="button" className="btn ghost" onClick={savePdf} disabled={Boolean(busy)}>
            {busy === "pdf" ? "Making the PDF…" : "Save PDF Version"}
          </button>
          <button type="button" className="btn primary" onClick={emailIt} disabled={Boolean(busy)}>
            {busy === "email" ? "Making the email…" : "Email to Landlord"}
          </button>
        </div>
        <p className="small" style={{ margin: 0 }}>
          Email to Landlord saves a PDF and opens a draft from administration@ with it attached. Nothing is sent until you review it and click Send.
        </p>
      </div>

      <div className="ra-preview" style={{ display: preview ? "block" : "none" }}>
        <RentalAnalysisSheet a={f} rates={rates} draft={draftSheet} />
      </div>

      {/* Off-screen copy at exactly one Letter page wide, used to make the PDF. */}
      <div className="ra-capture" aria-hidden="true">
        <div ref={captureRef}>
          <RentalAnalysisSheet a={f} rates={rates} draft={draftSheet} />
        </div>
      </div>
    </div>
  );
}
