import StaffGate from "@/components/admin/StaffGate";
import ComplaintDetail from "@/components/admin/complaints/ComplaintDetail";

export const metadata = { title: "Complaint" };

export default async function ComplaintPage({ params }) {
  const { id } = await params;
  return (
    <StaffGate>
      <ComplaintDetail id={id} />
    </StaffGate>
  );
}
