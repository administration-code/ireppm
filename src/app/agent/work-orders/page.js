import AgentWorkOrders from "@/components/agent/AgentWorkOrders";

export const metadata = { title: "Work Orders", robots: { index: false, follow: false } };

export default function AgentWorkOrdersPage() {
  return (
    <section className="block">
      <div className="wrap">
        <AgentWorkOrders />
      </div>
    </section>
  );
}
