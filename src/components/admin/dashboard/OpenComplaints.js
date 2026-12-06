import Link from "next/link";
import { shortDate } from "@/lib/rent";
import { num, plural } from "@/lib/dashboard";
import { ASSIGNEES, CATEGORIES, STATUSES } from "@/lib/complaints";

// Staff dashboard: open tenant complaints, urgent first.
export default function OpenComplaints({ complaints }) {
  const list = complaints || [];
  if (!list.length) return null;
  const urgent = list.filter((c) => c.severity === "urgent").length;
  return (
    <section className="panel-box dash-section" aria-labelledby="dash-complaints-title">
      <div className="dash-section-head">
        <h2 id="dash-complaints-title">Open Complaints</h2>
        <Link href="/admin/complaints" className="small dash-link">
          All complaints →
        </Link>
      </div>
      <p className="small">
        {plural(num(list.length), "open complaint")}
        {urgent ? ` · ${urgent} urgent` : ""}
      </p>
      <ul className="dash-list">
        {list.slice(0, 8).map((c) => (
          <li key={c.id} className="dash-item">
            <span>
              <Link href={`/admin/complaints/${c.id}`} className={c.severity === "urgent" ? "addr cmp-urgent-text" : "addr"}>
                {CATEGORIES[c.category]}
              </Link>
              <span className="small dash-block">
                {[c.unit?.property?.address || c.property?.address, c.unit?.label && !/^whole/i.test(c.unit.label) ? c.unit.label : ""].filter(Boolean).join(", ")}
              </span>
              <span className="small dash-block">
                Received {shortDate(String(c.received_at).slice(0, 10))} · {c.assignee ? ASSIGNEES[c.assignee] : "Not assigned"}
              </span>
            </span>
            <span className="row" style={{ gap: 6 }}>
              {c.severity === "urgent" ? <span className="pill cmp-urgent">Urgent</span> : null}
              <span className={`pill cmp-${c.status}`}>{STATUSES[c.status]}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
