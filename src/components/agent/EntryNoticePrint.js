"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { getBrowserClient } from "@/lib/supabase";
import { SITE } from "@/lib/site";
import { IRepMark } from "@/components/Brand";

// A printable written notice of entry (RTA s. 27) for tenants with no email on file.
export default function EntryNoticePrint() {
  const id = useSearchParams().get("id");
  const { user, ready, openSignIn } = useAuth();
  const [n, setN] = useState(null);
  useEffect(() => {
    if (!user || !id) return;
    (async () => {
      const { data } = await getBrowserClient().auth.getSession();
      const res = await fetch(`/api/agent/maintenance/entry?print=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${data?.session?.access_token || ""}` } }).catch(() => null);
      setN(res ? await res.json().catch(() => ({ error: "Something went wrong." })) : { error: "Couldn't reach the server." });
    })();
  }, [user, id]);

  if (!ready) return <p className="small">Loading…</p>;
  if (!user)
    return (
      <button type="button" className="btn primary" onClick={() => openSignIn(`/agent/entry-notice?id=${id}`)}>
        Sign in
      </button>
    );
  if (!n) return <p className="small">Loading…</p>;
  if (n.error) return <div className="warnbox">{n.error}</div>;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="receipt-tools no-print">
        <button type="button" className="btn primary sm" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <article className="receipt" aria-labelledby="en-title">
        <header className="receipt-head">
          <div className="receipt-brand">
            <IRepMark />
            <span className="wm">
              <b>IREP</b>
              <i>PROPERTY MANAGEMENT</i>
            </span>
          </div>
          <address className="receipt-office">
            {SITE.name}
            <br />
            {SITE.address}
            <br />
            {SITE.phone}
            <br />
            {SITE.email}
          </address>
        </header>
        <h1 id="en-title" className="receipt-title">
          Notice of Entry
        </h1>
        <p>
          <b>To:</b> {n.tenants.length ? n.tenants.join(", ") : "The tenant(s)"}
          <br />
          <b>Rental unit:</b> {n.place}
          {n.city ? `, ${n.city}` : ""}
        </p>
        <p>
          This is written notice that IRep Property Management, the landlord&apos;s agent, will enter your rental unit on{" "}
          <b>{n.when}</b>.
        </p>
        <p>
          <b>Reason for entry:</b> {n.why}
          <br />
          <b>Who will enter:</b> {n.who}
        </p>
        <p>
          You don&apos;t need to be home. If the time is a problem, please call {SITE.phone} or email {SITE.email} and we&apos;ll do our best to work around it.
        </p>
        <p className="small">This notice is given under section 27 of the Residential Tenancies Act, 2006 (at least 24 hours&apos; written notice; entry between 8 a.m. and 8 p.m.).</p>
        <p>
          Date given: {n.given}
          <br />
          IRep Property Management
        </p>
      </article>
    </div>
  );
}
