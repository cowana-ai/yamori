import { loadPlan } from './plans.js';

/** What some months of a plan cost, in cents. */
export function priceOf(planId, months, { student = false } = {}) {
  const base = loadPlan(planId).monthly * months;
  return withDiscount(base, months, student);
}

export function withDiscount(amount, months, student = false) {
  // Discounts never stack: the larger one counts.
  const off = Math.max(months >= 12 ? 10 : 0, student ? 15 : 0);
  return Math.round((amount * (100 - off)) / 100);
}
