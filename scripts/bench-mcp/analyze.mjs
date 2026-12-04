// Spread-aware summary of a two-arm run.js folder (e.g. without vs hooks): per agent and
// task group, the median and interquartile range of each arm's cost, priced tokens,
// tokens, wall time and tool calls; judged correctness with a Wilson 95% interval; and the
// paired change against the base arm with a 95% bootstrap interval that resamples tasks
// (reps of one task are not independent). Writes stats.json and prints Markdown tables.
//   node scripts/bench-mcp/analyze.mjs <dir> [--judge judge.json] [--base without] [--arm hooks]
//     [--boot 4000] [--out stats.json]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const DIR = path.resolve(args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')));
const BASE = flag('base', 'without');
const ARM = flag('arm', 'hooks');
const BOOT = Number(flag('boot', 4000));
const JUDGE = flag('judge') ? JSON.parse(fs.readFileSync(flag('judge'), 'utf8')) : {};
const answerKey = (task, answer) =>
  `${task}|${crypto.createHash('sha256').update(String(answer || '').trim()).digest('hex').slice(0, 16)}`;

// Seeded RNG so the intervals are reproducible.
let seed = 12345;
const rand = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const quantile = (values, q) => {
  const s = [...values].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
};
const median = (v) => quantile(v, 0.5);
const sum = (v) => v.reduce((a, b) => a + b, 0);
const wilson = (k, n) => {
  if (!n) return [NaN, NaN];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [c - h, c + h];
};

const rows = [];
let failed = 0;
for (const file of fs.readdirSync(path.join(DIR, 'raw')).filter((f) => f.endsWith('.json') && !f.endsWith('.hooks.json'))) {
  const row = JSON.parse(fs.readFileSync(path.join(DIR, 'raw', file), 'utf8'));
  if (!row.task) continue;
  if (row.error || (row.code !== 0 && row.code !== null) || !row.tokens) {
    failed++;
    continue;
  }
  const verdict = JUDGE[answerKey(row.task, row.answer)];
  const uncached = row.input - row.cached - (row.cacheWrite || 0);
  rows.push({
    ...row,
    priced: uncached + row.cached * 0.1 + (row.cacheWrite || 0) * 1.25 + row.output * 5,
    judged: verdict ? verdict.correct : undefined,
    good: verdict ? verdict.correct : row.correct,
  });
}

const METRICS = [
  ['cost', 'Claude cost $', (r) => r.cost],
  ['priced', 'Priced tokens', (r) => r.priced],
  ['tokens', 'Tokens', (r) => r.tokens],
  ['seconds', 'Wall s', (r) => r.seconds],
  ['tools', 'Tool calls', (r) => r.tools],
];
const GROUPS = [
  ['all', 'all 36 tasks', () => true],
  ['small', 'nanoGPT, h3, lazydocker (30)', (r) => r.project !== 'django'],
  ['django', 'Django D1–D6 (6)', (r) => r.project === 'django'],
];

// Paired change: per task, the median over reps of each arm, then the ratio; summarised
// as the median ratio over tasks and as the ratio of totals, each with a bootstrap over tasks.
function paired(subset, get) {
  const tasks = [...new Set(subset.map((r) => r.task))];
  const per = [];
  for (const task of tasks) {
    const a = subset.filter((r) => r.task === task && r.arm === ARM).map(get);
    const b = subset.filter((r) => r.task === task && r.arm === BASE).map(get);
    if (a.length && b.length && median(b) > 0) per.push({ arm: median(a), base: median(b), armSum: sum(a) / a.length, baseSum: sum(b) / b.length });
  }
  if (!per.length) return undefined;
  const medRatio = (sample) => median(sample.map((p) => p.arm / p.base - 1));
  const totRatio = (sample) => sum(sample.map((p) => p.armSum)) / sum(sample.map((p) => p.baseSum)) - 1;
  const boots = { med: [], tot: [] };
  for (let i = 0; i < BOOT; i++) {
    const sample = per.map(() => per[Math.floor(rand() * per.length)]);
    boots.med.push(medRatio(sample));
    boots.tot.push(totRatio(sample));
  }
  return {
    tasks: per.length,
    medianChange: medRatio(per),
    medianCI: [quantile(boots.med, 0.025), quantile(boots.med, 0.975)],
    totalChange: totRatio(per),
    totalCI: [quantile(boots.tot, 0.025), quantile(boots.tot, 0.975)],
    cheaperTasks: per.filter((p) => p.arm < p.base).length,
  };
}

