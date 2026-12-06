import Link from "next/link";
import StaffGate from "@/components/admin/StaffGate";
import ComplaintForm from "@/components/admin/complaints/ComplaintForm";

export const metadata = { title: "Log a Complaint" };

export default async function NewComplaintPage({ searchParams }) {
  const sp = await searchParams;
  const pick = (k) => (typeof sp[k] === "string" && /^[0-9a-f-]{36}$/i.test(sp[k]) ? sp[k] : "");
  return (
    <StaffGate>
      <div className="stack" style={{ gap: 18, maxWidth: 900 }}>
        <div>
          <Link className="back" href="/admin/complaints">
            ← Complaints
          </Link>
          <span className="eyebrow">Staff · Tenants</span>
          <h1 className="admin-title">Log a Complaint</h1>
        </div>
        <ComplaintForm prefill={{ email: pick("email"), tenancy: pick("tenancy"), unit: pick("unit") }} />
      </div>
    </StaffGate>
  );
}
