"use client";

import { useState } from "react";
import SendButtons from "@/components/admin/signatures/SendButtons";
import { MAX_TENANTS, leaseTotal, partialRent } from "@/lib/docusign-templates";
import { LEASE_DEFAULTS } from "@/lib/lease-defaults";
import { baseFields, tenantsOf } from "@/lib/signature-context";

// Rooms in a rooming house are usually rented with utilities included.
const isRoom = (unit) => /room/i.test(`${unit?.unit_type || ""} ${unit?.label || ""}`);

// Utilities and services the lease starts from: the unit's listing when there is one, otherwise rooms all-inclusive.
function defaultServices(ctx) {
  const l = ctx.listing;
  const inc = (l?.utilities_included || []).map((x) => String(x).toLowerCase());
  const room = isRoom(ctx.unit);
  const util = l?.utilities_included
    ? {
        electricity: inc.some((x) => /hydro|electric/.test(x)) ? "landlord" : "tenant",
        heat: inc.some((x) => /heat|gas/.test(x)) ? "landlord" : "tenant",
        water: inc.some((x) => /water/.test(x)) ? "landlord" : "tenant",
      }
    : room
      ? { electricity: "landlord", heat: "landlord", water: "landlord" }
      : { electricity: "tenant", heat: "tenant", water: "tenant" };
  const laundry = { included: "no_charge", pay_per_use: "per_use", not_included: "none" }[l?.laundry_option] || (room ? "no_charge" : "none");
  return {
    utilities: util,
    svc: {
      gas: util.heat === "landlord",
      ac: (l?.features || []).some((x) => /air|a\/c/i.test(String(x))),
      storage: false,
      laundry,
      guest_parking: "none",
    },
  };
}

