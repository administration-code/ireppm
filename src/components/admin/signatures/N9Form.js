"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import TenancyPicker from "@/components/admin/TenancyPicker";
import { getBrowserClient } from "@/lib/supabase";
import { loadTenancyOptions } from "@/lib/rent";
import { docusignApi } from "@/lib/signatures";

const longDate = (iso) =>
  iso ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : "";

// Staff prepare a tenant's N9 (the LTB's Tenant's Notice to End the Tenancy), filled in from the tenancy.
// Only the tenants sign, in the form's own signature and date boxes on page 3. No landlord signer.
export default function N9Form({ ctx }) {
  const router = useRouter();
  const [tenancies, setTenancies] = useState([]);
  const [f, setF] = useState(() => ({
    tenancy_id: ctx.tenancy?.id || "",
    termination_date: "",
    phone: (ctx.tenancy?.tenancy_tenants || []).find((t) => t.is_primary)?.phone || ctx.tenancy?.tenancy_tenants?.[0]?.phone || "",
  }));
  const [prep, setPrep] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    loadTenancyOptions({ includePast: false }).then(setTenancies, () => setTenancies([]));
  }, []);

  // What the form will say, and the earliest date the tenant can give.
  useEffect(() => {
    let live = true;
    setPrep(null);
    if (!f.tenancy_id) return;
    getBrowserClient()
      .rpc("n9_prepare", { p_tenancy_id: f.tenancy_id, p_termination: f.termination_date || null })
      .then(({ data }) => live && setPrep(data || null));
    return () => {
      live = false;
    };
  }, [f.tenancy_id, f.termination_date]);

  const set = (k) => (e) => {
    const v = e?.target ? e.target.value : e;
    setF((s) => {
      const next = { ...s, [k]: v };
      if (k === "tenancy_id") {
        const people = tenancies.find((t) => t.id === v)?.tenancy_tenants || [];
        next.phone = (people.find((t) => t.is_primary) || people[0])?.phone || "";
        next.termination_date = "";
      }
      return next;
    });
    setError("");
  };

  const tenants = (prep?.tenants || []).filter((t) => t.full_name);
  const signing = tenants.filter((t) => t.email);
  const noEmail = prep && !signing.length;

  async function go(send) {
    setError("");
    if (!f.tenancy_id) return setError("Choose the tenancy.");
    if (!f.termination_date) return setError("Choose the termination date.");
    if (send && !window.confirm("This emails the N9 to the tenants on the lease to sign. Send it now?")) return;
    setBusy(send ? "send" : "draft");
    try {
      const res = await docusignApi("/n9", { body: { ...f, send } });
      router.push(`/admin/signatures/${res.id}`);
    } catch (err) {
      setError(err.message);
      setBusy("");
      if (err.id) router.push(`/admin/signatures/${err.id}`);
    }
  }

  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={(e) => e.preventDefault()}>
      <section className="boxed stack">
        <h2 className="sub-title">Tenancy</h2>
        <TenancyPicker id="n9-t" label="Tenancy" tenancies={tenancies} value={f.tenancy_id} onChange={set("tenancy_id")} />
        {noEmail ? <div className="warnbox">No tenant on this tenancy has an email. Add one on the tenancy first.</div> : null}
        <div className="row2">
          <div className="field">
            <label htmlFor="n9-date">Termination date</label>
            <input id="n9-date" type="date" value={f.termination_date} min={prep?.earliest || undefined} onChange={set("termination_date")} />
            {prep?.earliest ? (
              <span className="small">
                Earliest: {longDate(prep.earliest)}. It must be the last day of a rental period
                {prep.fixed_term_end ? ` or the end of the term (${longDate(prep.fixed_term_end)})` : ""}.
              </span>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="n9-phone">Tenant&apos;s phone (optional)</label>
            <input id="n9-phone" value={f.phone} onChange={set("phone")} inputMode="tel" placeholder="519-555-0123" />
            <span className="small">Printed on page 3. The tenant can fill it in or change it when they sign.</span>
          </div>
        </div>
        {prep && f.termination_date && prep.error ? (
          <div className="warnbox" role="status">
            {String(prep.error).replace("Check your email from DocuSign.", "Check the Signatures page.")}
          </div>
        ) : null}
      </section>

      {prep ? (
        <section className="boxed stack">
          <h2 className="sub-title">On the Form</h2>
          <dl className="kv">
            <dt>To (landlord)</dt>
            <dd>{prep.landlord_name}</dd>
            <dt>From (tenants)</dt>
            <dd>{tenants.map((t) => t.full_name).join(", ") || "No tenants on file"}</dd>
            <dt>Rental unit</dt>
            <dd>{prep.address}</dd>
            <dt>Termination date</dt>
            <dd>{f.termination_date ? longDate(f.termination_date) : "Not chosen yet"}</dd>
            <dt>Signed by</dt>
            <dd>
              {signing.length
                ? `${signing.map((t) => t.full_name).join(", ")} (the Tenant box is ticked; signature and date go in the form's boxes on page 3)`
                : "Nobody yet: no tenant has an email"}
              {tenants.length > signing.length ? `. Left off (no email): ${tenants.filter((t) => !t.email).map((t) => t.full_name).join(", ")}` : ""}
            </dd>
          </dl>
          <p className="small" style={{ margin: 0 }}>
            The landlord doesn&apos;t sign an N9. IRep gets a copy when it&apos;s signed.
          </p>
        </section>
      ) : null}

      {error ? (
        <div className="warnbox" role="alert">
          {error}
        </div>
      ) : null}
      <div className="req-actions">
        <button type="button" className="btn primary" onClick={() => go(false)} disabled={Boolean(busy) || noEmail}>
          {busy === "draft" ? "Saving…" : "Save as Draft to Check in DocuSign"}
        </button>
        <button type="button" className="btn ghost" onClick={() => go(true)} disabled={Boolean(busy) || noEmail}>
          {busy === "send" ? "Sending…" : "Send Now"}
        </button>
      </div>
      <p className="small" style={{ margin: 0 }}>
        When every tenant has signed, the tenancy is put on notice for the termination date, the same as an N9 a tenant gives from their portal.
      </p>
    </form>
  );
}
