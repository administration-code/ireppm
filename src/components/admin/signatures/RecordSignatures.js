import Link from "next/link";
import DocumentsList from "@/components/admin/signatures/DocumentsList";

const SENDS = {
  tenancy: [
    ["lease", "Send lease"],
    ["N1", "N1 rent increase"],
    ["N4", "N4 non-payment"],
    ["N5", "N5 interference"],
    ["upload", "Upload a document"],
    ["draft", "Draft a document"],
  ],
  property: [
    ["pm_contract", "Send management contract"],
    ["upload", "Upload a document"],
    ["draft", "Draft a document"],
  ],
};

// Documents sent for a tenancy or property, with links to send new ones.
// A tenancy on notice (moving out): "Send lease" is for the NEXT tenant, so it opens the upcoming
// tenancy if there is one, else a blank lease for the unit. Never the departing tenant's details.
export default function RecordSignatures({ type, id, onNotice = false, unitId = null, nextTenancyId = null }) {
  const column = type === "tenancy" ? "tenancy_id" : "property_id";
  const hrefFor = (kind) =>
    type === "tenancy" && kind === "lease" && onNotice
      ? nextTenancyId
        ? `/admin/signatures/new?kind=lease&tenancy=${nextTenancyId}`
        : `/admin/signatures/new?kind=lease&unit=${unitId}`
      : `/admin/signatures/new?kind=${kind}&${type}=${id}`;
  const labelFor = (kind, label) => (type === "tenancy" && kind === "lease" && onNotice ? "Send Lease (Next Tenant)" : label);
  return (
    <section className="boxed stack" aria-labelledby={`sig-${type}-${id}`}>
      <h2 id={`sig-${type}-${id}`} className="sub-title">
        Documents for Signature
      </h2>
      <div className="req-actions">
        {SENDS[type].map(([kind, label]) => (
          <Link key={kind} className="btn ghost sm" href={hrefFor(kind)}>
            {labelFor(kind, label)}
          </Link>
        ))}
      </div>
      <DocumentsList column={column} value={id} title="Documents for Signature" bare />
    </section>
  );
}
