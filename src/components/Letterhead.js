import { SITE } from "@/lib/site";
import { IRepMark } from "@/components/Brand";

// The IRep letterhead used on statements, letters, invoices and analyses (red rule underneath).
export default function Letterhead() {
  return (
    <header className="receipt-head">
      <div className="receipt-brand">
        <IRepMark />
        <span className="wm">
          <b>IREP</b>
          <i>PROPERTY MANAGEMENT</i>
        </span>
      </div>
      <address className="receipt-office">
        {SITE.name}
        <br />
        {SITE.address}
        <br />
        {SITE.phone}
        <br />
        {SITE.email}
      </address>
    </header>
  );
}
