import StaffGate from "@/components/admin/StaffGate";
import ResourcesEditor from "@/components/admin/ResourcesEditor";

export const metadata = { title: "Resources Page" };

export default function Page() {
  return (
    <StaffGate>
      <ResourcesEditor />
    </StaffGate>
  );
}
