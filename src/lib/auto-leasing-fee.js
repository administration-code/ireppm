import "server-only";
import { sendMail, staffEmails } from "@/lib/application-review";
import { primaryTenant } from "@/lib/rent";

// Leasing fees added automatically once a new tenancy's first month and last month's rent are both in
// (runs in the daily job). Managed properties: a leasing fee line on that month's landlord statement.
// Leasing-only: a draft leasing fee invoice. The standard rate (half a month's rent + HST) is used; staff change
// it to MLS or remove it on the statement or invoice. The Rishi/Chuck split and loan shares follow automatically
// (leasing_fee_splits reads statement lines, and invoice lines once the invoice is sent).

const STARTS_FROM = "2026-11-01"; // new tenancies from here on; earlier ones were billed by hand
const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (n) => `$${(Math.round(Number(n) * 100) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthStart = (d) => `${String(d).slice(0, 7)}-01`;
const nextMonth = (p) => {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
};

export async function autoLeasingFees(sb) {
  const { data: rates } = await sb.from("service_rates").select("key, amount").in("key", ["leasing_standard", "hst"]);
  const rate = Object.fromEntries((rates || []).map((r) => [r.key, Number(r.amount)]));
  const months = rate.leasing_standard > 0 ? rate.leasing_standard : 0.5;
  const hstPct = rate.hst >= 0 ? rate.hst : 13;

  const cols =
    "id, rent, start_date, last_month_deposit, status, unit:units(id, label, management_type, property:properties(id, address, owner_id)), tenancy_tenants(full_name, is_primary, created_at)";
  const query = (c) => sb.from("tenancies").select(c).gte("start_date", STARTS_FROM).in("status", ["upcoming", "active", "notice"]);
  // no_leasing_fee (0125): roommate replacement, found by others, waived, or a fee that was deleted. Never re-added.
  let { data: tenancies, error: tErr } = await query(`${cols}, no_leasing_fee`);
  if (tErr) ({ data: tenancies } = await query(cols));
  const list = (tenancies || []).filter((t) => Number(t.rent) > 0 && t.unit?.property?.id && !t.no_leasing_fee);
  if (!list.length) return { added: 0 };
  const ids = list.map((t) => t.id);

  const propIds = [...new Set(list.map((t) => t.unit.property.id))];
  const [{ data: billed }, { data: invoiced }, { data: pays }, { data: unlinked }, { data: handInvoices }] = await Promise.all([
    sb.from("statement_items").select("tenancy_id").eq("kind", "leasing_fee").in("tenancy_id", ids),
    sb.from("invoices").select("staff_note").ilike("staff_note", "%auto-leasing:%"),
    sb.from("payments").select("tenancy_id, kind, method, received_on, period, status").in("tenancy_id", ids).in("status", ["matched", "split"]),
    // Leasing fees added by hand without the tenancy linked (any month): matched by unit or tenant name below.
    sb.from("statement_items").select("id, property_id, description, period").eq("kind", "leasing_fee").is("tenancy_id", null).in("property_id", propIds),
    // Leasing fees invoiced by hand (leasing-only units): matched by unit or tenant name below, any date.
    sb.from("invoice_lines").select("description, invoice:invoices!inner(property_id, status, title, staff_note)").eq("category", "leasing_fee").in("invoice.property_id", propIds),
  ]);
  const done = new Set([
    ...(billed || []).map((b) => b.tenancy_id),
    ...(invoiced || []).flatMap((i) => [...String(i.staff_note || "").matchAll(/auto-leasing:([0-9a-f-]{36})/g)].map((m) => m[1])),
  ]);

  const added = [];
  const words = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w));
  const used = new Set();
  for (const t of list) {
    if (done.has(t.id)) continue;
    // A fee already on the property's statements for this unit or tenant (added by hand, not linked): link it, don't add another.
    const unitWords = words(t.unit.label).join(" ");
    const names = (t.tenancy_tenants || []).flatMap((p) => words(p.full_name).slice(0, 1));
    const existing = (unlinked || []).find((i) => {
      if (used.has(i.id) || i.property_id !== t.unit.property.id) return false;
      const d = ` ${words(i.description).join(" ")} `;
      const unitHit = unitWords && d.includes(` ${unitWords} `);
      const nameHit = names.some((n) => d.includes(` ${n} `));
      return unitHit || nameHit;
    });
    if (existing) {
      used.add(existing.id);
      await sb.from("statement_items").update({ tenancy_id: t.id }).eq("id", existing.id).is("tenancy_id", null);
      continue;
    }
    const invoicedByHand = (handInvoices || []).some((l) => {
      const inv = l.invoice || {};
      if (inv.property_id !== t.unit.property.id || inv.status === "void" || /auto-leasing:/.test(inv.staff_note || "")) return false;
      const d = ` ${words(`${l.description} ${inv.title || ""}`).join(" ")} `;
      return (unitWords && d.includes(` ${unitWords} `)) || names.some((n) => d.includes(` ${n} `));
    });
    if (invoicedByHand) continue;
    const mine = (pays || []).filter((p) => p.tenancy_id === t.id && p.method !== "last_month_applied");
    const first = mine.filter((p) => p.kind === "rent" && (!p.period || p.period >= monthStart(t.start_date))).sort((a, b) => a.received_on.localeCompare(b.received_on))[0];
    const lmrNeeded = Number(t.last_month_deposit || 0) > 0;
    const lmr = mine.filter((p) => p.kind === "last_month_rent").sort((a, b) => a.received_on.localeCompare(b.received_on))[0];
    if (!first || (lmrNeeded && !lmr)) continue;

    const when = [first.received_on, lmr?.received_on].filter(Boolean).sort().pop();
    const fee = Math.round(Number(t.rent) * months * 100) / 100;
    const hst = Math.round(fee * hstPct) / 100;
    const total = (cents(fee) + cents(hst)) / 100;
    const who = primaryTenant(t);
    const label = t.unit.label || "unit";
    const description = `Leasing fee: ${who}, ${label} (${money(fee)} + HST)`;
    const place = [t.unit.property.address, label].join(", ");

    if (t.unit.management_type === "leasing_only") {
      const { data: owner } = t.unit.property.owner_id
        ? await sb.from("owners").select("name, email, mailing_address").eq("id", t.unit.property.owner_id).maybeSingle()
        : { data: null };
      const { data: inv, error } = await sb
        .from("invoices")
        .insert({
          status: "draft",
          owner_id: t.unit.property.owner_id,
          property_id: t.unit.property.id,
          bill_to_name: owner?.name || t.unit.property.address,
          bill_to_email: owner?.email || null,
          bill_to_address: owner?.mailing_address || null,
          title: `Leasing fee: ${place}`,
          issue_date: new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" }),
          hst_percent: hstPct,
          staff_note: `Made automatically when first and last were received (${when}). auto-leasing:${t.id}`,
        })
        .select("id")
        .single();
      if (error) {
        console.error("[auto-leasing] invoice failed:", error.message);
        continue;
      }
      await sb.from("invoice_lines").insert({ invoice_id: inv.id, sort: 1, category: "leasing_fee", description: `Leasing fee: ${who}, ${place}`, quantity: months, unit_price: Number(t.rent), taxable: true });
      added.push({ place, total, kind: "invoice", when, link: `/admin/invoices/${inv.id}` });
    } else {
      // The tenancy's start month, or the month first and last were both in if that's later. A month
      // with nothing left to pay moves the fee on (database trigger, 0120).
      let period = [monthStart(t.start_date), monthStart(when)].sort().pop();
      let res = await sb.from("statement_items").insert({ property_id: t.unit.property.id, period, kind: "leasing_fee", tenancy_id: t.id, description, amount: -total }).select("id, period").single();
      if (res.error && /lock|closed|period/i.test(res.error.message || "")) {
        period = nextMonth(period); // that month is locked: put it on the next statement
        res = await sb.from("statement_items").insert({ property_id: t.unit.property.id, period, kind: "leasing_fee", tenancy_id: t.id, description, amount: -total }).select("id, period").single();
      }
      if (res.error) {
        console.error("[auto-leasing] statement line failed:", res.error.message);
        continue;
      }
      added.push({ place, total, kind: "statement", when, period: res.data?.period || period });
    }
  }

  if (added.length) {
    await sendMail({
      to: staffEmails(),
      subject: `Leasing fee${added.length === 1 ? "" : "s"} added: ${added.map((a) => a.place).join("; ")}`.slice(0, 150),
      lines: [
        "First and last month's rent are in, so the leasing fee was added at the standard rate (half a month's rent + HST):",
        added
          .map((a) =>
            a.kind === "invoice"
              ? `• ${a.place}: ${money(a.total)} on a draft invoice (leasing-only). Check it and send it.`
              : `• ${a.place}: ${money(a.total)} on the ${a.period.slice(0, 7)} landlord statement.`
          )
          .join("\n"),
        "If it was an MLS lease, a roommate replacement with no fee, or a different arrangement, change or remove it on the statement or invoice. Rishi's and Chuck's shares follow automatically.",
      ],
      link: "https://ireppm.ca/admin/accounting/commissions",
      linkLabel: "Open Commissions & Loans",
    }).catch((err) => console.error("[auto-leasing] email failed:", err?.message || err));
  }
  return { added: added.length };
}
