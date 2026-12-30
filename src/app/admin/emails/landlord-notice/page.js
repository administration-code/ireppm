import StaffGate from "@/components/admin/StaffGate";
import LandlordNotice from "@/components/admin/emails/LandlordNotice";

export const metadata = { title: "Notice to Landlords" };

export default function Page() {
  return (
    <StaffGate>
      <LandlordNotice />
    </StaffGate>
  );
}
