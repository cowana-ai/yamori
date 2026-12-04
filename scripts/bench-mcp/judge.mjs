// Grades benchmark answers with a model, blind: for each task, every answer from every
// arm and agent, shuffled under anonymous ids, against the question, its key points and
// the reference code. Paraphrase counts ("memory map" for memmap); wrong or missing
// facts don't. The `must` regexes stay as a strict second score. Verdicts are cached by
// answer text, so it can run while runs are still landing.
//   node scripts/bench-mcp/judge.mjs <result dir>... [--out judge.json] [--model sonnet]
//     [--projects-dir dir] [--server path/to/bin.js] [--par 4] [--only taskId,taskId]
// Spends Claude Code tokens (one call per task with new answers).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..', '..');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const dirs = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const OUT = path.resolve(flag('out', path.join(dirs[0] || '.', 'judge.json')));
const MODEL = flag('model', 'sonnet');
const PAR = Number(flag('par', 4));
const PROJECTS = path.resolve(flag('projects-dir', path.join(HERE, 'projects')));
const SERVER = path.resolve(flag('server', path.join(ROOT, 'packages', 'core', 'dist', 'bin.js')));
const { tasks } = JSON.parse(fs.readFileSync(path.join(HERE, 'tasks.json'), 'utf8'));
const CLAUDE = process.env.CLAUDE_BIN || 'claude';

export const answerKey = (task, answer) =>
  `${task}|${crypto.createHash('sha256').update(String(answer || '').trim()).digest('hex').slice(0, 16)}`;

const verdicts = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
const answers = new Map(); // task -> Map(key -> answer)
for (const dir of dirs) {
  const raw = path.join(path.resolve(dir), 'raw');
  for (const file of fs.readdirSync(raw).filter((f) => f.endsWith('.json') && !f.endsWith('.hooks.json'))) {
    const row = JSON.parse(fs.readFileSync(path.join(raw, file), 'utf8'));
    if (!row.task || typeof row.answer !== 'string' || !row.answer.trim()) continue;
    const key = answerKey(row.task, row.answer);
    if (verdicts[key]) continue;
    if (!answers.has(row.task)) answers.set(row.task, new Map());
    answers.get(row.task).set(key, row.answer.trim());
  }
}

// The reference code: each expected symbol's whole function, from `yamori find`.
function reference(task) {
  const root = path.join(PROJECTS, task.project);
  const parts = [];
  for (const entry of task.expect || []) {
    const [file, symbol] = entry.split(/:(.*)/s);
    if (!symbol) continue;
    const run = spawnSync(process.execPath, [SERVER, 'find', symbol, '--root', root, '--limit', '1'], {
      encoding: 'utf8',
      env: { ...process.env, YAMORI_HOME: process.env.BENCH_HOME || path.join(HERE, 'home') },
      timeout: 60_000,
    });
    const text = String(run.stdout || '');
    if (text.includes(file)) parts.push(text.split('\n').slice(0, 160).join('\n'));
  }
  return parts.join('\n\n');
}

const SCHEMA = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, correct: { type: 'boolean' }, reason: { type: 'string' } },
        required: ['id', 'correct', 'reason'],
      },
    },
  },
  required: ['verdicts'],
};
const SYSTEM = `You grade answers to a question about a codebase. You get the question, its key points and reference code. An answer is CORRECT when it answers the question, everything it claims is consistent with the reference code, and it conveys every key point. Key points are written as regular expressions of terms a grader looked for; the answer may use other words for the same thing (for example "memory map" for memmap, "rank 2 or higher" for dim() >= 2), but the meaning must be there and unambiguous. It is INCORRECT when a key point is missing or a claim is wrong. Ignore style, length and formatting. Grade each answer on its own; they are from different, unnamed sources in random order. Give a one-sentence reason.`;

function judgeTask(task, batch) {
  const ids = [...batch.keys()].sort(() => Math.random() - 0.5);
  const named = ids.map((key, i) => ({ id: `a${i + 1}`, key }));
  const prompt = [
    `Question: ${task.q}`,
    `Key points (regular expressions of what a correct answer says, case-insensitive): ${task.must.map((m) => `\`${m}\``).join(', ')}`,
    `Expected location: ${(task.expect || []).join(', ')}`,
    `Reference code (current, from the project):\n${reference(task) || '(none)'}`,
    'Answers:',
    ...named.map(({ id, key }) => `--- ${id} ---\n${batch.get(key)}`),
    `Return a verdict for each of: ${named.map((n) => n.id).join(', ')}.`,
  ].join('\n\n');
  return new Promise((resolve) => {
    const child = spawn(
      CLAUDE,
      [
        '-p',
        '--model',
        MODEL,
        '--output-format',
        'json',
        '--json-schema',
        JSON.stringify(SCHEMA),
        '--system-prompt',
        SYSTEM,
        '--tools',
        '',
        '--strict-mcp-config',
        '--mcp-config',
        '{"mcpServers":{}}',
        '--no-session-persistence',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stdin.end(prompt);
    child.on('close', () => {
      try {
        const result = JSON.parse(out);
        const value = result.structured_output ?? JSON.parse(result.result);
        let count = 0;
        for (const verdict of value.verdicts || []) {
          const match = named.find((n) => n.id === verdict.id);
          if (!match) continue;
          verdicts[match.key] = { correct: !!verdict.correct, reason: String(verdict.reason || '').slice(0, 300), model: MODEL };
          count++;
        }
        console.log(`${task.id}: ${count}/${named.length} judged ($${(result.total_cost_usd || 0).toFixed(3)})`);
      } catch (error) {
        console.error(`${task.id}: judge failed: ${String(error).slice(0, 200)} ${out.slice(0, 300)}`);
      }
      resolve();
    });
  });
}

const only = flag('only')?.split(',');
const queue = tasks.filter((task) => answers.get(task.id)?.size && (!only || only.includes(task.id)));
console.log(`${queue.reduce((n, t) => n + answers.get(t.id).size, 0)} answers to judge in ${queue.length} tasks`);
const run = async () => {
  while (queue.length) {
    const task = queue.shift();
    // At most 30 answers per call, so a long batch never crowds the judge.
    const all = [...answers.get(task.id)];
    for (let i = 0; i < all.length; i += 30) await judgeTask(task, new Map(all.slice(i, i + 30)));
    fs.writeFileSync(OUT, `${JSON.stringify(verdicts, null, 1)}\n`);
  }
};
await Promise.all(Array.from({ length: PAR }, run));
fs.writeFileSync(OUT, `${JSON.stringify(verdicts, null, 1)}\n`);
console.log(`verdicts: ${Object.keys(verdicts).length} → ${OUT}`);
