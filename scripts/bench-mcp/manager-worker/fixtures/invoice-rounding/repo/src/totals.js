import { taxOf } from './tax.js';

/** What an invoice comes to, tax included: lines are { amount, rate }. */
export function invoiceTotal(lines) {
  return lines.reduce((sum, line) => sum + line.amount + taxOf(line.amount, line.rate), 0);
}
