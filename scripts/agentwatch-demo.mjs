#!/usr/bin/env node
// Replays a session log slowly, as if an agent were writing it now, for recording a demo
// of Agent Watch with the real code paths (spec M2). It writes only into a temp folder
// that the watcher is pointed at with YAMORI_AGENT_LOG_DIR, never into ~/.claude or
// ~/.codex, and never into the repo.
//
//   export YAMORI_AGENT_LOG_DIR=$(mktemp -d)
//   code /path/to/repo            # started with the same YAMORI_AGENT_LOG_DIR
//   node scripts/agentwatch-demo.mjs packages/core/test/fixtures/agentwatch/scenarios/12-POSITIVE-claim-no-run.jsonl --repo /path/to/repo
//
// Options: --repo <path> (the repo the session "ran" in; default: this folder),
// --delay <ms> between lines (default 1200), --agent claude|codex (default: from the file).
// The fixture's /repo paths become --repo, and each line gets the current time.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { repo: { type: 'string' }, delay: { type: 'string', default: '1200' }, agent: { type: 'string' } },
});
const [fixture] = positionals;
const dir = process.env.YAMORI_AGENT_LOG_DIR;
if (!fixture || !dir) {
  console.error(
    'usage: YAMORI_AGENT_LOG_DIR=<temp dir> node scripts/agentwatch-demo.mjs <fixture.jsonl> [--repo <path>] [--delay <ms>]',
  );
  process.exit(2);
}
const repo = path.resolve(values.repo ?? process.cwd());
const lines = fs.readFileSync(fixture, 'utf8').split('\n').filter(Boolean);
const first = JSON.parse(lines[0]);
const agent = values.agent ?? (first.type === 'session_meta' || first.payload ? 'codex' : 'claude');
const sessionId = (agent === 'codex' ? first.payload?.id : first.sessionId) ?? 'demo';
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const file =
  agent === 'claude'
    ? path.join(dir, 'claude', 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`)
    : path.join(
        dir,
        'codex',
        'sessions',
        String(now.getFullYear()),
        pad(now.getMonth() + 1),
        pad(now.getDate()),
        `rollout-demo-${sessionId}.jsonl`,
      );
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, '');
// "/repo" in the fixture becomes the real repo (JSON-escaped, path boundaries only).
const asJson = JSON.stringify(repo).slice(1, -1);
const retarget = (line) => line.replace(/(["'\s(=:])\/repo(?=["'/\s)\\])/g, `$1${asJson}`);
const stamp = (line) => {
  const record = JSON.parse(line);
  const at = new Date().toISOString();
  if (record.timestamp) record.timestamp = at;
  if (record.payload?.timestamp) record.payload.timestamp = at;
  return JSON.stringify(record);
};
const delay = Math.max(0, Number(values.delay) || 0);
console.log(`Writing ${lines.length} lines to ${file}`);
for (const [index, line] of lines.entries()) {
  fs.appendFileSync(file, `${stamp(retarget(line))}\n`);
  process.stdout.write(`\r${index + 1}/${lines.length}`);
  if (index < lines.length - 1) await new Promise((resolve) => setTimeout(resolve, delay));
}
console.log('\nDone. The session stays in the temp folder until you delete it.');
