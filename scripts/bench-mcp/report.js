'use strict';
// The benchmark's numbers (core spec §12) from a results folder: results.json (or raw/),
// meta.json and premap.json. Writes RESULTS.md there and prints it.
// node scripts/bench-mcp/report.js [results dir] [--stdout]
//
// Runs are paired by task, agent and repetition. A pair's reduction is
// 1 − tokens(with) / tokens(without); each task's reduction is the median over its
// repetitions, and the headline is the median over tasks (with the interquartile range),
// next to how often each arm answered correctly.
const fs = require('node:fs');
const path = require('node:path');
const HERE = __dirname;
const dirs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const latest = () => {
  const root = path.join(HERE, 'results');
  const days = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => /^\d{4}-\d\d-\d\d/.test(d)).sort() : [];
  if (!days.length) throw new Error('No results yet: run scripts/bench-mcp/run.js first.');
  return path.join(root, days.at(-1));
};
const DIR = path.resolve(dirs[0] || latest());
const read = (file, fallback) => (fs.existsSync(path.join(DIR, file)) ? JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')) : fallback);
const rows = read('results.json', undefined) ??
  fs.readdirSync(path.join(DIR, 'raw')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(DIR, 'raw', f), 'utf8')));
const meta = read('meta.json', {});
const premap = read('premap.json', {});

// --- statistics ---
const sorted = (values) => values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
function quantile(values, q) {
  const s = sorted(values);
  if (!s.length) return NaN;
  const at = (s.length - 1) * q;
  const low = Math.floor(at);
  return s[low] + (s[Math.ceil(at)] - s[low]) * (at - low);
}
const median = (values) => quantile(values, 0.5);
const sum = (values) => values.reduce((a, b) => a + b, 0);
const pct = (value) => (Number.isFinite(value) ? `${Math.round(value * 100)}%` : '–');
// A reduction shown as a change: 0.2 → "−20%" (fewer), −0.1 → "+10%" (more).
const signed = (value) => {
  if (!Number.isFinite(value)) return '–';
  const percent = Math.round(value * 100);
  return percent === 0 ? '0%' : `${percent > 0 ? '−' : '+'}${Math.abs(percent)}%`;
};
const k = (value) => (Number.isFinite(value) ? (value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 10000 ? `${Math.round(value / 1000)}k` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value))) : '–');
const usd = (value) => (Number.isFinite(value) ? `$${value.toFixed(2)}` : '–');
const ok = (r) => !r.error && !r.code && r.tokens > 0;
const correct = (r) => (r.correct ?? r.score === 1);
const valid = rows.filter(ok);
const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex' };
const agents = [...new Set(valid.map((r) => r.agent))].sort();
const arms = ['without', 'with', 'mapfirst', 'all'].filter((arm) => valid.some((r) => r.arm === arm));
const tasks = [...new Set(valid.map((r) => r.task))].sort();
const projects = [...new Set(valid.map((r) => r.project))].sort();
// Roles come from meta.json, else projects.json (nanoGPT is the small-repo control).
const projectInfo = (() => {
  try { return { ...JSON.parse(fs.readFileSync(path.join(HERE, 'projects.json'), 'utf8')), ...(meta.projects || {}) }; } catch { return meta.projects || {}; }
})();
const roleOf = (project) => projectInfo[project]?.role;
const labelOf = (project) => (roleOf(project) ? `${project} (${roleOf(project)})` : project);
const paired = (r) => r.arm === 'with' && valid.some((b) => b.arm === 'without' && b.task === r.task && b.agent === r.agent && b.rep === r.rep);
const pairedTasks = [...new Set(valid.filter(paired).map((r) => r.task))].sort();
const pairedProjects = [...new Set(valid.filter(paired).map((r) => r.project))].sort();

// Paired reductions of `metric` for `arm` against `without`, per task (median of reps).
function reductions(arm, metric, filter = () => true) {
  const byTask = new Map();
  for (const r of valid) {
    if (r.arm !== arm || !filter(r)) continue;
    const base = valid.find((b) => b.arm === 'without' && b.task === r.task && b.agent === r.agent && b.rep === r.rep);
    if (!base || !(metric(base) > 0)) continue;
    const key = `${r.task}|${r.agent}`;
    if (!byTask.has(key)) byTask.set(key, []);
    byTask.get(key).push(1 - metric(r) / metric(base));
  }
  return [...byTask.values()].map(median);
}
// Median tokens saved per question (without − with), for the payback line.
function savedPerQuestion(project) {
  const saved = [];
  for (const r of valid) {
    if (r.arm !== 'with' || r.project !== project) continue;
    const base = valid.find((b) => b.arm === 'without' && b.task === r.task && b.agent === r.agent && b.rep === r.rep);
    if (base) saved.push(base.tokens - r.tokens);
  }
  return median(saved);
}
const tokens = (r) => r.tokens;
const costOf = (r) => r.cost;
const accuracy = (rs) => (rs.length ? rs.filter(correct).length / rs.length : NaN);
const headline = (filter) => {
  const values = reductions('with', tokens, filter);
  return { median: median(values), q1: quantile(values, 0.25), q3: quantile(values, 0.75), tasks: values.length };
};

