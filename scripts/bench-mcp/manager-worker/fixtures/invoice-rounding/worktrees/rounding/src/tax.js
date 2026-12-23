/** Tax on an amount in cents. */
export function taxOf(amount, rate) {
  return (amount * rate) / 100;
}
