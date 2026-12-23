import { loadPlan } from './plans.js';

/** What some months of a plan cost, in cents. */
export function priceOf(planId, months) {
  const base = loadPlan(planId).monthly * months;
  return withDiscount(base, months);
}

export function withDiscount(amount, months) {
  if (months >= 24) return Math.round(amount * 0.8);
  if (months >= 12) return Math.round(amount * 0.9);
  return amount;
}
