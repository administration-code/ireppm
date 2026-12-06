import AgentComplaint from "@/components/agent/AgentComplaint";

export const metadata = { title: "Log a Complaint", robots: { index: false, follow: false } };

export default function AgentComplaintPage() {
  return (
    <section className="block">
      <div className="wrap">
        <AgentComplaint />
      </div>
    </section>
  );
}
