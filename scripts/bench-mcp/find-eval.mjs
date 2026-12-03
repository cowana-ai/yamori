// Offline find eval (agent optimization spec, item 6): runs the `find` tool on each task's
// question with no agent at all, and scores the answer an agent would get.
//   recall@1, recall@3  a task's expected file or symbol (`expect` in tasks.json) is the top
//                        hit, or one of the top 3
//   sufficiency         every `must` pattern appears in the answer text itself
// Free and takes seconds. Uses the benchmark's projects and Yamori home (premap.mjs).
// node scripts/bench-mcp/find-eval.mjs [--label name] [--project id,id] [--tasks file]
//   [--projects-file file] [--projects-dir dir] [--out file] [--show]
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..', '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const label = arg('label', 'current');
const only = arg('project')?.split(',');
const projectsDir = path.resolve(arg('projects-dir', path.join(HERE, 'projects')));
const projects = JSON.parse(fs.readFileSync(path.resolve(arg('projects-file', path.join(HERE, 'projects.json'))), 'utf8'));
const { tasks } = JSON.parse(fs.readFileSync(path.resolve(arg('tasks', path.join(HERE, 'tasks.json'))), 'utf8'));
const out = path.resolve(arg('out', path.join(HERE, 'results', 'find-eval', `${label}.json`)));
// --agent-queries <results dir>: instead of each task's question, the queries agents
// actually sent to find in that run's transcripts (their first find call per run).
const agentQueries = arg('agent-queries');
function queriesFor(task) {
  if (!agentQueries) return [task.q];
  const raw = path.resolve(agentQueries, 'raw');
  const found = [];
  for (const name of fs.readdirSync(raw).filter((f) => f.startsWith(`${task.id}.`) && f.endsWith('.jsonl') && !f.includes('.without.'))) {
    for (const line of fs.readFileSync(path.join(raw, name), 'utf8').split('\n')) {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      const calls = [
        ...(m.type === 'assistant' ? (m.message?.content || []).filter((c) => c.type === 'tool_use' && c.name === 'mcp__yamori__find').map((c) => c.input) : []),
        ...(m.type === 'item.completed' && m.item?.type === 'mcp_tool_call' && m.item.tool === 'find' ? [m.item.arguments] : []),
      ];
      const query = calls.map((input) => input?.query).find((q) => typeof q === 'string' && q.trim());
      if (query) {
        found.push(query);
        break;
      }
    }
  }
  return [...new Set(found)];
}
process.env.YAMORI_HOME = path.resolve(process.env.BENCH_HOME || path.join(HERE, 'home'));

const core = (file) => import(path.join(ROOT, 'packages', 'core', 'src', file));
const { openYamori } = await core('api.ts');
const { find, findTail } = await core('mcp/tools/find.ts');
const { compact, tokens } = await core('mcp/budgets.ts');

// A task's `expect` entries are "file" or "file:symbol"; a hit matches when its file is that
// file and, for a symbol, its symbol's last part is that name exactly (Class.method counts as
// method, or as Class.method).
const matchesExpected = (task, hit) =>
  (task.expect || []).some((entry) => {
    const [file, symbol] = entry.split(/:(.*)/s);
    if (hit.file !== file) return false;
    if (!symbol) return true;
    const name = String(hit.symbol || '');
    return name === symbol || name.split('.').pop() === symbol || name.endsWith(`.${symbol}`);
  });

// Renders a tool result the way the agent receives it: the text block(s), as sent.
const answerText = (value) => (typeof value === 'string' ? value : compact(value));

const rows = [];
for (const [id] of Object.entries(projects)) {
  if (only && !only.includes(id)) continue;
  const root = path.join(projectsDir, id);
  if (!fs.existsSync(root)) {
    console.error(`${id} is not cloned (node scripts/bench-mcp/setup.mjs)`);
    continue;
  }
  const yamori = await openYamori({ root, source: 'cli' });
  await yamori.project.scan();
  const context = { yamori, root, client: () => 'find-eval', now: () => new Date() };
  for (const task of tasks.filter((item) => item.project === id)) for (const query of queriesFor(task)) {
    const started = Date.now();
    // Each query is its own agent session: nothing counts as sent before.
    const value = await find.run({ ...context, session: {} }, { query: query.slice(0, 200) });
    const text = answerText(value);
    // find v2 answers in text with a JSON last line; v1 answered JSON.
    const hits = (typeof value === 'string' ? findTail(value).hits : value?.hits) || [];
    const matches = (hit) => matchesExpected(task, hit);
    const recall1 = !!hits[0] && matches(hits[0]);
    const recall3 = hits.slice(0, 3).some(matches);
    const missing = task.must.filter((pattern) => !new RegExp(pattern, 'i').test(text));
    rows.push({
      task: task.id,
      ...(agentQueries ? { query } : {}),
      project: id,
      recall1,
      recall3,
      sufficient: missing.length === 0,
      missing,
      top: hits.slice(0, 3).map((hit) => `${hit.file}:${hit.symbol}`),
      tokens: tokens(text),
      ms: Date.now() - started,
    });
    if (process.argv.includes('--show')) console.log(`\n=== ${task.id}\n${text}`);
  }
  await yamori.close();
}

const count = (key) => rows.filter((row) => row[key]).length;
const summary = {
  label,
  date: new Date().toISOString().slice(0, 10),
  tasks: rows.length,
  recall1: count('recall1'),
  recall3: count('recall3'),
  sufficient: count('sufficient'),
  medianTokens: [...rows.map((row) => row.tokens)].sort((a, b) => a - b)[Math.floor(rows.length / 2)] ?? 0,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify({ summary, rows }, null, 1)}\n`);
console.log(`find eval "${label}": recall@1 ${summary.recall1}/${summary.tasks}, recall@3 ${summary.recall3}/${summary.tasks}, sufficiency ${summary.sufficient}/${summary.tasks}, median answer ${summary.medianTokens} tokens`);
console.log();
console.log('| Task | @1 | @3 | Sufficient | Missing from the answer | Top hits | Tokens |');
console.log('|---|---|---|---|---|---|---|');
for (const row of rows)
  console.log(
    `| ${row.task} | ${row.recall1 ? '✓' : ''} | ${row.recall3 ? '✓' : ''} | ${row.sufficient ? '✓' : ''} | ${row.missing.map((m) => `\`${m}\``).join(' ')} | ${row.top.join(', ')} | ${row.tokens} |`,
  );
console.log(`\n${path.relative(process.cwd(), out)}`);
