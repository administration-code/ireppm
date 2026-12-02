import StaffGate from "@/components/admin/StaffGate";
import ArchivedBoard from "@/components/admin/ArchivedBoard";

export const metadata = { title: "Archived" };

export default function Page() {
  return (
    <StaffGate>
      <ArchivedBoard />
    </StaffGate>
  );
}