export default function LeaseForm({ ctx }) {
  const t = ctx.tenancy;
  // An applicant added by staff: their rent, deposits, move-in date and guarantor.
  const ap = !t ? ctx.applicant : null;
  // Leasing only: IRep found the tenant; the landlord manages and collects rent. No IRep references.
  // A unit can be flagged leasing-only from before IRep took the property over: if IRep manages the property
  // (a signed management contract or a tenancy IRep collects rent for), the lease is a managed one.
  const leasingOnly = ctx.unit?.management_type === "leasing_only" && !ctx.irepManages;
  const services = defaultServices(ctx);
  const [f, setF] = useState(() => ({
    ...baseFields(ctx),
    tenants: tenantsOf(ctx),
    start_date: t?.start_date || ap?.move_in_date || "",
    term: t?.end_date ? "fixed" : "monthly",
    end_date: t?.end_date || "",
    base_rent: t?.rent ?? ap?.rent ?? ctx.unit?.market_rent ?? "",
    parking_rent: "",
    parking: "",
    rent_due_day: t?.rent_due_day || 1,
    rent_deposit: t?.last_month_deposit ?? t?.rent ?? ap?.last_month_deposit ?? ap?.rent ?? "",
    key_deposit: t?.key_deposit ?? (Number(ap?.key_deposit || 0) > 0 ? ap.key_deposit : ""),
    condo: false,
    guarantor_needed: Boolean(ap?.guarantor_name),
    guarantor_name: ap?.guarantor_name || "",
    guarantor_email: ap?.guarantor_email || "",
    rent_payable_to: leasingOnly ? baseFields(ctx).landlord_name || "" : LEASE_DEFAULTS.rentPayableTo,
    payment_methods: leasingOnly ? "As directed by the landlord" : LEASE_DEFAULTS.paymentMethods,
    leasing_only: leasingOnly,
    utilities: services.utilities,
    svc: services.svc,
    partial_mode: "prorate",
    partial_amount: "",
    signer: { mode: "owner", name: "", email: "" },
  }));
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const setTenant = (i, k) => (e) =>
    setF((s) => ({ ...s, tenants: s.tenants.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) }));
  const setSigner = (k) => (e) => setF((s) => ({ ...s, signer: { ...s.signer, [k]: e.target.value } }));

  const getForm = () => {
    if (!f.unit_id) throw new Error("This lease isn't linked to a unit. Start it from the unit page.");
    if (f.guarantor_needed && (!f.guarantor_name.trim() || !f.guarantor_email.trim()))
      throw new Error("Add the guarantor's name and email, or untick the guarantor box.");
    const g = f.guarantor_needed ? {} : { guarantor_name: "", guarantor_email: "" };
    if (f.partial_mode === "custom" && !(Number(f.partial_amount) > 0)) throw new Error("Enter the partial-period rent, or choose pro-rated.");
    const { svc, ...rest } = f;
    return {
      ...rest,
      ...g,
      tenants: f.tenants.filter((x) => x.full_name.trim() || x.email.trim()),
      services: { gas: svc.gas, ac: svc.ac, storage: svc.storage, laundry: svc.laundry !== "none", guest_parking: svc.guest_parking !== "none" },
      laundry_charge: svc.laundry === "per_use" ? "per_use" : "no_charge",
      guest_parking_charge: svc.guest_parking === "per_use" ? "per_use" : "no_charge",
    };
  };

  const setUtil = (k) => (e) => setF((s) => ({ ...s, utilities: { ...s.utilities, [k]: e.target.value } }));
  const setSvc = (k) => (e) => setF((s) => ({ ...s, svc: { ...s.svc, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value } }));
  const setManaged = (e) =>
    setF((s) => {
      const lo = !e.target.checked;
      const owner = s.landlord_name || "";
      return {
        ...s,
        leasing_only: lo,
        rent_payable_to: s.rent_payable_to === (lo ? LEASE_DEFAULTS.rentPayableTo : owner) ? (lo ? owner : LEASE_DEFAULTS.rentPayableTo) : s.rent_payable_to,
        payment_methods:
          s.payment_methods === (lo ? LEASE_DEFAULTS.paymentMethods : "As directed by the landlord") ? (lo ? "As directed by the landlord" : LEASE_DEFAULTS.paymentMethods) : s.payment_methods,
      };
    });
  const prorated = partialRent(leaseTotal(f), f.start_date);

  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={(e) => e.preventDefault()}>
      <fieldset className="boxed stack">
        <legend className="sub-title">Management</legend>
        <label className="check">
          <input type="checkbox" checked={!f.leasing_only} onChange={setManaged} /> IRep manages this property and collects the rent
        </label>
        <p className="small" style={{ margin: 0 }}>
          {ctx.irepManages
            ? "On file: IRep manages this property (signed management contract or a tenancy IRep collects rent for)."
            : ctx.unit?.management_type === "leasing_only"
              ? "On file: leasing only. The landlord manages and collects the rent."
              : "On file: managed by IRep."}
        </p>
        {f.leasing_only ? (
          <div className="okbox">
            Leasing only: the lease leaves IRep out. Rent is payable to the landlord, notices and the emergency contact are the
            landlord&apos;s, and the landlord fills in their own notice address.
          </div>
        ) : null}
      </fieldset>
      <fieldset className="boxed stack">
        <legend className="sub-title">Services and Utilities</legend>
        <p className="small" style={{ margin: 0 }}>
          Section 5 of the lease. {ctx.listing ? "Started from the unit's listing." : isRoom(ctx.unit) ? "Rooms start all-inclusive." : ""} Check before sending.
        </p>
        <div className="row3">
          {[
            ["electricity", "Electricity"],
            ["heat", "Heat"],
            ["water", "Water"],
          ].map(([k, label]) => (
            <div className="field" key={k}>
              <label htmlFor={`l-u-${k}`}>{label} paid by</label>
              <select id={`l-u-${k}`} value={f.utilities?.[k] || "tenant"} onChange={setUtil(k)}>
                <option value="landlord">Landlord</option>
                <option value="tenant">Tenant</option>
              </select>
            </div>
          ))}
        </div>
        <div className="req-actions">
          <label className="check-line">
            <input type="checkbox" checked={f.svc.gas} onChange={setSvc("gas")} /> Gas included
          </label>
          <label className="check-line">
            <input type="checkbox" checked={f.svc.ac} onChange={setSvc("ac")} /> Air conditioning included
          </label>
          <label className="check-line">
            <input type="checkbox" checked={f.svc.storage} onChange={setSvc("storage")} /> Additional storage space included
          </label>
        </div>
        <div className="row2">
          <div className="field">
            <label htmlFor="l-laundry">On-site laundry</label>
            <select id="l-laundry" value={f.svc.laundry} onChange={setSvc("laundry")}>
              <option value="none">None</option>
              <option value="no_charge">Included, no charge</option>
              <option value="per_use">Pay per use</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="l-guest">Guest parking</label>
            <select id="l-guest" value={f.svc.guest_parking} onChange={setSvc("guest_parking")}>
              <option value="none">None</option>
              <option value="no_charge">Included, no charge</option>
              <option value="per_use">Pay per use</option>
            </select>
          </div>
        </div>
      </fieldset>
      <fieldset className="boxed stack">
        <legend className="sub-title">Tenants</legend>
        {f.tenants.map((x, i) => (
          <div className="row2" key={i}>
            <div className="field">
              <label htmlFor={`t-name-${i}`}>Tenant {i + 1} full legal name</label>
              <input id={`t-name-${i}`} value={x.full_name} onChange={setTenant(i, "full_name")} />
            </div>
            <div className="field">
              <label htmlFor={`t-email-${i}`}>Email</label>
              <input id={`t-email-${i}`} type="email" value={x.email} onChange={setTenant(i, "email")} />
            </div>
          </div>
        ))}
        <div className="req-actions">
          {f.tenants.length < MAX_TENANTS ? (
            <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, tenants: [...s.tenants, { full_name: "", email: "" }] }))}>
              Add a tenant
            </button>
          ) : null}
          {f.tenants.length > 1 ? (
            <button type="button" className="link-btn small" onClick={() => setF((s) => ({ ...s, tenants: s.tenants.slice(0, -1) }))}>
              Remove last
            </button>
          ) : null}
        </div>
        <p className="small">Each tenant also gets the Consent to Service by Email form in the same envelope.</p>
      </fieldset>

      <fieldset className="boxed stack">
        <legend className="sub-title">Term and Rent</legend>
        <div className="row3">
          <div className="field">
            <label htmlFor="l-start">Start date</label>
            <input id="l-start" type="date" value={f.start_date} onChange={set("start_date")} />
          </div>
          <div className="field">
            <label htmlFor="l-term">Term</label>
            <select id="l-term" value={f.term} onChange={set("term")}>
              <option value="fixed">Fixed term</option>
              <option value="monthly">Month-to-month</option>
            </select>
          </div>
          {f.term === "fixed" ? (
            <div className="field">
              <label htmlFor="l-end">End date</label>
              <input id="l-end" type="date" value={f.end_date} onChange={set("end_date")} />
            </div>
          ) : null}
        </div>
        <div className="row3">
          <div className="field">
            <label htmlFor="l-rent">Base rent ($/month)</label>
            <input id="l-rent" type="number" min="0" step="0.01" value={f.base_rent} onChange={set("base_rent")} />
          </div>
          <div className="field">
            <label htmlFor="l-parking-rent">Parking ($/month)</label>
            <input id="l-parking-rent" type="number" min="0" step="0.01" value={f.parking_rent} onChange={set("parking_rent")} />
          </div>
          <div className="field">
            <label htmlFor="l-due">Rent due day</label>
            <input id="l-due" type="number" min="1" max="31" value={f.rent_due_day} onChange={set("rent_due_day")} />
          </div>
        </div>
        <p className="small">Total monthly rent: ${leaseTotal(f).toFixed(2)}</p>
        {prorated ? (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row2">
              <div className="field">
                <label htmlFor="l-partial">Partial period ({prorated.from} to {prorated.to})</label>
                <select id="l-partial" value={f.partial_mode} onChange={set("partial_mode")}>
                  <option value="prorate">Pro-rated: ${prorated.amount.toFixed(2)}</option>
                  <option value="custom">Set the amount</option>
                  <option value="none">No partial period on the lease</option>
                </select>
              </div>
              {f.partial_mode === "custom" ? (
                <div className="field">
                  <label htmlFor="l-partial-amt">Partial-period rent</label>
                  <input id="l-partial-amt" type="number" min="0" step="0.01" value={f.partial_amount} placeholder={leaseTotal(f).toFixed(2)} onChange={set("partial_amount")} />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        <div className="row3">
          <div className="field">
            <label htmlFor="l-parking">Parking spaces (description)</label>
            <input id="l-parking" value={f.parking} onChange={set("parking")} />
          </div>
          <div className="field">
            <label htmlFor="l-lmr">Last month&apos;s rent deposit</label>
            <input id="l-lmr" type="number" min="0" step="0.01" value={f.rent_deposit} onChange={set("rent_deposit")} />
          </div>
          <div className="field">
            <label htmlFor="l-key">Key deposit</label>
            <input id="l-key" type="number" min="0" step="0.01" value={f.key_deposit} onChange={set("key_deposit")} />
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={f.condo} onChange={set("condo")} /> The unit is in a condominium
        </label>
      </fieldset>

      <fieldset className="boxed stack">
        <legend className="sub-title">Landlord and Signing</legend>
        <div className="row2">
          <div className="field">
            <label htmlFor="l-landlord">Landlord legal name</label>
            <input id="l-landlord" value={f.landlord_name} onChange={set("landlord_name")} />
          </div>
        </div>
        <p className="small">The landlord signs the lease. Leave these blank to use the owner on file.</p>
        {f.signer.mode === "owner" ? (
          <div className="row2">
            <div className="field">
              <label htmlFor="l-sname">Owner signer name</label>
              <input id="l-sname" value={f.signer.name} placeholder={ctx.owner?.name || ""} onChange={setSigner("name")} />
            </div>
            <div className="field">
              <label htmlFor="l-semail">Owner signer email</label>
              <input id="l-semail" type="email" value={f.signer.email} placeholder={ctx.owner?.email || ""} onChange={setSigner("email")} />
            </div>
          </div>
        ) : null}
        <label className="check">
          <input type="checkbox" checked={f.guarantor_needed} onChange={set("guarantor_needed")} />
          This tenancy needs a guarantor (only when the application didn&apos;t show enough on its own)
        </label>
        {f.guarantor_needed ? (
          <div className="row2">
            <div className="field">
              <label htmlFor="l-gname">Guarantor name</label>
              <input id="l-gname" value={f.guarantor_name} onChange={set("guarantor_name")} />
            </div>
            <div className="field">
              <label htmlFor="l-gemail">Guarantor email</label>
              <input id="l-gemail" type="email" value={f.guarantor_email} onChange={set("guarantor_email")} />
            </div>
          </div>
        ) : null}
        <div className="row2">
          <div className="field">
            <label htmlFor="l-payto">Rent payable to</label>
            <input id="l-payto" value={f.rent_payable_to} onChange={set("rent_payable_to")} />
          </div>
          <div className="field">
            <label htmlFor="l-paymethods">Payment methods</label>
            <input id="l-paymethods" value={f.payment_methods} onChange={set("payment_methods")} />
          </div>
        </div>
      </fieldset>

      <SendButtons kind="lease" getForm={getForm} />
    </form>
  );
}
