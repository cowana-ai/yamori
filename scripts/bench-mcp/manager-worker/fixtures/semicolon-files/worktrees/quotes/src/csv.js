/** The values on one line of a comma-separated file; a value in quotes may hold commas. */
export function valuesOf(line) {
  return [...line.matchAll(/(?:^|,)(?:"([^"]*)"|([^,]*))/g)].map((match) => (match[1] ?? match[2]).trim());
}
