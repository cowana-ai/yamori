'use strict';
// With/without Yamori MCP benchmark (core spec §12): the same read-only questions,
// answered by Claude Code and Codex without Yamori and with `yamori mcp`. Spends real
// tokens on your own sign-ins; not part of npm test.
//
// node scripts/bench-mcp/run.js [--project id,id] [--only taskId,taskId] [--agents claude,codex]
//   [--arms without,with,mapfirst,all,grephint,tools] [--profile lean|all] [--reps n] [--par n] [--out dir] [--fresh]
//   [--tasks file] [--projects-file file] [--projects-dir dir] [--order grouped|shuffle] [--seed n]
//
// --order shuffle: jobs run in a seeded random order of (rep, task, agent) blocks, each
// block's arms back to back in random order, so paired runs share machine load and
// neither arm is always first (warm caches) or last.
// --budget <usd>: no new runs start once the Claude runs so far cost this much.
//
// Arms: without (no Yamori); with (the server as `yamori mcp install` registers it: its own
// instructions, nothing added to the prompt); mapfirst (with, plus rules telling the agent
// to start with find); all (with, on the `all` tool profile, for comparison). --profile sets
// the profile of with and mapfirst (default lean).
// Projects come from projects.json, cloned by setup.mjs and mapped by premap.mjs; the
// server runs as `node packages/core/dist/bin.js mcp` (npm run build --workspace yamori),
// or YAMORI_MCP=<path to a bin> to try another build. Its Yamori home is
// scripts/bench-mcp/home (BENCH_HOME), where premap.mjs left the pseudocode cache.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const HERE = __dirname;
const ROOT = path.join(HERE, '..', '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const list = (name, fallback) => (arg(name, fallback) || '').split(',').filter(Boolean);
const day = new Date().toISOString().slice(0, 10);
const OUT = path.resolve(arg('out', path.join(HERE, 'results', day)));
const RAW = path.join(OUT, 'raw');
const PROJECTS_DIR = path.resolve(arg('projects-dir', path.join(HERE, 'projects')));
const HOME = path.resolve(process.env.BENCH_HOME || path.join(HERE, 'home'));
const SERVER = path.resolve(process.env.YAMORI_MCP || path.join(ROOT, 'packages', 'core', 'dist', 'bin.js'));
const CODEX = process.env.CODEX_BIN || 'codex';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const CLAUDE_MODEL = arg('claude-model', 'sonnet');
const PROFILE = arg('profile', 'lean');
const projects = JSON.parse(fs.readFileSync(path.resolve(arg('projects-file', path.join(HERE, 'projects.json'))), 'utf8'));
const { tasks } = JSON.parse(fs.readFileSync(path.resolve(arg('tasks', path.join(HERE, 'tasks.json'))), 'utf8'));
const onlyProjects = arg('project') ? list('project') : undefined;
const only = arg('only') ? list('only') : undefined;
const agents = list('agents', 'claude,codex');
const arms = list('arms', 'without,with,mapfirst,all');
const reps = Number(arg('reps', 3));
const par = Number(arg('par', 4));
// Tools that write or call a model stay off: the benchmark is read-only questions.
const WRITE_TOOLS = ['add_note', 'propose_change', 'save_plan', 'show_in_yamori', 'done', 'save_pseudocode'];
const MAP_FIRST = `This project is mapped by Yamori (MCP server "yamori").
- For where or how questions, start with the yamori find tool before reading or searching files: it returns the matching functions with their current code, callers and callees.
- To explain how the parts fit together, use list_stages and get_stage.`;
// The prompt every run gets, in every arm.
const prompt = (task) =>
  task.q +
  "\n\nAnswer from this project's code. Do not edit any files. Answer in at most 150 words and name the files and functions involved (file paths and function or class names).";

const profileOf = (arm) => (arm === 'all' ? 'all' : PROFILE);
// Hook arms: Yamori inside the agent's loop through `yamori hook` (Claude Code and Codex
// hooks), with no MCP server. grephint: after each grep, the functions the matches are in.
// tools: grep and read hooks (what `yamori hook install` sets up). A prompt hook
// (prefill) was tried on 2026-12-03 and removed: it guesses before the agent shows intent.
// hooks: exactly what `yamori hook install` writes since PR #20 (grep, read and edit
// events; matchers from mcp/hooks-config.ts withHooks). The edit hook never fires here
// (edits are off), but it is installed, as a user would have it.
// hooksold: the same install with the hook's earlier rules (YAMORI_HOOK_RULES=old: every
// answer in full), to compare rules side by side in one run.
const HOOK_ARMS = { grephint: ['PostToolUse'], tools: ['PostToolUse'], hooks: ['PostToolUse'], hooksold: ['PostToolUse'] };
const installed = (arm) => arm === 'hooks' || arm === 'hooksold';
const claudeMatcher = (arm) =>
  installed(arm) ? 'Grep|Read|Bash|Edit|Write|MultiEdit|NotebookEdit' : arm === 'tools' ? 'Grep|Read|Bash' : 'Grep|Bash';
const codexMatcher = (arm) => (installed(arm) ? '^(Bash|apply_patch|Edit|Write)$' : '^Bash$');
const hookEvents = (arm) => HOOK_ARMS[arm] || [];
const usesYamori = (arm) => arm !== 'without' && !HOOK_ARMS[arm];
const hookCommand = () => `${JSON.stringify(process.execPath)} ${JSON.stringify(SERVER)} hook`;
const serverArgs = (arm, cwd) => [SERVER, 'mcp', '--tools', profileOf(arm), '--root', cwd];

function claudeArgs(task, arm, cwd) {
  const uses = usesYamori(arm);
  const mcp = uses
    ? { mcpServers: { yamori: { type: 'stdio', command: process.execPath, args: serverArgs(arm, cwd), env: { YAMORI_HOME: HOME } } } }
    : { mcpServers: {} };
  return [
    '-p', prompt(task), '--output-format', 'stream-json', '--verbose', '--model', CLAUDE_MODEL, '--no-session-persistence',
    '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
    '--allowedTools', 'Read,Grep,Glob,Bash(grep:*),Bash(rg:*),Bash(ls:*),Bash(sed:*),Bash(cat:*),Bash(head:*),Bash(tail:*),Bash(find:*),Bash(wc:*),Bash(git grep:*),Bash(git ls-files:*)' + (uses ? ',mcp__yamori' : ''),
    '--disallowedTools', ['Edit', 'Write', 'NotebookEdit', ...WRITE_TOOLS.map((name) => 'mcp__yamori__' + name)].join(','),
    ...(arm === 'mapfirst' ? ['--append-system-prompt', MAP_FIRST] : []),
    ...(hookEvents(arm).length
      ? [
          '--settings',
          JSON.stringify({
            hooks: Object.fromEntries(
              hookEvents(arm).map((event) => [
                event,
                [{ ...(event === 'PostToolUse' ? { matcher: claudeMatcher(arm) } : {}), hooks: [{ type: 'command', command: hookCommand(), timeout: 30 }] }],
              ]),
            ),
          }),
        ]
      : []),
  ];
}
function codexArgs(task, arm, cwd) {
  // Your other Codex MCP servers, off in every arm so only Yamori differs.
  const off = (process.env.CODEX_DISABLE || 'node_repl,computer-use,cloudflare').split(',').filter(Boolean).flatMap((name) => ['-c', `mcp_servers.${name}.enabled=false`]);
  const yamori = usesYamori(arm)
    ? [
        '-c', 'mcp_servers.yamori.command=' + JSON.stringify(process.execPath),
        '-c', 'mcp_servers.yamori.args=' + JSON.stringify(serverArgs(arm, cwd)),
        '-c', `mcp_servers.yamori.env={YAMORI_HOME=${JSON.stringify(HOME)}}`,
        '-c', 'mcp_servers.yamori.disabled_tools=' + JSON.stringify(WRITE_TOOLS),
        ...(arm === 'mapfirst' ? ['-c', 'developer_instructions=' + JSON.stringify(MAP_FIRST)] : []),
      ]
    : ['-c', 'mcp_servers.yamori.enabled=false'];
  const hooks = hookEvents(arm).flatMap((event) => [
    '-c',
    `hooks.${event}=[{${event === 'PostToolUse' ? `matcher=${JSON.stringify(codexMatcher(arm))},` : ''}hooks=[{type="command",command=${JSON.stringify(hookCommand())},timeout=30}]}]`,
  ]);
  return ['exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check', '-c', 'approval_policy="never"', ...off, ...yamori, ...hooks, ...(hooks.length ? ['--dangerously-bypass-hook-trust'] : []), prompt(task)];
}

function parseClaude(lines) {
  const r = { tools: 0, yamori: 0, yamoriBytes: 0, afterYamori: 0, toolBytes: 0, answer: '', tokens: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, cost: 0, turns: 0, names: {} };
  const ids = new Map();
  const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text || '').join('') : '');
  for (const line of lines) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.type === 'assistant')
      for (const c of m.message?.content || [])
        if (c.type === 'tool_use') {
          r.tools++; r.names[c.name] = (r.names[c.name] || 0) + 1; ids.set(c.id, c.name);
          if (c.name.startsWith('mcp__yamori')) r.yamori++;
          else if (r.yamori && c.name !== 'ToolSearch') r.afterYamori++;
        }
    if (m.type === 'user')
      for (const c of m.message?.content || [])
        if (c.type === 'tool_result') {
          const bytes = Buffer.byteLength(textOf(c.content));
          r.toolBytes += bytes;
          if (String(ids.get(c.tool_use_id) || '').startsWith('mcp__yamori')) r.yamoriBytes += bytes;
        }
    if (m.type === 'system' && m.subtype === 'init' && m.model) r.model = m.model;
    if (m.type === 'result') {
      if (m.modelUsage) r.models = Object.keys(m.modelUsage);
      r.answer = m.result || ''; r.cost = m.total_cost_usd || 0; r.turns = m.num_turns || 0;
      const u = m.usage || {};
      r.cached = u.cache_read_input_tokens || 0; r.cacheWrite = u.cache_creation_input_tokens || 0;
      r.input = (u.input_tokens || 0) + r.cached + r.cacheWrite; r.output = u.output_tokens || 0;
      r.error = m.is_error ? m.subtype : undefined;
    }
  }
  r.tools -= r.names.ToolSearch || 0; // loading tool schemas is not work on the task
  r.tokens = r.input + r.output;
  return r;
}
function parseCodex(lines) {
  const r = { tools: 0, yamori: 0, yamoriBytes: 0, afterYamori: 0, toolBytes: 0, answer: '', tokens: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, turns: 0, names: {} };
  for (const line of lines) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.type === 'item.completed') {
      const it = m.item || {};
      if (it.type === 'agent_message') r.answer = it.text || r.answer;
      else if (['command_execution', 'mcp_tool_call', 'web_search', 'file_change'].includes(it.type)) {
        r.tools++;
        const name = it.type === 'mcp_tool_call' ? it.server + '.' + it.tool : it.type;
        r.names[name] = (r.names[name] || 0) + 1;
        const result = it.type === 'mcp_tool_call' ? JSON.stringify(it.result?.content ?? it.error ?? '') : String(it.aggregated_output || '');
        const bytes = Buffer.byteLength(result);
        r.toolBytes += bytes;
        if (it.server === 'yamori') { r.yamori++; r.yamoriBytes += bytes; }
        else if (r.yamori) r.afterYamori++;
      }
    }
    // Codex reports cached input as part of input_tokens.
    if (m.type === 'turn.completed') { const u = m.usage || {}; r.turns++; r.input += u.input_tokens || 0; r.cached += u.cached_input_tokens || 0; r.output += u.output_tokens || 0; }
    if (m.type === 'turn.failed' || m.type === 'error') r.error = JSON.stringify(m).slice(0, 300);
  }
  r.tokens = r.input + r.output;
  return r;
}

