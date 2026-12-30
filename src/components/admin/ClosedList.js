"use client";

import { useState } from "react";

// Decided applications, tucked away: declined, withdrawn, or approved with the lease signed.
export default function ClosedList({ count, what, children }) {
  const [show, setShow] = useState(false);
  if (!count) return null;
  return (
    <div className="stack" style={{ gap: 12 }}>
      <button type="button" className="btn ghost sm" style={{ justifySelf: "start" }} aria-expanded={show} onClick={() => setShow((v) => !v)}>
        {show ? `Hide Closed (${count})` : `Show Closed (${count})`}
      </button>
      {show ? (
        <>
          <p className="small" style={{ margin: 0 }}>
            Closed {what}: declined, withdrawn, or approved with the lease signed. Notes stay here; files are deleted on the privacy schedule.
            For a signed lease, the application is also on the unit&apos;s page.
          </p>
          {children}
        </>
      ) : null}
    </div>
  );
}
