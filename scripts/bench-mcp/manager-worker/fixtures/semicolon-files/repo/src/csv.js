/** The values on one line of a comma-separated file. */
export function valuesOf(line) {
  return line.split(',').map((value) => value.trim());
}
