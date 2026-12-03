import StaffGate from "@/components/admin/StaffGate";
import RentalAnalysesList from "@/components/admin/RentalAnalysesList";

export const metadata = { title: "Rental Analyses" };

export default function Page() {
  return (
    <StaffGate>
      <RentalAnalysesList />
    </StaffGate>
  );
}
