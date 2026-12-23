/** Tax on an amount in cents, in whole cents. */
export function taxOf(amount, rate) {
  return Math.round((amount * rate) / 100);
}
