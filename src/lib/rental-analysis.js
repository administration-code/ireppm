// Rental Analysis: defaults, comparable stats, MLS paste parsing and the owner-income estimate.
// Shared by the editor, the one-page sheet and the API (no browser- or server-only imports).

export const PROP_TYPES = [
  ["house", "House"],
  ["townhome", "Townhome"],
  ["semi", "Semi"],
  ["condo", "Condo"],
  ["duplex", "Duplex unit"],
  ["room", "Room"],
];
export const COMP_STATUS = ["Leased", "Active", "Expired"];
export const PACKAGES = [
  ["standard", "Standard", "base_fee"],
  ["maintenance", "Maintenance", "base_fee_maintenance"],
  ["protection", "Protection", "base_fee_protection"],
];
export const MAX_COMPS = 8;

export const DEFAULT_HOW = [
  "Comparables are similar homes in the area, leased or listed on MLS in recent months.",
  "Adjusted for size, bathrooms, parking, laundry, finished space and condition.",
  "Leased rents are weighted above asking rents of active listings.",
  "",
];
export const DEFAULT_PLAN = [
  "Photos and private listing through IRep Property Management (MLS only with the owner's approval).",
  "Showings and full screening: credit check, income and references.",
  "Signed Ontario Standard Lease; first and last month's rent collected before move-in; rent through PayProp.",
];

export const DISCLAIMER =
  "This rental analysis is an opinion of market rent based on comparable rentals available to IRep Property Management on the date above. It is not an appraisal or a guarantee of rent or of the time to lease. Rents and vacancy change with the market, the season and the condition of the property. Rent for a new tenancy is set by agreement and, once set, increases are governed by the Residential Tenancies Act, 2006.";

