import StaffGate from "@/components/admin/StaffGate";
import ComplaintsBoard from "@/components/admin/complaints/ComplaintsBoard";

export const metadata = { title: "Complaints" };

export default function ComplaintsPage() {
  return (
    <StaffGate>
      <ComplaintsBoard />
    </StaffGate>
  );
}
