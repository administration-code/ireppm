// Documents a renter keeps in their profile. They attach to every application.
export const INCOME_TYPES = {
  student: {
    label: "Student",
    doc: "Acceptance letter",
    desc: "Your letter of acceptance or enrolment from your school.",
  },
  employed: {
    label: "Employed",
    doc: "Job letter",
    desc: "A letter from your employer with your role, start date and pay.",
  },
  support: {
    label: "Receiving support",
    doc: "Statement of support",
    desc: "A letter from a guardian, or a funding letter from ODSP, Ontario Works or another public program.",
  },
};

export const DOC_TYPES = [
  {
    key: "photo_id",
    name: "Photo ID",
    desc: "Driver's licence, passport or Ontario Photo Card.",
    required: true,
  },
  { key: "income", name: "Proof of income", desc: "", required: true },
  { key: "paystubs", name: "Recent paystubs", desc: "Your two most recent, in one file.", required: false },
  {
    key: "bank_statement",
    name: "Recent bank statement",
    desc: "Proof of funds. You can black out account numbers.",
    required: false,
  },
  {
    key: "credit_report",
    name: "Credit report",
    desc: "Only if you already have a recent one. We can run the check for you instead.",
    required: false,
  },
];

export const CONSENT_TEXT =
  "I authorize IRep Property Management to obtain a consumer credit report about me through its tenant screening provider, to contact the references I list, and to share my application, the documents I attach, my references and the credit report with the owner of the property I apply for, who will review them for the purpose of evaluating my rental application. I understand the owner sees my photo ID and other sensitive documents only on a secure IRep page that expires, can't be downloaded and records each view, and that IRep records only that my ID was checked, never its number. If my application is declined or I withdraw it, IRep deletes my photo ID and sensitive documents within 30 days and my other application documents within 90 days. If I'm approved, IRep deletes my photo ID, sensitive documents, income documents and credit report within 90 days after my tenancy ends (or after the approval, if no lease is signed).";

// When the consent wording last changed. Consent given before this must be given again.
// (Not bumped for the Dec 2026 sentence on approved tenants: it only shortens how long IRep keeps files.)
export const CONSENT_UPDATED = "2026-11-21T17:00:00Z";
export const consentCurrent = (at) => Boolean(at) && new Date(at) >= new Date(CONSENT_UPDATED);

// Reference types renters can list on their profile (all optional, strongly recommended).
export const REFERENCE_KINDS = [
  { key: "current_landlord", label: "Current landlord" },
  { key: "previous_landlord", label: "Previous landlord" },
  { key: "employer", label: "Employer" },
  { key: "personal", label: "Personal reference" },
];

export const MAX_FILE_MB = 10;
export const ACCEPT = ".pdf,.jpg,.jpeg,.png,.heic,.webp";
export const DOC_BUCKET = "applicant-docs";
