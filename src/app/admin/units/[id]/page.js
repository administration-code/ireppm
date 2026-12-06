import Communications from "@/components/admin/comms/Communications";
import StaffGate from "@/components/admin/StaffGate";
import UnitTenancy from "@/components/admin/UnitTenancy";
import ComplaintsPanel from "@/components/admin/complaints/ComplaintsPanel";

export const metadata = { title: "Unit Tenancy" };

export default async function UnitPage({ params }) {
  const { id } = await params;
  return (
    <StaffGate>
      <div className="stack" style={{ gap: 32 }}>
      <UnitTenancy id={id} />
      <ComplaintsPanel unitId={id} title="Complaints for This Unit" />
      <Communications unitId={id} />
      </div>
    </StaffGate>
  );
}
