import Letterhead from "@/components/Letterhead";
import { SITE } from "@/lib/site";
import { DISCLAIMER, compStats, num, ownerIncome, plusCount, typeLabel } from "@/lib/rental-analysis";

// One Letter page, same letterhead and type as the Owner Statement. Blank fields print as a light grey line.
const Blank = ({ w = 56 }) => <span className="ra-blank" style={{ width: w }} aria-label="to be filled in" />;
const has = (v) => v != null && String(v).trim() !== "";
const val = (v, w) => (has(v) ? v : <Blank w={w} />);
const cad = (n, dec = 0) => (n == null ? null : `$${Number(n).toLocaleString("en-CA", { minimumFractionDigits: dec, maximumFractionDigits: dec })}`);
const money = (v, w) => (num(v) != null ? cad(num(v)) : <Blank w={w} />);
const sqft = (v) => (num(v) == null ? null : Number(num(v)).toLocaleString("en-CA"));
const longDate = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : "");

// "2026-09-29" → "Sep 29, 2026"; anything else is shown as typed.
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const shortDay = (d) => (ISO.test(String(d || "")) ? new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : d || "");
// The heading says when the comparables are from, e.g. ", Jul–Nov 2026"; nothing if the dates aren't ISO.
function compRange(comps) {
  const ds = comps.map((c) => String(c.date || "")).filter((d) => ISO.test(d)).sort();
  if (!ds.length) return "";
  const m = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short" });
  const y = (d) => d.slice(0, 4);
  const a = ds[0];
  const b = ds[ds.length - 1];
  if (a.slice(0, 7) === b.slice(0, 7)) return `, ${m(a)} ${y(a)}`;
  return y(a) === y(b) ? `, ${m(a)}–${m(b)} ${y(b)}` : `, ${m(a)} ${y(a)}–${m(b)} ${y(b)}`;
}

