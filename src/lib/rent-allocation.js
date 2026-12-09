// One allocation for the Rent Ledger's "Owing" line and the N4: matched rent payments (less refunds of
// overpayment) pay the rent-ledger charges oldest first; in the same month other charges are paid
// before rent. Utilities and last month's rent top-ups are kept apart (their own payments).
// Amounts in cents. Returns the charges with what's left on each.
const NOT_RENT_LEDGER = new Set(["utility", "lmr_topup"]);
const c = (v) => Math.round(Number(v || 0) * 100);

export function allocateRentLedger(charges, payments, refunds = [], { asOf } = {}) {
  const rentRefundFor = (period) => refunds.filter((r) => r.reason === "rent" && r.rent_period === period).reduce((s, r) => s + c(r.amount), 0);
  let pool =
    payments.filter((p) => p.status === "matched" && p.kind === "rent").reduce((s, p) => s + c(p.amount), 0) -
    refunds.filter((r) => r.reason === "overpaid").reduce((s, r) => s + c(r.amount), 0);
  return charges
    .filter((x) => !NOT_RENT_LEDGER.has(x.kind) && (!asOf || String(x.period) <= asOf))
    .slice()
    .sort((a, b) => String(a.due_on || a.period).localeCompare(String(b.due_on || b.period)) || Number(a.kind === "rent") - Number(b.kind === "rent"))
    .map((x) => {
      // A rent refund cancels that month's charge and payment together (like tenancy_balances).
      const due = c(x.amount) - (x.kind === "rent" ? rentRefundFor(x.period) : 0);
      const paid = Math.max(0, Math.min(pool, due));
      pool -= paid;
      return { charge: x, due, paid, left: due - paid };
    });
}

// What an N4 can claim: rent, and rent arrears carried over as an opening balance. Fees, chargebacks and
// other charges can't go on an N4.
export const N4_KINDS = new Set(["rent", "opening_balance"]);