function runOne(job) {
  return new Promise((resolve) => {
    const { task, agent, arm, rep } = job;
    const cwd = path.join(PROJECTS_DIR, task.project);
    const [cmd, args] = agent === 'claude' ? [CLAUDE, claudeArgs(task, arm, cwd)] : [CODEX, codexArgs(task, arm, cwd)];
    const load = os.loadavg()[0];
    const started = Date.now();
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...(hookEvents(arm).length ? { YAMORI_HOME: HOME, YAMORI_HOOK_LOG: path.join(RAW, `${task.id}.${agent}.${arm}.${rep}.hooks.jsonl`), ...(arm === 'hooksold' ? { YAMORI_HOOK_RULES: 'old' } : {}) } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), 10 * 60 * 1000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = out.split('\n').filter(Boolean);
      const parsed = agent === 'claude' ? parseClaude(lines) : parseCodex(lines);
      const hits = task.must.map((re) => new RegExp(re, 'i').test(parsed.answer));
      const row = {
        task: task.id, project: task.project, agent, arm, profile: usesYamori(arm) ? profileOf(arm) : undefined, rep, code,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        load1: Math.round(load * 100) / 100, load1End: Math.round(os.loadavg()[0] * 100) / 100, startedAt: new Date(started).toISOString(), order: job.order,
        correct: hits.every(Boolean), score: hits.filter(Boolean).length / hits.length,
        missed: task.must.filter((_, i) => !hits[i]),
        ...parsed,
      };
      const base = `${task.id}.${agent}.${arm}.${rep}`;
      fs.writeFileSync(path.join(RAW, base + '.jsonl'), out);
      if (err) fs.writeFileSync(path.join(RAW, base + '.err'), err.slice(-20000));
      fs.writeFileSync(path.join(RAW, base + '.json'), JSON.stringify(row, null, 1));
      console.log([base, row.correct ? 'ok' : 'MISS', 'tok=' + row.tokens, 'cost=' + (row.cost ?? '-'), 's=' + row.seconds, 'tools=' + row.tools, 'yamori=' + row.yamori, row.error || ''].join(' '));
      resolve(row);
    });
  });
}

