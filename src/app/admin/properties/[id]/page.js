import Communications from "@/components/admin/comms/Communications";
import StaffGate from "@/components/admin/StaffGate";
import PropertyEditor from "@/components/admin/PropertyEditor";
import ComplaintsPanel from "@/components/admin/complaints/ComplaintsPanel";

export const metadata = { title: "Property" };

export default async function PropertyPage({ params, searchParams }) {
  const { id } = await params;
  const { owner } = await searchParams;
  return (
    <StaffGate>
      <div className="stack" style={{ gap: 32 }}>
      <PropertyEditor id={id} initialOwnerId={typeof owner === "string" ? owner : ""} />
      {id !== "new" ? <ComplaintsPanel propertyId={id} title="Complaints at This Property" /> : null}
      {id !== "new" ? <Communications propertyId={id} /> : null}
      </div>
    </StaffGate>
  );
}
