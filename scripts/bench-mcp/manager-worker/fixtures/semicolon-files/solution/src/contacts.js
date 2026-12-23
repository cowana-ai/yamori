import { valuesOf } from './csv.js';

/** Contacts from a file whose first line names the columns; it also says which separator is used. */
export function readContacts(text) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const separator = head.includes(';') ? ';' : ',';
  const names = valuesOf(head, separator);
  return rows.map((row) => {
    const values = valuesOf(row, separator);
    return Object.fromEntries(names.map((name, at) => [name, values[at] ?? '']));
  });
}
