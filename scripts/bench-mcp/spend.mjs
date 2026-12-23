#!/usr/bin/env node
// Where Claude Code's tokens went on this computer, from its own session logs: numbers only, no
// content. Read-only; nothing is sent anywhere.
//
//   node scripts/bench-mcp/spend.mjs [--days 21] [--project <part of a folder's name>]
//
// Spend is counted in input-token equivalents at the usual cache prices (a token written to the
// cache 1.25, read from it 0.1, an output token 5), so models compare without a price list. One
// model call is logged once per content block: calls are counted by message id.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const days = Number(arg('days', 21)) || 21;
const only = arg('project', '');
const home = path.join(os.homedir(), '.claude', 'projects');
const since = Date.now() - days * 86_400_000;
const files = [];
for (const folder of fs.existsSync(home) ? fs.readdirSync(home) : []) {
  if (only && !folder.toLowerCase().includes(only.toLowerCase())) continue;
  const walk = (dir, depth) => {
    for (const one of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, one.name);
      if (one.isDirectory() && depth < 3) walk(file, depth + 1);
      else if (one.name.endsWith('.jsonl') && fs.statSync(file).mtimeMs > since) files.push(file);
    }
  };
  walk(path.join(home, folder), 0);
}

const BANDS = [0, 50, 100, 200, 400];
const total = { all: 0, write: 0, read: 0, out: 0, helper: 0, calls: 0 };
const bands = BANDS.map(() => ({ calls: 0, spend: 0 }));
const capped = { 60: 0, 100: 0, 150: 0 };
const requests = [];
const seen = new Set();
for (const file of files) {
  const helper = file.includes(`${path.sep}subagents${path.sep}`);
  let request;
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
    if (!line.startsWith('{') || (!line.includes('"usage"') && !line.includes('"type":"user"'))) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const content = row.message?.content;
    if (row.type === 'user' && !row.isSidechain && !row.isMeta) {
      // Something a person typed (not a tool's result): a new request starts.
      const typed = typeof content === 'string' || (Array.isArray(content) && !content.some((part) => part?.type === 'tool_result'));
      if (typed) requests.push((request = { calls: 0, spend: 0, reads: 0, start: 0, end: 0 }));
      continue;
    }
    const usage = row.type === 'assistant' && row.message?.usage;
    if (!usage || seen.has(row.message.id)) continue;
    seen.add(row.message.id);
    const [write, read, out, fresh] = [usage.cache_creation_input_tokens, usage.cache_read_input_tokens, usage.output_tokens, usage.input_tokens].map((n) => Number(n) || 0);
    const spend = write * 1.25 + read * 0.1 + out * 5 + fresh;
    total.all += spend;
    if (helper || row.isSidechain) {
      total.helper += spend;
      continue;
    }
    total.calls++;
    total.write += write * 1.25;
    total.read += read * 0.1;
    total.out += out * 5;
    const context = write + read + fresh;
    const band = bands[BANDS.findLastIndex((from) => context >= from * 1000)];
    band.calls++;
    band.spend += spend;
    for (const cap of Object.keys(capped)) capped[cap] += spend - read * 0.1 + Math.min(read, cap * 1000) * 0.1;
    request ??= requests[requests.push({ calls: 0, spend: 0, reads: 0, start: 0, end: 0 }) - 1];
    if (!request.calls) request.start = context;
    request.calls++;
    request.spend += spend;
    request.reads += read * 0.1;
    request.end = context + out;
  }
}
if (!total.all) {
  console.log(`No Claude Code sessions in the last ${days} days${only ? ` for "${only}"` : ''}.`);
  process.exit(0);
}
const pct = (part, whole = total.all) => `${((100 * part) / whole).toFixed(1).padStart(5)}%`;
const main = total.all - total.helper;
console.log(`Claude Code, last ${days} days${only ? `, "${only}"` : ''}: ${files.length} logs, ${total.calls} model calls in main sessions\n`);
console.log('Share of spend');
console.log(`  re-reading the conversation so far ${pct(total.read)}`);
console.log(`  new text read into it              ${pct(total.write)}`);
console.log(`  what the model wrote               ${pct(total.out)}`);
console.log(`  helper agents (subagents)          ${pct(total.helper)}\n`);
console.log('Context when a call was made      calls    spend');
BANDS.forEach((from, index) => {
  const to = BANDS[index + 1];
  console.log(`  ${`${from}k${to ? `–${to}k` : ' and more'}`.padEnd(30)}${pct(bands[index].calls, total.calls)}  ${pct(bands[index].spend, main)}`);
});
console.log('\nModel calls per request you typed  requests  spend');
for (const [from, to] of [[1, 5], [5, 20], [20, 60], [60, Infinity]]) {
  const some = requests.filter((one) => one.calls >= from && one.calls < to);
  console.log(`  ${`${from}${to === Infinity ? ' and more' : `–${to - 1}`}`.padEnd(30)}${String(some.length).padStart(7)}  ${pct(some.reduce((sum, one) => sum + one.spend, 0), main)}`);
}
// The same calls, had each long request run in a fresh context of 40k tokens that grows as it did.
const fresh = (least) =>
  requests.reduce((sum, one) => {
    if (one.calls < least) return sum + one.spend;
    const grew = Math.max(0, one.end - one.start);
    return sum + one.spend - one.reads + (40_000 * one.calls + (grew * one.calls) / 2) * 0.1 + 40_000 * 1.25;
  }, 0);
console.log('\nWhat the same work would have cost (a model of it, not a measurement)');
for (const cap of Object.keys(capped)) console.log(`  no call re-reads more than ${cap}k tokens`.padEnd(46) + `${pct(capped[cap], main)} of today`);
console.log('  requests of 20+ calls in a fresh context'.padEnd(46) + `${pct(fresh(20), main)} of today`);
console.log('  every request in a fresh context'.padEnd(46) + `${pct(fresh(1), main)} of today`);
