"use client";

import { useCallback, useEffect, useState } from "react";
import SecureUpload, { portalCall } from "@/components/banking/SecureUpload";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" }) : "");
const STATUS = {
  none: { text: "Not provided", cls: "as-withdrawn" },
  received: { text: "Received, being set up", cls: "us-applicant" },
  active: { text: "Payouts set up through PayProp", cls: "us-leased" },
};

// Owner portal: upload a void cheque or direct deposit form for payouts. Stored as Sensitive, staff only.
export default function OwnerBankingCard() {
  const [state, setState] = useState(null);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const load = useCallback(() => portalCall("/api/owner/banking", "GET").then(setState, () => setState({ status: "unavailable" })), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!state || state.status === "unavailable" || state.owner === false) return null;
  const s = STATUS[state.status] || STATUS.none;

  return (
    <section className="boxed stack" aria-labelledby="sec-own-bank" id="banking">
      <div className="req-top" style={{ alignItems: "center" }}>
        <h2 id="sec-own-bank" className="sec-title" style={{ margin: 0 }}>
          Payout Banking Details
        </h2>
        <span className={`pill ${s.cls}`}>{s.text}</span>
      </div>
      <p className="small" style={{ margin: 0 }}>
        To get your payouts by direct deposit, upload a void cheque or your bank&apos;s direct deposit form (a PDF or a clear photo). It&apos;s kept
        on a private, staff-only part of our portal and used only to set up your payouts in PayProp. Please don&apos;t email banking details.
      </p>
      {state.status === "received" ? (
        <p className="small" style={{ margin: 0 }}>
          Received {day(state.at)}. We&apos;ll email you when your payouts are set up.
        </p>
      ) : state.status === "active" ? (
        <p className="small" style={{ margin: 0 }}>
          Set up {day(state.at)}. If your bank account changes, upload the new details here.
        </p>
      ) : null}
      {done ? (
        <div className="okbox" role="status">
          Thanks. We&apos;ve received your banking details and will confirm once payouts are set up.
        </div>
      ) : null}
      {open ? (
        <SecureUpload
          endpoint="/api/owner/banking"
          label="Void cheque or direct deposit form"
          onDone={() => {
            setOpen(false);
            setDone(true);
            load();
          }}
        />
      ) : (
        <div>
          <button type="button" className="btn ghost sm" onClick={() => { setDone(false); setOpen(true); }}>
            {state.status === "none" ? "Upload Banking Details" : "Upload New Banking Details"}
          </button>
        </div>
      )}
    </section>
  );
}