// The fixed cost of each arm: what tools/list and the server's instructions add to every
// request, measured from the real server (no model call).
async function overhead() {
  const { Client } = await import(require.resolve('@modelcontextprotocol/client', { paths: [path.join(ROOT, 'packages', 'core')] }));
  const { StdioClientTransport } = await import(require.resolve('@modelcontextprotocol/client/stdio', { paths: [path.join(ROOT, 'packages', 'core')] }));
  const { estimateTokens } = await import(path.join(ROOT, 'packages', 'core', 'src', 'shared', 'tokens.ts'));
  const project = Object.keys(projects).find((id) => !onlyProjects || onlyProjects.includes(id));
  const out = {};
  for (const profile of [...new Set(arms.filter(usesYamori).map(profileOf))]) {
    const cwd = path.join(PROJECTS_DIR, project);
    const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER, 'mcp', '--tools', profile, '--root', cwd], env: { ...process.env, YAMORI_HOME: HOME }, stderr: 'ignore' });
    const client = new Client({ name: 'bench', version: '1' });
    await client.connect(transport);
    const listed = await client.listTools();
    const shown = listed.tools.filter((tool) => !WRITE_TOOLS.includes(tool.name));
    const instructions = client.getInstructions() || '';
    out[profile] = {
      tools: shown.map((tool) => tool.name),
      toolsListTokens: estimateTokens(JSON.stringify({ tools: shown }), 'claude'),
      instructionsTokens: estimateTokens(instructions, 'claude'),
    };
    await client.close();
  }
  return out;
}

