import { Suspense } from "react";
import EntryNoticePrint from "@/components/agent/EntryNoticePrint";

export const metadata = { title: "Notice of Entry", robots: { index: false, follow: false } };

export default function EntryNoticePage() {
  return (
    <section className="block">
      <div className="wrap">
        <Suspense fallback={<p className="small">Loading…</p>}>
          <EntryNoticePrint />
        </Suspense>
      </div>
    </section>
  );
}
