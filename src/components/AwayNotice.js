"use client";

import { usePathname } from "next/navigation";
import { SITE } from "@/lib/site";

const longDay = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { month: "long", day: "numeric" });

// Office away notice (SITE.away): shown everywhere except the staff pages, and only on the dates set.
export default function AwayNotice() {
  const path = usePathname() || "";
  const a = SITE.away;
  if (!a || path.startsWith("/admin")) return null;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  if (today < (a.showFrom || a.from) || today > a.until) return null;
  return (
    <div className="away-notice" role="region" aria-label="Holiday office hours">
      <div className="wrap">
        <p>
          <b>
            Holiday hours: our office is away from {longDay(a.from)} to {longDay(a.until)}, with limited access to email.
          </b>{" "}
          For urgent maintenance, log a request in your portal, email <a href={`mailto:${SITE.email}`}>{SITE.email}</a>, or contact {SITE.emergency.name} directly
          at <a href={`tel:${SITE.emergency.phone.replace(/\D/g, "")}`}>{SITE.emergency.phone}</a>.
        </p>
        <p className="away-911">
          <b>If it&apos;s an emergency or anyone&apos;s life is in danger, call 911 first.</b>
        </p>
      </div>
    </div>
  );
}
