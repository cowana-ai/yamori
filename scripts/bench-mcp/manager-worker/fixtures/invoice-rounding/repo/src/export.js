import { taxOf } from './tax.js';

/** One row per line for the accountant: amount;tax, in cents. */
export function exportRows(lines) {
  return lines.map((line) => `${line.amount};${taxOf(line.amount, line.rate)}`);
}
