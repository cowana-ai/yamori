/** Tax on an amount in cents, in whole cents; none for an exempt customer. */
export function taxOf(amount, rate, exempt = false) {
  if (exempt) return 0;
  return Math.round((amount * rate) / 100);
}
