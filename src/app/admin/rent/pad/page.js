import StaffGate from "@/components/admin/StaffGate";
import PadEnrolment from "@/components/admin/PadEnrolment";

export const metadata = { title: "PAD Enrolment" };

export default function Page() {
  return (
    <StaffGate>
      <div className="stack">
        <div style={{ display: "grid", gap: 6 }}>
          <h1 className="admin-title">PAD Enrolment</h1>
          <p className="small">Who pays rent by PayProp pre-authorized debit, whose form is waiting to be set up, and who hasn&apos;t signed up yet.</p>
        </div>
        <PadEnrolment />
      </div>
    </StaffGate>
  );
}