const stats = { dir: path.relative(process.cwd(), DIR), base: BASE, arm: ARM, failed, runs: rows.length, groups: {} };
const pct = (x) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%` : '–');
const num = (x, metric) =>
  !Number.isFinite(x) ? '–' : metric === 'cost' ? `$${x.toFixed(3)}` : metric === 'priced' || metric === 'tokens' ? `${(x / 1000).toFixed(1)}k` : metric === 'seconds' ? x.toFixed(1) : x.toFixed(1);
const lines = [];
for (const agent of ['claude', 'codex']) {
  for (const [gid, glabel, gtest] of GROUPS) {
    const subset = rows.filter((r) => r.agent === agent && gtest(r));
    if (!subset.length) continue;
    const g = (stats.groups[`${agent}/${gid}`] = { arms: {}, paired: {} });
    lines.push(`### ${agent === 'claude' ? 'Claude Code (Sonnet)' : 'Codex'}: ${glabel}`, '');
    lines.push('| Setup | Runs | Judged correct (95% CI) | Strict | ' + METRICS.filter(([m]) => m !== 'cost' || agent === 'claude').map(([, l]) => `${l} median [IQR]`).join(' | ') + ' |');
    lines.push('|' + '---|'.repeat(4 + METRICS.filter(([m]) => m !== 'cost' || agent === 'claude').length));
    for (const arm of [BASE, ARM]) {
      const rs = subset.filter((r) => r.arm === arm);
      const k = rs.filter((r) => r.good).length;
      const ci = wilson(k, rs.length);
      const a = (g.arms[arm] = {
        runs: rs.length,
        judged: rs.filter((r) => r.judged !== undefined).length,
        correct: k / rs.length,
        correctCI: ci,
        strict: rs.filter((r) => r.correct).length / rs.length,
        meanLoad: sum(rs.map((r) => r.load1 || 0)) / rs.length,
        totalCost: sum(rs.map((r) => r.cost || 0)),
      });
      const cells = [];
      for (const [metric, , get] of METRICS) {
        if (metric === 'cost' && agent !== 'claude') continue;
        const v = rs.map(get);
        a[metric] = { median: median(v), q1: quantile(v, 0.25), q3: quantile(v, 0.75), mean: sum(v) / v.length };
        cells.push(`${num(a[metric].median, metric)} [${num(a[metric].q1, metric)}–${num(a[metric].q3, metric)}]`);
      }
      lines.push(`| ${arm} | ${rs.length} | ${Math.round(a.correct * 100)}% (${Math.round(ci[0] * 100)}–${Math.round(ci[1] * 100)}%) | ${Math.round(a.strict * 100)}% | ${cells.join(' | ')} |`);
    }
    const cells = [];
    for (const [metric, , get] of METRICS) {
      if (metric === 'cost' && agent !== 'claude') continue;
      const p = (g.paired[metric] = paired(subset, get));
      cells.push(p ? `${pct(p.medianChange)} (${pct(p.medianCI[0])}…${pct(p.medianCI[1])})` : '–');
    }
    const ca = g.arms[ARM];
    const cb = g.arms[BASE];
    lines.push(`| Δ ${ARM} vs ${BASE}, median per task (95% CI) | | ${pct(ca.correct - cb.correct).replace('%', ' pts')} | | ${cells.join(' | ')} |`);
    const tcells = [];
    for (const [metric] of METRICS) {
      if (metric === 'cost' && agent !== 'claude') continue;
      const p = g.paired[metric];
      tcells.push(p ? `${pct(p.totalChange)} (${pct(p.totalCI[0])}…${pct(p.totalCI[1])})` : '–');
    }
    lines.push(`| Δ total over tasks (95% CI) | | | | ${tcells.join(' | ')} |`, '');
  }
}
stats.markdown = lines.join('\n');
fs.writeFileSync(flag('out', path.join(DIR, 'stats.json')), `${JSON.stringify(stats, null, 1)}\n`);
console.log(stats.markdown);
console.log(`\n${rows.length} runs analysed, ${failed} failed runs left out.`);
