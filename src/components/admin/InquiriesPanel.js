"use client";

import { useState } from "react";
import ContactLine from "@/components/admin/ContactLine";
import Communications from "@/components/admin/comms/Communications";
import DeleteRecord from "@/components/admin/DeleteRecord";
import { deleteLeasingRecord } from "@/lib/delete-records";
import { INQUIRY_STATUS, prettyDateTime, updateRow } from "@/lib/admin-requests";
import Link from "next/link";

function InquiryItem({ inquiry, onChange, onRemove }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [showEmails, setShowEmails] = useState(false);
  const statusId = `i-status-${inquiry.id}`;

  async function setStatus(status) {
    setSaving(true);
    setError("");
    try {
      await updateRow("landlord_inquiries", inquiry.id, { status });
      onChange({ ...inquiry, status });
    } catch {
      setError("That didn't save. Try again.");
    }
    setSaving(false);
  }

  return (
    <li className="req">
      <div className="req-top">
        <div className="req-who">
          <h3>{inquiry.name}</h3>
          <ContactLine phone={inquiry.phone} email={inquiry.email} />
        </div>
        <div className="field req-status">
          <label htmlFor={statusId}>Status</label>
          <select
            id={statusId}
            value={inquiry.status}
            disabled={saving}
            onChange={(e) => setStatus(e.target.value)}
          >
            {Object.entries(INQUIRY_STATUS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <dl className="req-facts">
        <div>
          <dt>Property</dt>
          <dd>{inquiry.property_address || "Not given"}</dd>
        </div>
        <div>
          <dt>Interested in</dt>
          <dd>{inquiry.interest || "Not given"}</dd>
        </div>
        <div>
          <dt>Received</dt>
          <dd>{prettyDateTime(inquiry.created_at)}</dd>
        </div>
      </dl>

      {inquiry.message ? <p className="req-note">{inquiry.message}</p> : null}
      {showEmails ? <Communications leadId={inquiry.id} title="Emails With This Lead" /> : null}
      <div className="req-actions">
        <button type="button" className="link-btn small" onClick={() => setShowEmails(!showEmails)}>
          {showEmails ? "Hide Emails" : "Show Emails"}
        </button>
        <Link className="btn ghost sm" href={`/admin/rental-analyses/new?inquiry=${inquiry.id}`}>
          Rental Analysis
        </Link>
        {error ? (
          <span className="small err" role="alert">
            {error}
          </span>
        ) : null}
        <span className="req-actions-end">
          <DeleteRecord
            summary={`the landlord inquiry from ${inquiry.name || inquiry.email || "this owner"}`}
            run={(reason) => deleteLeasingRecord("landlord_inquiry", inquiry.id, reason)}
            onDeleted={() => onRemove(inquiry.id)}
          />
        </span>
      </div>
    </li>
  );
}

export default function InquiriesPanel({ inquiries, onChange, onRemove }) {
  if (!inquiries.length) {
    return (
      <div className="empty">
        <h2>No Landlord Inquiries Yet</h2>
        <p>When an owner asks about property management through the website, their message will appear here.</p>
      </div>
    );
  }
  return (
    <ul className="req-list">
      {inquiries.map((q) => (
        <InquiryItem key={q.id} inquiry={q} onChange={onChange} onRemove={onRemove} />
      ))}
    </ul>
  );
}
