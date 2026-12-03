import { Suspense } from "react";
import StaffGate from "@/components/admin/StaffGate";
import RentalAnalysisEditor from "@/components/admin/RentalAnalysisEditor";

export const metadata = { title: "Rental Analysis" };

export default async function Page({ params }) {
  const { id } = await params;
  return (
    <StaffGate>
      <Suspense fallback={<p className="small">Loading…</p>}>
        <RentalAnalysisEditor id={id} />
      </Suspense>
    </StaffGate>
  );
}
