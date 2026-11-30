// A small JSON Schema check for the local agent: tool arguments against each tool's
// inputSchema, and the agent's answer against its task's schema. Covers what those
// schemas use (type, properties, required, additionalProperties, enum, items, sizes,
// ranges); returns the first problem in plain words, or undefined.

export type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
};

const typeOf = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'number' && Number.isInteger(value)
        ? 'integer'
        : typeof value;

export function checkJson(schema: Schema, value: unknown, at = 'the answer'): string | undefined {
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    if (!types.includes(actual) && !(actual === 'integer' && types.includes('number')))
      return `${at} should be ${types.join(' or ')}, not ${actual}`;
  }
  if (schema.enum && !schema.enum.includes(value))
    return `${at} should be one of ${schema.enum.map(String).join(', ')}`;
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) return `${at} is too short`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} is too long`;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${at} is below ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${at} is above ${schema.maximum}`;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      return `${at} needs at least ${schema.minItems} items`;
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      return `${at} has more than ${schema.maxItems} items`;
    if (schema.items)
      for (const [index, item] of value.entries()) {
        const problem = checkJson(schema.items, item, `${at}[${index}]`);
        if (problem) return problem;
      }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in record)) return `${at} is missing ${key}`;
    for (const [key, item] of Object.entries(record)) {
      const inner = schema.properties?.[key];
      if (!inner) {
        if (schema.additionalProperties === false) return `${at} has an unknown field ${key}`;
        continue;
      }
      const problem = checkJson(inner, item, `${key}`);
      if (problem) return problem;
    }
  }
  return undefined;
}

// The first JSON object in a model's text: code fences and words around it are dropped.
export function extractJson(text: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) throw new SyntaxError('no JSON object');
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}