export const typeLabel = (t) => (PROP_TYPES.find(([k]) => k === t) || [t, t || ""])[1];
export const num = (v) => {
  const n = Number(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && String(v ?? "").trim() !== "" ? n : null;
};
const round2 = (n) => Math.round(n * 100) / 100;

export function emptyComp() {
  return { address: "", type: "", bed: "", bath: "", sqft: "", rent: "", utilities: "", status: "Leased", date: "", dom: "", excluded: false };
}

export function compStats(comps) {
  const inc = (comps || []).filter((c) => !c.excluded && num(c.rent) != null);
  const leased = inc.filter((c) => /leased/i.test(c.status || ""));
  const basis = leased.length ? leased : inc;
  const rents = basis.map((c) => num(c.rent)).sort((a, b) => a - b);
  const avg = rents.length ? rents.reduce((a, b) => a + b, 0) / rents.length : null;
  const median = rents.length ? (rents.length % 2 ? rents[(rents.length - 1) / 2] : (rents[rents.length / 2 - 1] + rents[rents.length / 2]) / 2) : null;
  const perFt = inc.filter((c) => num(c.sqft) > 0).map((c) => num(c.rent) / num(c.sqft));
  const doms = inc.map((c) => num(c.dom)).filter((n) => n != null);
  return {
    count: inc.length,
    basis: leased.length ? "leased" : inc.length ? "all" : "none",
    avg: avg != null ? round2(avg) : null,
    median: median != null ? round2(median) : null,
    min: rents.length ? rents[0] : null,
    max: rents.length ? rents[rents.length - 1] : null,
    perSqFt: perFt.length ? round2(perFt.reduce((a, b) => a + b, 0) / perFt.length) : null,
    dom: doms.length ? Math.round(doms.reduce((a, b) => a + b, 0) / doms.length) : null,
  };
}

// Owner income: package fee (less the first-year discount) + HST, monthly to owner, placement fee.
export function ownerIncome(a, rates = {}) {
  const pkg = PACKAGES.find(([k]) => k === a.package) || PACKAGES[0];
  const base = Number(rates[pkg[2]] ?? (pkg[0] === "standard" ? 175 : pkg[0] === "maintenance" ? 275 : 325));
  const hstPct = Number(rates.hst ?? 13);
  const discount = Math.max(0, Number(a.first_year_discount || 0));
  const fee = Math.max(0, base - discount);
  const feeHst = round2(fee * (1 + hstPct / 100));
  const rent = num(a.rec_rent);
  const half = Number(rates.leasing_standard ?? 0.5);
  return {
    packageName: pkg[1],
    base,
    discount,
    fee,
    hstPct,
    feeHst,
    rent,
    toOwner: rent != null ? round2(rent - feeHst) : null,
    placement: rent != null ? round2(rent * half * (1 + hstPct / 100)) : null,
    halfLabel: half === 0.5 ? "half of one month's rent" : `${half} months' rent`,
  };
}

// Rows copied from an MLS export (tab or comma separated, with or without a header row) → comps.
const HEADERS = {
  address: /address|street|location/i,
  type: /type|style|property/i,
  bed: /^bed|bedroom|beds|br\b/i,
  bath: /bath|ba\b/i,
  sqft: /sq|size|area|ft/i,
  rent: /rent|price|lease|list|sold|amount/i,
  utilities: /utilit|heat|hydro|incl/i,
  status: /status/i,
  date: /date|leased on|listed|contract|close/i,
  dom: /dom|days/i,
};
function splitLine(line, sep) {
  if (sep === "\t") return line.split("\t");
  const out = [];
  let cur = "";
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
export function parseComps(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  if (!lines.length) return { rows: [], columns: [], map: {} };
  const sep = lines[0].includes("\t") ? "\t" : ",";
  const grid = lines.map((l) => splitLine(l, sep).map((c) => c.trim()));
  const first = grid[0];
  const looksHeader = first.some((c) => /[a-z]/i.test(c)) && !first.some((c) => /^\$?\d[\d,]*(\.\d+)?$/.test(c) && Number(c.replace(/[$,]/g, "")) > 300);
  const columns = looksHeader ? first : first.map((_, i) => `Column ${i + 1}`);
  const body = looksHeader ? grid.slice(1) : grid;
  const map = {};
  if (looksHeader) {
    for (const [field, re] of Object.entries(HEADERS)) {
      const i = columns.findIndex((c, idx) => re.test(c) && !Object.values(map).includes(idx));
      if (i >= 0) map[field] = i;
    }
  } else {
    ["address", "type", "bed", "bath", "sqft", "rent", "utilities", "status", "date", "dom"].forEach((f, i) => i < columns.length && (map[f] = i));
  }
  return { rows: body, columns, map };
}
export function applyMap(rows, map) {
  return rows.slice(0, MAX_COMPS).map((r) => {
    const c = emptyComp();
    for (const [field, i] of Object.entries(map)) if (i != null && i !== "" && r[i] != null) c[field] = String(r[i]).trim();
    if (c.rent) c.rent = String(num(c.rent) ?? c.rent);
    if (c.sqft) c.sqft = String(num(c.sqft) ?? c.sqft);
    const s = String(c.status || "");
    c.status = /lease|sold|rented/i.test(s) ? "Leased" : /expir|cancel|terminat/i.test(s) ? "Expired" : /act|new|avail/i.test(s) ? "Active" : s || "Leased";
    return c;
  });
}

export function blankAnalysis(prefill = {}) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  return {
    prepared_for_name: "",
    prepared_for_email: "",
    prepared_by: "Rishi Bakshi, Broker",
    analysis_date: today,
    address: "",
    neighbourhood: "",
    prop_type: "",
    bedrooms: "",
    bathrooms: "",
    basement_bedrooms: "",
    basement_bathrooms: "",
    sq_ft: "",
    size_note: "",
    features: "",
    parking: "",
    laundry: "",
    air_conditioning: "",
    condition: "",
    comps: [],
    rec_rent: "",
    range_low: "",
    range_high: "",
    utilities: "",
    time_to_lease: "",
    target_move_in: "",
    how_notes: DEFAULT_HOW.slice(),
    plan_notes: DEFAULT_PLAN.slice(),
    package: "standard",
    first_year_discount: 25,
    status: "draft",
    ...prefill,
  };
}

// Database row ↔ form values (numbers as strings in the form; empty strings saved as null).
const NUMERIC = ["bedrooms", "bathrooms", "basement_bedrooms", "basement_bathrooms", "sq_ft", "rec_rent", "range_low", "range_high", "first_year_discount"];
export const FIELDS = [
  "inquiry_id", "owner_id", "property_id", "prepared_for_name", "prepared_for_email", "prepared_by", "analysis_date", "address",
  "neighbourhood", "prop_type", "bedrooms", "bathrooms", "basement_bedrooms", "basement_bathrooms", "sq_ft", "size_note", "features", "parking", "laundry", "air_conditioning",
  "condition", "comps", "rec_rent", "range_low", "range_high", "utilities", "time_to_lease", "target_move_in", "how_notes",
  "plan_notes", "package", "first_year_discount",
];
export function toRow(f) {
  const row = {};
  for (const k of FIELDS) {
    let v = f[k];
    if (NUMERIC.includes(k)) v = num(v);
    else if (k === "how_notes" || k === "plan_notes") v = (v || []).map((s) => String(s || "").trim()).filter(Boolean);
    else if (k === "comps") v = (v || []).slice(0, MAX_COMPS);
    else if (typeof v === "string") v = v.trim() || null;
    row[k] = v === undefined ? null : v;
  }
  if (row.first_year_discount == null) row.first_year_discount = 0;
  if (!row.package) row.package = "standard";
  if (!row.prepared_by) row.prepared_by = "Rishi Bakshi, Broker";
  return row;
}
export function fromRow(r) {
  const f = blankAnalysis();
  for (const k of FIELDS) if (r[k] != null) f[k] = NUMERIC.includes(k) ? String(r[k]) : r[k];
  f.how_notes = (r.how_notes || []).length ? r.how_notes : f.how_notes;
  f.plan_notes = (r.plan_notes || []).length ? r.plan_notes : f.plan_notes;
  return { ...f, id: r.id, status: r.status, sent_at: r.sent_at, pdf_versions: r.pdf_versions || [] };
}

// "2 + 1" (main + basement), MLS style. Returns null when the main count is blank.
export function plusCount(main, basement) {
  const m = num(main);
  const b = num(basement);
  if (m == null) return null;
  const f = (n) => String(n).replace(/\.0$/, "");
  return b ? `${f(m)} + ${f(b)}` : f(m);
}
