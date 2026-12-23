import { valuesOf } from './csv.js';

/** Contacts from a file whose first line names the columns. */
export function readContacts(text) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const names = valuesOf(head);
  return rows.map((row) => {
    const values = valuesOf(row);
    return Object.fromEntries(names.map((name, at) => [name, values[at] ?? '']));
  });
}
