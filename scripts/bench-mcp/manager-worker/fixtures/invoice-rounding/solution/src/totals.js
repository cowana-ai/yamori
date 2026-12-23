/** What an invoice comes to, tax included and rounded once: lines are { amount, rate }. */
export function invoiceTotal(lines) {
  const net = lines.reduce((sum, line) => sum + line.amount, 0);
  const tax = lines.reduce((sum, line) => sum + (line.amount * line.rate) / 100, 0);
  return net + Math.round(tax);
}