export default function RentalAnalysisSheet({ a, rates, draft = false }) {
  const stats = compStats(a.comps);
  const inc = ownerIncome(a, rates);
  const comps = (a.comps || []).filter((c) => !c.excluded);
  const fillerRows = Math.max(0, 6 - comps.length);
  const beds = plusCount(a.bedrooms, a.basement_bedrooms);
  const baths = plusCount(a.bathrooms, a.basement_bathrooms);
  const inBasement = num(a.basement_bedrooms) || num(a.basement_bathrooms);
  const bedBath = (
    <>
      {beds ? `${beds} bed` : <><Blank w={28} /> bed</>} / {baths ? `${baths} bath` : <><Blank w={40} /> bath</>}
      {inBasement ? (
        <span className="ra-label">
          {" "}
          (basement: {[num(a.basement_bedrooms) ? `${plusCount(a.basement_bedrooms)} bed` : "", num(a.basement_bathrooms) ? `${plusCount(a.basement_bathrooms)} bath` : ""].filter(Boolean).join(", ")})
        </span>
      ) : null}
    </>
  );
  const size = has(a.sq_ft) || has(a.size_note) ? [has(a.sq_ft) ? `About ${sqft(a.sq_ft)} sq ft` : "", a.size_note || ""].filter(Boolean).join(" ") : null;
  const pla = (
    <>
      {val(a.parking, 40)} · {val(a.laundry, 40)} · {val(a.air_conditioning, 40)}
    </>
  );
  const rows = [
    ["Address", has(a.address) ? <b>{a.address}</b> : <Blank w={140} />],
    ["Neighbourhood", val(a.neighbourhood, 100)],
    ["Type", val(typeLabel(a.prop_type), 80)],
    ["Bedrooms / bathrooms", bedBath],
    ["Size", val(size, 100)],
    ["Features", val(a.features, 120)],
    ["Parking / laundry / A/C", pla],
    ["Condition", val(a.condition, 100)],
  ];
  const how = (a.how_notes || []).filter((s) => String(s || "").trim());
  const plan = (a.plan_notes || []).filter((s) => String(s || "").trim());

  return (
    <article className="receipt letter ra-sheet" aria-label="Rental analysis">
      <Letterhead />

      <h1 className="ra-title">Rental Analysis{has(a.address) ? `, ${a.address.split(",")[0]}` : ""}</h1>
      <p className="ra-meta">
        <span className="ra-label">Prepared for</span> <b>{val(a.prepared_for_name, 90)}</b>
        <span className="ra-dot">·</span>
        <span className="ra-label">Prepared by</span> {a.prepared_by || "Rishi Bakshi, Broker"}
        <span className="ra-dot">·</span>
        {longDate(a.analysis_date)}
        {draft ? " (draft)" : ""}
      </p>

      <div className="ra-two">
        <section>
          <h2 className="ra-h2">The Property</h2>
          <table className="ra-facts">
            <tbody>
              {rows.map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h2 className="ra-h2">Our Recommendation</h2>
          <div className="ra-rec">
            <span className="ra-cap">Recommended asking rent</span>
            <p className="ra-big">
              {num(a.rec_rent) != null ? cad(num(a.rec_rent)) : <Blank w={80} />} <span>/ month</span>
            </p>
            <div className="ra-rec-grid">
              <div>
                <span className="ra-cap">Expected range</span>
                <p>
                  {money(a.range_low, 40)} – {money(a.range_high, 40)}
                </p>
              </div>
              <div>
                <span className="ra-cap">Utilities</span>
                <p>{has(a.utilities) ? <b>{a.utilities}</b> : <><b>Tenant pays</b> <Blank w={40} /></>}</p>
              </div>
              <div>
                <span className="ra-cap">Expected time to lease</span>
                <p>{val(a.time_to_lease, 40)}</p>
              </div>
              <div>
                <span className="ra-cap">Target move-in</span>
                <p>{val(a.target_move_in, 40)}</p>
              </div>
            </div>
          </div>
        </section>
      </div>

      <h2 className="ra-h2">Comparable Rentals (MLS{compRange(comps)})</h2>
      <table className="ra-comps">
        <thead>
          <tr>
            <th scope="col">Address</th>
            <th scope="col">Type</th>
            <th scope="col">Bed/Bath</th>
            <th scope="col" className="r">Sq ft</th>
            <th scope="col" className="r">Rent</th>
            <th scope="col">Utilities</th>
            <th scope="col">Status</th>
            <th scope="col" className="r">Date</th>
            <th scope="col" className="r">Days on mkt</th>
          </tr>
        </thead>
        <tbody>
          {comps.map((c, i) => (
            <tr key={i}>
              <td>{c.address}</td>
              <td>{typeLabel(c.type) || c.type}</td>
              <td>{[c.bed, c.bath].filter(has).join("/")}</td>
              <td className="r">{sqft(c.sqft) || ""}</td>
              <td className="r">{num(c.rent) != null ? cad(num(c.rent)) : ""}</td>
              <td>{c.utilities || ""}</td>
              <td>{c.status}</td>
              <td className="r">{shortDay(c.date)}</td>
              <td className="r">{c.dom}</td>
            </tr>
          ))}
          {Array.from({ length: fillerRows }).map((_, i) => (
            <tr key={`f${i}`} className="ra-empty">
              <td colSpan={9}>&nbsp;</td>
            </tr>
          ))}
          <tr className="ra-subject">
            <td>
              <b>{has(a.address) ? a.address.split(",")[0] : "Subject property"} (subject)</b>
            </td>
            <td>
              <b>{typeLabel(a.prop_type)}</b>
            </td>
            <td>
              <b>
                {beds ? beds.replace(/ /g, "") : <Blank w={16} />}/{baths ? baths.replace(/ /g, "") : <Blank w={28} />}
              </b>
            </td>
            <td className="r">
              <b>{sqft(a.sq_ft) || ""}</b>
            </td>
            <td className="r">
              <b>{num(a.rec_rent) != null ? cad(num(a.rec_rent)) : <Blank w={36} />}</b>
            </td>
            <td>{has(a.utilities) ? <b>{a.utilities}</b> : null}</td>
            <td colSpan={3}>
              <b>Recommended</b>
            </td>
          </tr>
        </tbody>
      </table>

      <div className="ra-tiles">
        {[
          [stats.basis === "all" ? "Average rent" : "Average leased", stats.avg != null ? cad(stats.avg) : null],
          [stats.basis === "all" ? "Median rent" : "Median leased", stats.median != null ? cad(stats.median) : null],
          ["Lowest", stats.min != null ? cad(stats.min) : null],
          ["Highest", stats.max != null ? cad(stats.max) : null],
          stats.perSqFt != null ? ["Rent / sq ft", `$${stats.perSqFt.toFixed(2)}`] : ["Avg days on market", stats.dom != null ? String(stats.dom) : null],
        ].map(([k, v]) => (
          <div key={k} className="ra-tile">
            <span className="ra-cap">{k}</span>
            <p>{v || <Blank w={36} />}</p>
          </div>
        ))}
      </div>

      <div className="ra-two">
        <section>
          <h2 className="ra-h2">How We Got There</h2>
          <ul className="ra-list">
            {how.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </section>
        <section>
          <h2 className="ra-h2">Estimated Owner Income (first year)</h2>
          <dl className="ra-income">
            <div>
              <dt>Monthly rent (recommended)</dt>
              <dd>{inc.rent != null ? cad(inc.rent, 2) : <Blank w={40} />}</dd>
            </div>
            <div>
              <dt>
                Management fee: {inc.packageName} {cad(inc.fee)} + HST{inc.discount > 0 ? " (first-year rate)" : ""}
              </dt>
              <dd>−{cad(inc.feeHst, 2)}</dd>
            </div>
            <div className="ra-strong">
              <dt>Estimated monthly to owner</dt>
              <dd>{inc.toOwner != null ? cad(inc.toOwner, 2) : <Blank w={40} />}</dd>
            </div>
          </dl>
          <p className="ra-fine">
            One-time tenant placement fee: {inc.halfLabel} + HST = {inc.placement != null ? cad(inc.placement, 2) : <Blank w={40} />}, charged once when
            the tenant moves in. Repairs and owner-paid utilities are extra.
          </p>
        </section>
      </div>

      <h2 className="ra-h2">Leasing Plan</h2>
      <ul className="ra-list">
        {plan.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
      <p className="ra-questions">
        Questions about this analysis? Reply to {SITE.email} or call {SITE.phone}.
      </p>
      <p className="ra-disclaimer">{DISCLAIMER}</p>
    </article>
  );
}