const lines = [];
const out = (text = '') => lines.push(text);
out(`# Yamori MCP benchmark, ${meta.date || path.basename(DIR)}`);
out();
out(
  `${pairedTasks.length} read-only questions with runs in both arms (of ${tasks.length} asked) on ${pairedProjects.length} ${Object.values(meta.projects || {}).some((p) => p.private) ? 'private' : 'open-source'} project${pairedProjects.length === 1 ? '' : 's'}, answered by ${agents.map((a) => AGENT_NAMES[a] || a).join(' and ')}` +
    `${meta.claudeModel ? ` (Claude Code on ${meta.claudeModel}, Codex on its default model)` : ''}, ${meta.reps ?? '?'} repetitions per task, arm and agent. ` +
    `Runs: ${valid.length} counted, ${rows.length - valid.length} failed and left out. Method: [scripts/bench-mcp](../../).`,
);
out();
if (meta.projects) {
  out('| Project | Commit |');
  out('|---|---|');
  for (const [id, p] of Object.entries(meta.projects)) out(`| ${id} (${p.repo.replace(/^https:\/\/github\.com\/|\.git$/g, '')}) | \`${p.commit.slice(0, 12)}\` |`);
  out();
}

// --- the headline ---
const all = headline(() => true);
const correctWith = accuracy(valid.filter((r) => r.arm === 'with' && pairedTasks.includes(r.task)));
const correctWithout = accuracy(valid.filter((r) => r.arm === 'without' && pairedTasks.includes(r.task)));
const verb = all.median >= 0 ? 'fewer' : 'more';
const kind = Object.values(meta.projects || {}).some((p) => p.private) ? 'private' : 'open-source';
const readme = `On ${pairedTasks.length} questions across ${pairedProjects.length} ${kind} repo${pairedProjects.length === 1 ? '' : 's'}, ${agents.map((a) => AGENT_NAMES[a] || a).join(' and ')} used ${pct(Math.abs(all.median))} ${verb} tokens (median) with Yamori, with ${pct(correctWith)} vs ${pct(correctWithout)} correct answers. Method and raw numbers: scripts/bench-mcp.`;
out('## Headline');
out();
out(`> ${readme}`);
out();
out('Median per-task change in total tokens, `with` against `without` (−20% is a fifth fewer), with the interquartile range:');
out();
out('| Agent | Median | IQR | Tasks | Correct with | Correct without |');
out('|---|---|---|---|---|---|');
const control = projects.filter((project) => /control/.test(roleOf(project) || ''));
const rowsFor = [...agents, 'all', ...(control.length && pairedProjects.some((p) => !control.includes(p)) ? ['big'] : [])];
for (const agent of rowsFor) {
  const filter = agent === 'all' ? (r) => pairedTasks.includes(r.task) : agent === 'big' ? (r) => !control.includes(r.project) && pairedTasks.includes(r.task) : (r) => r.agent === agent && pairedTasks.includes(r.task);
  const h = headline(filter);
  const rs = valid.filter(filter);
  out(`| ${agent === 'all' ? '**Combined**' : agent === 'big' ? `Combined, without ${control.join(', ')} (small-repo control)` : AGENT_NAMES[agent] || agent} | ${signed(h.median)} | ${signed(h.q3)} to ${signed(h.q1)} | ${h.tasks} | ${pct(accuracy(rs.filter((r) => r.arm === 'with')))} | ${pct(accuracy(rs.filter((r) => r.arm === 'without')))} |`);
}
out();
const claudeCost = reductions('with', costOf, (r) => r.agent === 'claude' && r.cost > 0);
if (claudeCost.length) {
  out(`Cost (Claude Code reports it; Codex doesn't): median per-task cost change ${signed(median(claudeCost))} (IQR ${signed(quantile(claudeCost, 0.75))} to ${signed(quantile(claudeCost, 0.25))}). Cached input is cheap, so cost can move differently from tokens.`);
  out();
}

