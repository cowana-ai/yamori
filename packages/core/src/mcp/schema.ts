// The JSON schema agents see for a lean tool's zod input (tools/list). Kept apart from
// the server so the generated manifest (tools/manifest.ts) and the server agree.
import type { LeanTool } from './tool.ts';

// What zod 4 schemas expose of the Standard JSON Schema interface.
interface StandardSchemaWithJSON {
  '~standard': { jsonSchema: { input(options: { target: string }): unknown } };
}

// What agents see of a lean tool's zod input: types, enums, required fields. Length
// limits and closed objects are enforced by the tool itself (parseArgs), so they stay
// out of tools/list, which must fit 900 tokens for all seven tools.
function advertisedShape(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(advertisedShape);
  if (!node || typeof node !== 'object') return node;
  const value = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      key === 'maxLength' ||
      key === 'minLength' ||
      key === 'maxItems' ||
      key === 'minItems' ||
      key === 'additionalProperties' ||
      key === '$schema'
    )
      continue;
    if ((key === 'maximum' || key === 'minimum') && Math.abs(item as number) === Number.MAX_SAFE_INTEGER) continue;
    if (key === 'type' && value.enum) continue;
    out[key] =
      key === 'properties'
        ? Object.fromEntries(
            Object.entries(item as Record<string, unknown>).map(([name, child]) => [name, advertisedShape(child)]),
          )
        : advertisedShape(item);
  }
  return out;
}
export const leanInputSchema = (tool: LeanTool): Record<string, unknown> =>
  advertisedShape(
    (tool.input as unknown as StandardSchemaWithJSON)['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
  ) as Record<string, unknown>;