// --reparse: rebuild every row in --out from its transcript (after changing what is
// measured), keeping each run's exit code and wall time.
function reparse() {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  let count = 0;
  for (const file of fs.readdirSync(RAW).filter((f) => f.endsWith('.json'))) {
    const old = JSON.parse(fs.readFileSync(path.join(RAW, file), 'utf8'));
    const task = byId.get(old.task);
    const transcript = path.join(RAW, file.replace(/\.json$/, '.jsonl'));
    if (!task || !fs.existsSync(transcript)) continue;
    const lines = fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean);
    const parsed = old.agent === 'claude' ? parseClaude(lines) : parseCodex(lines);
    const hits = task.must.map((re) => new RegExp(re, 'i').test(parsed.answer));
    const row = { ...old, ...parsed, correct: hits.every(Boolean), score: hits.filter(Boolean).length / hits.length, missed: task.must.filter((_, i) => !hits[i]) };
    fs.writeFileSync(path.join(RAW, file), JSON.stringify(row, null, 1));
    count++;
  }
  const rows = fs.readdirSync(RAW).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(RAW, f), 'utf8')));
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(rows.map(({ answer, ...rest }) => rest), null, 1) + '\n');
  console.log(`reparsed ${count} runs in ${OUT}`);
}

(async () => {
  if (process.argv.includes('--reparse')) return reparse();
  if (arms.some((arm) => arm !== 'without') && !fs.existsSync(SERVER)) {
    console.error(`No server at ${SERVER}. Run: npm run build --workspace yamori`);
    process.exit(2);
  }
  for (const id of Object.keys(projects))
    if ((!onlyProjects || onlyProjects.includes(id)) && !fs.existsSync(path.join(PROJECTS_DIR, id))) {
      console.error(`Project ${id} is not cloned. Run: node scripts/bench-mcp/setup.mjs`);
      process.exit(2);
    }
  fs.mkdirSync(RAW, { recursive: true });
  const meta = {
    date: day,
    agents,
    arms,
    profile: PROFILE,
    reps,
    claudeModel: CLAUDE_MODEL,
    projects: Object.fromEntries(Object.entries(projects).filter(([id]) => !onlyProjects || onlyProjects.includes(id)).map(([id, p]) => [id, { repo: p.repo, commit: p.commit, ...(p.role ? { role: p.role } : {}), ...(p.private ? { private: true } : {}) }])),
    overhead: arms.some(usesYamori) ? await overhead() : {},
  };
  fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  const jobs = [];
  for (let rep = 1; rep <= reps; rep++)
    for (const task of tasks)
      if ((!only || only.includes(task.id)) && (!onlyProjects || onlyProjects.includes(task.project)))
        for (const agent of agents)
          for (const arm of arms) {
            if (fs.existsSync(path.join(RAW, `${task.id}.${agent}.${arm}.${rep}.json`)) && !process.argv.includes('--fresh')) continue;
            jobs.push({ task, agent, arm, rep });
          }
  if (arg('order', 'grouped') === 'shuffle') {
    // mulberry32, seeded, so the order can be repeated.
    let seed = Number(arg('seed', 1)) >>> 0;
    const rand = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const blocks = new Map();
    for (const job of jobs) { const key = `${job.rep}|${job.task.id}|${job.agent}`; if (!blocks.has(key)) blocks.set(key, []); blocks.get(key).push(job); }
    // Reps stay in order (rep 1's blocks all run before rep 2's), so a stop leaves whole reps.
    const byRep = [...new Set(jobs.map((job) => job.rep))].sort((a, b) => a - b);
    jobs.splice(0, jobs.length, ...byRep.flatMap((rep) => shuffle([...blocks.values()].filter((block) => block[0].rep === rep)).flatMap((block) => shuffle(block))));
  }
  jobs.forEach((job, i) => { job.order = i; });
  console.log(`${jobs.length} runs → ${OUT}`);
  let next = 0;
  let spent = 0;
  const budget = Number(arg('budget', Infinity));
  await Promise.all(Array.from({ length: par }, async () => {
    while (next < jobs.length) {
      if (spent >= budget) { console.log(`budget $${budget} reached ($${spent.toFixed(2)}): stopping with ${jobs.length - next} runs left`); next = jobs.length; break; }
      const row = await runOne(jobs[next++]);
      spent += row.cost || 0;
    }
  }));
  // One file to commit: every run's numbers, without the answers or transcripts (they can
  // quote the projects' code).
  const rows = fs.readdirSync(RAW).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(RAW, f), 'utf8')));
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(rows.map(({ answer, ...rest }) => rest), null, 1) + '\n');
  console.log(`results: ${path.join(OUT, 'results.json')} (node scripts/bench-mcp/report.js ${path.relative(process.cwd(), OUT)})`);
})();
