// Model prompts and agent instructions live beside this file as Markdown
// templates (one per prompt, grouped by area). {{name}} marks a value the code
// fills in; everything else is sent exactly as written. The file's final
// newline is not part of the prompt. scripts/gen-prompts.mjs compiles them into
// prompts.gen.ts, so nothing here reads files at runtime.
import { DATA, TEXTS } from './prompts.gen.ts';

const cache = new Map<string, string>();
export function text(name: string): string {
  let value = cache.get(name);
  if (value === undefined) {
    const raw = TEXTS[name];
    if (raw === undefined) throw new Error('No prompt named ' + name + ' (src/prompts/' + name + '.md).');
    value = raw.replace(/\r\n/g, '\n').replace(/\n$/, '');
    cache.set(name, value);
  }
  return value;
}
// Values are inserted as given (never re-scanned), so data cannot add placeholders.
function fill(template: string, values: Record<string, unknown>, label: string): string {
  return template.replace(/\{\{([\w.]+)\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(values, key)) throw new Error('Prompt ' + label + ' needs a value for {{' + key + '}}.');
    return String(values[key]);
  });
}
export function render(name: string, values: Record<string, unknown> = {}): string {
  return fill(text(name), values, name);
}
// JSON data files (for example tool descriptions) stored with the prompts.
export function data(name: string): unknown {
  const value = DATA[name];
  if (value === undefined) throw new Error('No prompt data named ' + name + ' (src/prompts/' + name + '.json).');
  return value;
}

// Tool descriptions for one MCP tool list: describe(tool, values) gives one.
export function descriptions(name: string) {
  return (tool: string, values: Record<string, unknown> = {}): string => {
    const value = (data(name) as Record<string, unknown>)[tool];
    if (typeof value !== 'string') throw new Error('No description for tool ' + tool + ' in ' + name + '.json.');
    return fill(value, values, name + ':' + tool);
  };
}
