"use client";

import { useCallback, useEffect, useState } from "react";
import SecureUpload, { portalCall } from "@/components/banking/SecureUpload";

const longDay = (iso) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : "");
const STATUS = {
  none: { text: "Not signed up", cls: "as-withdrawn" },
  waiting: { text: "Waiting for your signature", cls: "us-applicant" },
  submitted: { text: "Submitted", cls: "us-applicant" },
  active: { text: "Active", cls: "us-leased" },
};

// Tenant dashboard: "Pay Rent Automatically (PAD)". PayProp's PAD form, filled in from the tenancy and signed in
// DocuSign; or, if that isn't possible, a blank form to download and upload securely.
export default function PadCard({ homes = [] }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState({ kind: "", text: "" });
  const [uploading, setUploading] = useState("");
  const load = useCallback(() => portalCall("/api/tenant/pad", "GET").then(setState, () => setState({ homes: [] })), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!state?.homes?.length) return null;
  const beforeCutoff = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" }) <= (state.cutoff || "2027-01-15");
  const label = (id) => (homes.length > 1 ? homes.find((h) => h.tenancy_id === id)?.address || "" : "");

  async function signUp(id) {
    setMsg({ kind: "", text: "" });
    setBusy(id);
    try {
      await portalCall("/api/tenant/pad", "POST", { action: "sign_up", tenancy_id: id });
      setMsg({ kind: "ok", text: "Check your email: DocuSign has sent you PayProp's PAD form. Your details are filled in; add your bank details and sign." });
      load();
    } catch (err) {
      setMsg({ kind: "err", text: err.message });
    }
    setBusy("");
  }

  return (
    <div className="stack" style={{ gap: 10 }} id="pad">
      <h3>Pay Rent Automatically (PAD)</h3>
      <p className="small" style={{ margin: 0 }}>
        With pre-authorized debit (PAD), your rent comes out of your bank account automatically through PayProp on the day it&apos;s due, so
        you never miss a payment.{" "}
        {beforeCutoff ? <b>Sign up by January 15 to start February 1, 2027 (later sign-ups start the following month).</b> : <b>Available now.</b>} You
        sign PayProp&apos;s form online: we fill in your details and
        you add your bank details. Your banking information goes through our secure portal only, never by email. You can cancel with 30
        days&apos; notice.
      </p>
      {state.homes.map((h) => {
        const s = STATUS[h.status] || STATUS.none;
        return (
          <div key={h.tenancy_id} className="stack" style={{ gap: 8 }}>
            <div className="req-top" style={{ alignItems: "center" }}>
              <span className="small">{label(h.tenancy_id) || "Status"}</span>
              <span className={`pill ${s.cls}`}>{s.text}</span>
            </div>
            {h.status === "none" ? (
              <>
                <p className="small" style={{ margin: 0 }}>
                  Your first automatic payment would be {longDay(h.first_payment)}.
                </p>
                <div className="req-actions">
                  <button type="button" className="btn primary sm" onClick={() => signUp(h.tenancy_id)} disabled={Boolean(busy)}>
                    {busy === h.tenancy_id ? "Preparing Your Form…" : "Sign Up"}
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => setUploading(uploading === h.tenancy_id ? "" : h.tenancy_id)}>
                    Upload a Signed Form Instead
                  </button>
                </div>
                {uploading === h.tenancy_id ? (
                  <div className="stack" style={{ gap: 6 }}>
                    <p className="small" style={{ margin: 0 }}>
                      Print and fill in the{" "}
                      <a href="/forms/payprop-pad-agreement.pdf" target="_blank" rel="noopener noreferrer">
                        PayProp PAD form
                      </a>
                      , sign it, then upload a PDF or clear photo here.
                    </p>
                    <SecureUpload
                      endpoint="/api/tenant/pad"
                      extra={{ tenancy_id: h.tenancy_id }}
                      label="Signed PAD form"
                      onDone={() => {
                        setUploading("");
                        setMsg({ kind: "ok", text: "Thanks. We've received your banking details and will confirm once PAD is set up." });
                        load();
                      }}
                    />
                  </div>
                ) : null}
              </>
            ) : h.status === "waiting" ? (
              <p className="small" style={{ margin: 0 }}>
                DocuSign has emailed you the form. Add your bank details and sign it there. Can&apos;t find it? Check your junk folder, or contact us.
              </p>
            ) : h.status === "submitted" ? (
              <p className="small" style={{ margin: 0 }}>
                We have your signed form and are setting it up in PayProp. We&apos;ll email you when it&apos;s active. Until then, keep paying the way you do now.
              </p>
            ) : (
              <p className="small" style={{ margin: 0 }}>
                Your rent comes out automatically on the day it&apos;s due. If your bank account changes, contact us through your portal.
              </p>
            )}
          </div>
        );
      })}
      {msg.text ? (
        <div className={msg.kind === "ok" ? "okbox" : "warnbox"} role={msg.kind === "ok" ? "status" : "alert"}>
          {msg.text}
        </div>
      ) : null}
    </div>
  );
}
