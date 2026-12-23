import { valuesOf } from './csv.js';

/** Ledger lines: date, amount, note. */
export function readLedger(text) {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const [date, amount, note = ''] = valuesOf(line);
      return { date, amount: Number(amount), note };
    });
}
