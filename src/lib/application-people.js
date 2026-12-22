// Co-applicants and a guarantor on an application (0131). Shared by the applicant, staff and landlord views.

export const PERSON_FILE = { credit_report: "Credit report", photo_id: "Photo ID" };
export const newPersonKey = () => Math.random().toString(36).slice(2, 10);
export const coApplicants = (app) => (Array.isArray(app?.co_applicants) ? app.co_applicants : []);

// "co:<key>" → that co-applicant's name, "guarantor" → the guarantor's.
export function personName(app, person, fallback = "") {
  if (person === "guarantor") return app?.guarantor?.name || fallback || "Guarantor";
  const key = String(person || "").replace(/^co:/, "");
  return coApplicants(app).find((c) => c.key === key)?.name || fallback || "Co-applicant";
}
export const personRole = (person) => (person === "guarantor" ? "Guarantor" : "Co-applicant");
