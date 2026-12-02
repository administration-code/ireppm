import StaffGate from "@/components/admin/StaffGate";
import TenantNotice from "@/components/admin/emails/TenantNotice";

export const metadata = { title: "Notice to Tenants" };

export default function Page() {
  return (
    <StaffGate>
      <TenantNotice />
    </StaffGate>
  );
}
