import "server-only";
import { PAD_PDF_BASE64 } from "@/lib/pad-form-pdf";

// PayProp's PAD agreement as a DocuSign envelope: the official PDF with fields placed on its own boxes.
// IRep fills in the tenant details (name, rental address, first payment date, day rent is due); the tenant
// types their own bank details and signs. Nobody is copied: the completed form contains banking numbers,
// so it comes back to the portal (filed as Sensitive) and DocuSign emails it only to the tenant who signed.
//
// Positions are in PDF points from the top-left of the A4 page (595 x 842), measured from the form's lines.

// Sign-ups are open now; the first debits are February 1, 2027.
export const PAD_START = "2027-02-01";
// IRep needs the form at least 17 days before the first debit to set it up in PayProp: in by January 15
// for February 1 (later than that, the next rent date).
export const LEAD_DAYS = 17;
export const PAD_CUTOFF = "2027-01-15";

const pad2 = (n) => String(n).padStart(2, "0");
const isoDate = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;

// The first rent due date on or after both PAD_START and today + LEAD_DAYS.
export function firstPaymentDate(rentDueDay = 1, todayIso = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" })) {
  const day = Math.min(Math.max(Number(rentDueDay) || 1, 1), 28);
  const lead = new Date(`${todayIso}T12:00:00Z`);
  lead.setUTCDate(lead.getUTCDate() + LEAD_DAYS);
  const start = new Date(`${PAD_START}T12:00:00Z`);
  const from = lead > start ? lead : start;
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), day, 12));
  if (d < from) d.setUTCMonth(d.getUTCMonth() + 1);
  return isoDate(d);
}

const text = (label, x, y, value, extra = {}) => ({
  documentId: "1",
  pageNumber: "1",
  tabLabel: label,
  xPosition: String(Math.round(x)),
  yPosition: String(Math.round(y)),
  font: "helvetica",
  fontSize: "size10",
  ...(value != null ? { value: String(value) } : {}),
  ...extra,
});
const locked = (label, x, y, value, width = 120) => text(label, x, y, value, { locked: "true", required: "false", width: String(width), height: "14" });
const entry = (label, x, y, width, extra = {}) => text(label, x, y, null, { locked: "false", required: "true", width: String(width), height: "16", ...extra });

// Row centres (points from the top) on the form.
const Y = { firstPay: 312, date: 396, names: 423, address: 450, city: 477.5, bank: 560.5, account: 587, numbers: 614, bankAddress: 640, bankCity: 666, signature: 742.7 };
const top = (centre) => centre - 6;

// { signer: { name, email }, names, address, city, province, postal, firstPayment: "YYYY-MM-DD", dueDay }
export function buildPadEnvelope({ signer, names, address, city, province = "ON", postal, firstPayment, dueDay, emailSubject, emailBlurb }) {
  const [y, m, d] = String(firstPayment).split("-");
  const digits = [d[0], d[1], m[0], m[1], y[2], y[3]];
  const boxX = [129, 157, 185, 213, 240.5, 268];
  const due = pad2(Math.min(Math.max(Number(dueDay) || 1, 1), 31));

  const textTabs = [
    ...digits.map((ch, i) => locked(`First payment ${i + 1}`, boxX[i] - 3, top(Y.firstPay), ch, 12)),
    locked("Rent due day 1", 473 - 3, top(Y.firstPay), due[0], 12),
    locked("Rent due day 2", 501 - 3, top(Y.firstPay), due[1], 12),
    // Name/s stays editable: someone else on the bank account can be added.
    text("Names", 80, top(Y.names), names, { locked: "false", required: "true", width: "440", height: "16" }),
    locked("Tenant address", 80, top(Y.address), address, 460),
    locked("Tenant city", 85, top(Y.city), city, 200),
    locked("Tenant province", 340, top(Y.city), province, 100),
    locked("Tenant postal code", 475, top(Y.city), postal, 85),
    entry("Financial institution", 110, top(Y.bank), 420, { tooltip: "Your bank or credit union's name" }),
    entry("Bank account number", 125, top(Y.account), 415, {
      validationPattern: "^[0-9]{5,12}$",
      validationMessage: "Digits only (5 to 12), as on your cheque",
      maxLength: "12",
      tooltip: "Your account number: digits only",
    }),
    entry("Financial institution number", 196, top(Y.numbers), 95, { validationPattern: "^[0-9]{3}$", validationMessage: "3 digits", maxLength: "3", tooltip: "3-digit institution number" }),
    entry("Transit number", 372, top(Y.numbers), 168, { validationPattern: "^[0-9]{5}$", validationMessage: "5 digits", maxLength: "5", tooltip: "5-digit branch transit number" }),
    entry("Bank address", 80, top(Y.bankAddress), 450, { tooltip: "Your bank branch's street address" }),
    entry("Bank city", 85, top(Y.bankCity), 160),
    entry("Bank province", 265, top(Y.bankCity), 120),
    entry("Bank postal code", 448, top(Y.bankCity), 95),
  ];

  return {
    status: "created",
    emailSubject,
    emailBlurb,
    documents: [{ documentId: "1", name: "PayProp Pre-Authorized Debit (PAD) Agreement", fileExtension: "pdf", order: "1", documentBase64: PAD_PDF_BASE64 }],
    recipients: {
      signers: [
        {
          recipientId: "1",
          routingOrder: "1",
          name: signer.name,
          email: signer.email,
          tabs: {
            textTabs,
            dateSignedTabs: [{ documentId: "1", pageNumber: "1", tabLabel: "Date signed", xPosition: "75", yPosition: String(Math.round(top(Y.date))), font: "helvetica", fontSize: "size10" }],
            signHereTabs: [{ documentId: "1", pageNumber: "1", tabLabel: "Authorized signature", xPosition: "45", yPosition: String(Math.round(Y.signature - 32)) }],
          },
        },
      ],
    },
  };
}
