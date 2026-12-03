// Compares benchmark arms from one or more run.js result folders, paired by task,
// agent and repetition: tokens, priced tokens, Claude cost, wall time, tool calls and
// correctness, per agent and per project size. A folder can be relabelled, so two
// servers' `with` arms compare side by side.
//   node scripts/bench-mcp/compare.mjs <dir>[=label] ... [--base without] [--out file.md]
//     [--judge judge.json]   (judge.mjs verdicts: "Correct" is the judge's, "Strict" the regexes')
//   e.g. compare.mjs results/new results/old=with-old
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const BASE = flag('base', 'without');
const JUDGE = flag('judge') ? JSON.parse(fs.readFileSync(flag('judge'), 'utf8')) : undefined;
const answerKey = (task, answer) =>
  `${task}|${crypto.createHash('sha256').update(String(answer || '').trim()).digest('hex').slice(0, 16)}`;
const OUT = flag('out');
const dirs = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));

const rows = [];
for (const spec of dirs) {
  const [dir, label] = spec.split('=');
  const raw = path.join(path.resolve(dir), 'raw');
  for (const file of fs.readdirSync(raw).filter((f) => f.endsWith('.json'))) {
    const row = JSON.parse(fs.readFileSync(path.join(raw, file), 'utf8'));
    if (row.error || (row.code !== 0 && row.code !== null) || !row.tokens) continue;
    const verdict = JUDGE?.[answerKey(row.task, row.answer)];
    rows.push({
      ...row,
      arm: label && row.arm === 'with' ? label : row.arm,
      strict: row.correct,
      judged: verdict ? verdict.correct : undefined,
      correct: verdict ? verdict.correct : row.correct,
    });
  }
}
const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  return sorted[lo] + (sorted[Math.ceil(at)] - sorted[lo]) * (at - lo);
};
const median = (values) => quantile(values, 0.5);
const sum = (values) => values.reduce((a, b) => a + b, 0);
// What a provider charges for, roughly: uncached input, cache reads at 1/10, cache writes
// at 1.25, output at 5 (Sonnet/GPT-5 class price ratios).
const priced = (r) => r.input - r.cached - (r.cacheWrite || 0) + r.cached * 0.1 + (r.cacheWrite || 0) * 1.25 + r.output * 5;
const metrics = {
  tokens: (r) => r.tokens,
  priced,
  cost: (r) => r.cost,
  seconds: (r) => r.seconds,
  tools: (r) => r.tools,
  turns: (r) => r.turns,
};
const pct = (x) => (Number.isFinite(x) ? `${x > 0 ? '+' : ''}${Math.round(x * 100)}%` : '–');
const k = (x) => (Number.isFinite(x) ? (x >= 1000 ? `${(x / 1000).toFixed(1)}k` : String(Math.round(x * 10) / 10)) : '–');
const key = (r) => `${r.task}|${r.agent}|${r.rep}`;

// Per task: the median over reps of (arm / base − 1), then the median over tasks.
function change(arm, metric, filter) {
  const base = new Map(rows.filter((r) => r.arm === BASE && filter(r)).map((r) => [key(r), metric(r)]));
  const byTask = new Map();
  for (const r of rows.filter((x) => x.arm === arm && filter(x))) {
    const b = base.get(key(r));
    const v = metric(r);
    if (!b || !Number.isFinite(v) || !Number.isFinite(b)) continue;
    const list = byTask.get(`${r.task}|${r.agent}`) || [];
    list.push(v / b - 1);
    byTask.set(`${r.task}|${r.agent}`, list);
  }
  const perTask = [...byTask.values()].map(median);
  return { median: median(perTask), q1: quantile(perTask, 0.25), q3: quantile(perTask, 0.75), n: perTask.length };
}
const arms = [...new Set(rows.map((r) => r.arm))].sort((a, b) => (a === BASE ? -1 : b === BASE ? 1 : a.localeCompare(b)));
const agents = [...new Set(rows.map((r) => r.agent))];
const lines = [];
const out = (line = '') => lines.push(line);

const groups = [
  ['all projects', () => true],
  ['small/medium (nanoGPT, h3, lazydocker)', (r) => r.project !== 'django'],
  ['large (Django, 7k files, not mapped)', (r) => r.project === 'django'],
];
for (const agent of agents) {
  out(`## ${agent === 'claude' ? 'Claude Code (Sonnet)' : 'Codex'}`);
  out();
  for (const [name, inGroup] of groups) {
    const filter = (r) => r.agent === agent && inGroup(r);
    if (!rows.some(filter)) continue;
    out(`### ${name}`);
    out();
    out(
      '| Arm | Runs | Correct | Strict | Median tokens | Δ tokens | Δ priced tokens | Δ cost | Median s | Δ time | Tool calls | Yamori calls |',
    );
    out('|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const arm of arms) {
      const rs = rows.filter((r) => r.arm === arm && filter(r));
      if (!rs.length) continue;
      const delta = (metric) => (arm === BASE ? '' : (() => {
        const c = change(arm, metric, filter);
        return `${pct(c.median)} (${pct(c.q1)}…${pct(c.q3)})`;
      })());
      out(
        `| ${arm} | ${rs.length} | ${Math.round((100 * rs.filter((r) => r.correct).length) / rs.length)}%${JUDGE ? ` (${rs.filter((r) => r.judged === undefined).length ? `${rs.filter((r) => r.judged !== undefined).length} judged` : 'judge'})` : ''} | ${Math.round((100 * rs.filter((r) => r.strict).length) / rs.length)}% | ${k(median(rs.map((r) => r.tokens)))} | ${delta(metrics.tokens)} | ${delta(metrics.priced)} | ${agent === 'claude' ? delta(metrics.cost) : '–'} | ${Math.round(median(rs.map((r) => r.seconds)))} | ${delta(metrics.seconds)} | ${(sum(rs.map((r) => r.tools)) / rs.length).toFixed(1)} | ${(sum(rs.map((r) => r.yamori)) / rs.length).toFixed(1)} |`,
      );
    }
    if (agent === 'claude') {
      const costs = arms.map((arm) => `${arm} $${sum(rows.filter((r) => r.arm === arm && filter(r)).map((r) => r.cost || 0)).toFixed(2)}`);
      out();
      out(`Total Claude cost: ${costs.join(', ')}.`);
    }
    out();
  }
}
out('Correct: the blind judge (judge.mjs) where it has graded the answer, else the regexes; Strict: every `must` regex appears in the answer.');
out('Δ = median over tasks of the per-task median (over reps) change against the same task, agent and rep without Yamori; (q1…q3) is the interquartile range over tasks. Priced tokens: uncached input + cache reads ×0.1 + cache writes ×1.25 + output ×5. Failed runs are left out.');
const text = lines.join('\n');
if (OUT) fs.writeFileSync(OUT, `${text}\n`);
console.log(text);
