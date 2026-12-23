/** The values on one line of a separated file (commas, unless said otherwise). */
export function valuesOf(line, separator = ',') {
  return line.split(separator).map((value) => value.trim());
}
