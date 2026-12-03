import { Suspense } from "react";
import StaffGate from "@/components/admin/StaffGate";
import RentalAnalysisEditor from "@/components/admin/RentalAnalysisEditor";

export const metadata = { title: "New Rental Analysis" };

export default function Page() {
  return (
    <StaffGate>
      <Suspense fallback={<p className="small">Loading…</p>}>
        <RentalAnalysisEditor />
      </Suspense>
    </StaffGate>
  );
}
