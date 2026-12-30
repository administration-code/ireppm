// The editable parts of the Resources page (/resources). Staff change them on Settings → Resources Page;
// these are the defaults until a block has been edited. Format: blank line between paragraphs, "- " starts
// a bullet, **bold**.
export const RESOURCE_BLOCKS = [
  {
    key: "resources.who",
    title: "Who Does What",
    audience: "Everyone",
    text: `**Admin team** (administration@ireppm.ca, 519-590-7200): rent and payments, receipts, leases and renewals, notices, tenant insurance, documents, landlord statements and payouts, and applicants.

**Chuck, maintenance lead** (519-999-9742): repairs, contractors and estimates, inspections, showings, move-ins and keys, and serving notices.`,
  },
  {
    key: "resources.response",
    title: "Response Times",
    audience: "Everyone",
    text: `- **Admin questions:** we reply within 48 business hours.
- **Non-urgent repairs:** we respond within 5 business days.
- **Urgent repairs** (no heat, an active leak, no water or power, a sewage backup, a lockout): log it in your portal, then call Chuck at 519-999-9742.
- **Emergencies** (fire, gas smell, flooding, anyone in danger): call 911 first, then Chuck.

Business hours are Monday to Friday, 9 a.m. to 5 p.m., excluding statutory holidays.`,
  },
  {
    key: "resources.tenant_portal",
    title: "What Your Tenant Portal Does",
    audience: "Tenants",
    text: `- Report repairs with photos and follow their status
- See your rent balance and payment history
- Upload proof of tenant insurance
- Find your lease and other documents
- Read the notices we've sent you, including notices of entry
- Give notice to end your tenancy (N9) online
- Sign up to pay rent automatically by pre-authorized debit (PAD): payments start February 1, 2027 (sign up by January 15)`,
  },
  {
    key: "resources.owner_portal",
    title: "What Your Owner Portal Does",
    audience: "Landlords",
    text: `- Monthly statements and payouts
- Review applicants for your vacancies
- Approve repair quotes
- See your tenants' insurance
- Find your leases and management agreement
- Upload your banking details for payouts, securely`,
  },
  {
    key: "resources.owner_repairs",
    title: "Repairs Over $250",
    audience: "Landlords",
    text: `Repairs over $250 need your approval. Please approve or decline in your owner portal within 48 hours. If we don't hear back, we may go ahead with repairs needed to keep the unit safe and compliant with the Residential Tenancies Act.`,
  },
  {
    key: "resources.security",
    title: "Keeping Your Information Safe",
    audience: "Everyone",
    text: `Banking details and ID documents go through your portal only, never by email. Files uploaded there are kept on a private, staff-only part of our system. We will never ask you to email a void cheque, a PAD form or photo ID.`,
  },
];

export const RESOURCE_KEYS = RESOURCE_BLOCKS.map((b) => b.key);