// --- every arm ---
out('## By arm');
out();
out('`with` is the server as `yamori mcp install` registers it (its own instructions only); `mapfirst` adds rules telling the agent to start with `find`; `all` is `with` on the `all` tool profile. Medians per run.');
out();
out('`Yamori KB/call` is the median size of what one Yamori call returned; `Calls after Yamori` counts the other tool calls (reads, greps, shell) a run made after its first Yamori call.');
out();
out('| Agent | Arm | Runs | Correct | Tokens | vs without | Uncached in | Output | Turns | Tool calls | Yamori calls (mean) | Yamori KB/call | Calls after Yamori (mean) | Seconds | Cost (total) |');
out('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const agent of agents)
  for (const arm of arms) {
    const rs = valid.filter((r) => r.agent === agent && r.arm === arm);
    if (!rs.length) continue;
    const reduction = arm === 'without' ? '' : signed(median(reductions(arm, tokens, (r) => r.agent === agent)));
    out(`| ${AGENT_NAMES[agent] || agent} | ${arm} | ${rs.length} | ${pct(accuracy(rs))} | ${k(median(rs.map(tokens)))} | ${reduction} | ${k(median(rs.map((r) => r.input - r.cached)))} | ${k(median(rs.map((r) => r.output)))} | ${median(rs.map((r) => r.turns || 0))} | ${median(rs.map((r) => r.tools))} | ${(sum(rs.map((r) => r.yamori)) / rs.length).toFixed(1)} | ${(() => { const y = rs.filter((r) => r.yamori && r.yamoriBytes !== undefined); return y.length ? (median(y.map((r) => r.yamoriBytes / r.yamori)) / 1024).toFixed(1) : '–'; })()} | ${(() => { const y = rs.filter((r) => r.yamori && r.afterYamori !== undefined); return y.length ? (sum(y.map((r) => r.afterYamori)) / y.length).toFixed(1) : '–'; })()} | ${Math.round(median(rs.map((r) => r.seconds)))} | ${agent === 'claude' ? usd(sum(rs.map(costOf))) : '–'} |`);
  }
out();

// --- by project ---
out('## By project');
out();
out('| Project | Agent | Token change (median) | Correct with | Correct without |');
out('|---|---|---|---|---|');
for (const project of projects)
  for (const agent of agents) {
    const filter = (r) => r.project === project && r.agent === agent;
    const rs = valid.filter(filter);
    out(`| ${labelOf(project)} | ${AGENT_NAMES[agent] || agent} | ${signed(median(reductions('with', tokens, filter)))} | ${pct(accuracy(rs.filter((r) => r.arm === 'with')))} | ${pct(accuracy(rs.filter((r) => r.arm === 'without')))} |`);
  }
out();

// --- fixed overhead and the one-time mapping ---
if (meta.overhead && Object.keys(meta.overhead).length) {
  out('## Fixed overhead');
  out();
  out('What the server adds to every request before any call (tools/list plus its instructions, write tools left out as in the runs):');
  out();
  out('| Profile | Tools | tools/list tokens | Instructions tokens |');
  out('|---|---|---|---|');
  for (const [profile, o] of Object.entries(meta.overhead)) out(`| ${profile} | ${o.tools.length} | ${o.toolsListTokens} | ${o.instructionsTokens} |`);
  out();
}
if (Object.keys(premap).length) {
  out('## One-time mapping');
  out();
  out('Stages and pseudocode for each project, made once before the runs and counted apart from the per-question tokens above. Payback is how many questions the median saving per question (`with` against `without`) takes to cover it.');
  out();
  out('| Project | Parts | Files | Build time | Model calls | Tokens | Cost | Payback |');
  out('|---|---|---|---|---|---|---|---|');
  for (const [project, p] of Object.entries(premap)) {
    const saved = savedPerQuestion(project);
    const payback = saved > 0 ? `${Math.ceil(p.tokens / saved)} questions` : 'never (no saving)';
    out(`| ${labelOf(project)} | ${p.parts} | ${p.files} | ${p.seconds ? `${Math.round(p.seconds / 60)} min` : '–'} | ${p.calls} | ${k(p.tokens)}${p.estimatedCalls ? '*' : ''} | ${p.cost ? usd(p.cost) : '–'} | ${payback} |`);
  }
  out();
  if (Object.values(premap).some((p) => p.estimatedCalls)) out('\\* Includes Yamori\'s own estimates for pseudocode calls, whose real usage the engine does not report.\n');
}

// --- per task ---
out('## Per task');
out();
out(`| Task | Agent | ${arms.map((arm) => `${arm} tokens`).join(' | ')} | ${arms.map((arm) => `${arm} correct`).join(' | ')} |`);
out(`|---|---|${arms.map(() => '---').join('|')}|${arms.map(() => '---').join('|')}|`);
for (const task of tasks)
  for (const agent of agents) {
    const of = (arm) => valid.filter((r) => r.task === task && r.agent === agent && r.arm === arm);
    out(`| ${task} | ${AGENT_NAMES[agent] || agent} | ${arms.map((arm) => k(median(of(arm).map(tokens)))).join(' | ')} | ${arms.map((arm) => `${of(arm).filter(correct).length}/${of(arm).length}`).join(' | ')} |`);
  }
out();
const failed = rows.filter((r) => !ok(r));
if (failed.length) {
  out('## Failed runs (left out)');
  out();
  for (const r of failed) out(`- ${r.task} ${r.agent} ${r.arm} #${r.rep}: exit ${r.code}${r.error ? `, ${String(r.error).slice(0, 120)}` : ''}`);
  out();
}

const text = lines.join('\n');
if (!process.argv.includes('--stdout')) fs.writeFileSync(path.join(DIR, 'RESULTS.md'), `${text}\n`);
console.log(text);
