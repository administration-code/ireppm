// How a payment was tied to a tenancy (payments.match_method).
export const MATCH_METHOD = {
  auto_name: "Auto: name match",
  sender_rule: "Auto: sender rule",
  staff_match: "Staff matched",
  manual_entry: "Entered by staff",
  import: "Imported",
  payprop_batch: "PayProp batch",
  split: "Split",
  opening_balance: "Opening balance",
  system: "System",
};
export const matchLabel = (m) => MATCH_METHOD[m] || "Before audit";

// Why an automatic match got its kind (payments.match_reason, 0134).
export const MATCH_REASON = {
  auto_amount_rent: "Amount matched their rent",
  auto_amount_utility: "Amount matched their utility share",
  auto_amount_split: "Rent + utilities, split",
  auto_amount_unclear: "Amount didn't match: left for staff",
};
