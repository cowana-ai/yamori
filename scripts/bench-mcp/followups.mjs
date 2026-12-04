// Classifies what agents did after their first Yamori call (agent optimization spec §3,
// "Measuring verification"), from the raw transcripts in <results>/raw/. Free: no agent runs.
//   redundant   re-reads lines Yamori already returned with their code (a trust problem)
//   extends     reads other lines of a file Yamori returned (a completeness problem)
//   elsewhere   reads lines of another file (a ranking or one-hop problem)
//   whole-file  reads a whole file (a habit)
//   search      greps, globs or lists (rg, grep, find, ls, Grep, Glob)
//   other yamori  another Yamori call after the first
// node scripts/bench-mcp/followups.mjs [results dir] [--json]
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const DIR = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || path.join(HERE, 'results', '2026-11-29'));
const RAW = path.join(DIR, 'raw');
const CLASSES = ['redundant', 'extends', 'elsewhere', 'whole-file', 'search', 'other yamori'];

// Which lines of which files a Yamori answer showed: code lines are numbered ("58: …").
function shownBy(text) {
  const files = new Map();
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return files;
  }
  const add = (file, lines) => {
    if (!file) return;
    if (!files.has(file)) files.set(file, new Set());
    for (const n of lines) files.get(file).add(n);
  };
  for (const hit of value.hits || []) {
    const lines = String(hit.code || '')
      .split('\n')
      .map((line) => Number(/^(\d+):/.exec(line)?.[1]))
      .filter(Number.isFinite);
    add(hit.file, lines);
  }
  for (const step of value.steps || []) add(step.file, []);
  if (value.file) add(value.file, []);
  return files;
}

const SEARCH = /^(rg|grep|egrep|find|fd|ls|tree|git)$/;
const READ = /^(cat|nl|sed|head|tail|awk|bat|less)$/;
// One shell command line → reads and searches. Handles `sed -n 'a,bp' f`, `nl -ba f | sed -n
// 'a,bp'`, `head -n N f`, `cat f`, chained with ; && |.
function parseCommand(command, root) {
  const out = [];
  const unwrap = command
    .replace(/^\/bin\/(ba|z)?sh -lc /, '')
    .replace(/^(['"])([\s\S]*)\1$/, '$2')
    .replace(/'"'"'/g, "'");
  for (const chain of unwrap.split(/;|&&|\|\|/)) {
    const stages = chain.split('|').map((stage) => stage.trim()).filter(Boolean);
    if (!stages.length) continue;
    const tokens = stages.flatMap((stage) => stage.match(/'[^']*'|"[^"]*"|\S+/g) || []);
    const first = (stages[0].match(/^\S+/) || [''])[0];
    if (SEARCH.test(first) && !/^git\s+(show|cat-file)/.test(stages[0])) {
      out.push({ kind: 'search' });
      continue;
    }
    if (!READ.test(first)) continue;
    const files = tokens
      .map((token) => token.replace(/^['"]|['"]$/g, ''))
      .filter((token) => !token.startsWith('-') && /[\w-]\.[A-Za-z]{1,5}$/.test(token) && !/^\d+,\d+p$/.test(token))
      .map((file) => (file.startsWith(root) ? file.slice(root.length + 1) : file.replace(/^\.\//, '')));
    const ranges = [];
    for (const match of chain.matchAll(/(\d+),(\d+)p/g)) ranges.push([Number(match[1]), Number(match[2])]);
    for (const match of chain.matchAll(/(?:^|[\s;'])(\d+)p(?=[\s;'])/g)) ranges.push([Number(match[1]), Number(match[1])]);
    const head = /\bhead\s+-n?\s*(\d+)/.exec(chain);
    if (head) ranges.push([1, Number(head[1])]);
    for (const file of files) out.push({ kind: 'read', file, ranges: ranges.length ? ranges : null });
  }
  return out;
}

function classify(read, shown) {
  if (read.kind === 'search') return 'search';
  if (!read.ranges) return 'whole-file';
  const lines = shown.get(read.file);
  if (!lines) return 'elsewhere';
  let total = 0;
  let inside = 0;
  for (const [from, to] of read.ranges)
    for (let n = from; n <= to; n++) {
      total++;
      if (lines.has(n)) inside++;
    }
  return total && inside / total >= 0.5 ? 'redundant' : 'extends';
}

function analyse(file, agent) {
  const root = /projects\/[^/]+/.exec(fs.readFileSync(file, 'utf8').match(/\/[^"\s]*\/bench-mcp\/projects\/[^/"\s]+/)?.[0] || '')?.[0];
  const rootPath = root ? fs.readFileSync(file, 'utf8').match(new RegExp(`/[^"\\s]*/bench-mcp/${root}`))?.[0] : '';
  const counts = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  const shown = new Map();
  let seenYamori = false;
  let toolSearch = 0;
  const merge = (map) => {
    for (const [f, lines] of map) {
      if (!shown.has(f)) shown.set(f, new Set());
      for (const n of lines) shown.get(f).add(n);
    }
  };
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  if (agent === 'claude') {
    const calls = new Map();
    for (const line of lines) {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.type === 'assistant')
        for (const c of m.message?.content || []) {
          if (c.type !== 'tool_use') continue;
          calls.set(c.id, c);
          if (c.name === 'ToolSearch') toolSearch++;
          if (c.name.startsWith('mcp__yamori')) {
            if (seenYamori) counts['other yamori']++;
            seenYamori = true;
            continue;
          }
          if (!seenYamori || c.name === 'ToolSearch') continue;
          const input = c.input || {};
          let reads = [];
          if (c.name === 'Grep' || c.name === 'Glob') reads = [{ kind: 'search' }];
          else if (c.name === 'Read') {
            const rel = String(input.file_path || '').replace(`${rootPath}/`, '');
            const from = Number(input.offset) || 1;
            reads = [{ kind: 'read', file: rel, ranges: input.offset || input.limit ? [[from, from + (Number(input.limit) || 2000) - 1]] : null }];
          } else if (c.name === 'Bash') reads = parseCommand(String(input.command || ''), rootPath);
          for (const read of reads) counts[classify(read, shown)]++;
        }
      if (m.type === 'user')
        for (const c of m.message?.content || []) {
          if (c.type !== 'tool_result' || !calls.get(c.tool_use_id)?.name?.startsWith('mcp__yamori')) continue;
          const text = typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join('');
          merge(shownBy(text));
        }
    }
  } else {
    for (const line of lines) {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      const it = m.item;
      if (m.type !== 'item.completed' || !it) continue;
      if (it.type === 'mcp_tool_call') {
        if (seenYamori) counts['other yamori']++;
        seenYamori = true;
        merge(shownBy((it.result?.content || []).map((x) => x.text || '').join('')));
      } else if (it.type === 'command_execution' && seenYamori)
        for (const read of parseCommand(String(it.command || ''), rootPath)) counts[classify(read, shown)]++;
    }
  }
  return { seenYamori, counts, toolSearch };
}

const rows = [];
for (const name of fs.readdirSync(RAW).filter((f) => f.endsWith('.jsonl'))) {
  const [task, agent, arm, rep] = name.replace(/\.jsonl$/, '').split('.');
  if (arm === 'without') continue;
  rows.push({ task, agent, arm, rep: Number(rep), ...analyse(path.join(RAW, name), agent) });
}
const groups = new Map();
for (const row of rows) {
  const key = `${row.agent} ${row.arm}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(row);
}
const summary = [];
for (const [key, list] of [...groups].sort()) {
  const used = list.filter((row) => row.seenYamori);
  const total = (row) => CLASSES.reduce((sum, c) => sum + row.counts[c], 0);
  const all = used.reduce((sum, row) => sum + total(row), 0);
  const entry = {
    group: key,
    runs: list.length,
    usedYamori: used.length,
    zeroFollowUps: used.filter((row) => total(row) === 0).length,
    meanFollowUps: used.length ? all / used.length : 0,
    toolSearch: list.reduce((sum, row) => sum + row.toolSearch, 0),
    classes: Object.fromEntries(CLASSES.map((c) => [c, used.reduce((sum, row) => sum + row.counts[c], 0)])),
  };
  summary.push(entry);
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ summary, rows }, null, 1));
} else {
  console.log(`Follow-ups after the first Yamori call, ${path.relative(process.cwd(), DIR)}`);
  console.log();
  console.log(`| Agent, arm | Runs | Used Yamori | Zero follow-ups | Mean follow-ups | ${CLASSES.join(' | ')} | ToolSearch |`);
  console.log(`|---|---|---|---|---|${CLASSES.map(() => '---').join('|')}|---|`);
  for (const e of summary) {
    const all = Object.values(e.classes).reduce((a, b) => a + b, 0) || 1;
    console.log(
      `| ${e.group} | ${e.runs} | ${e.usedYamori} | ${e.usedYamori ? Math.round((100 * e.zeroFollowUps) / e.usedYamori) : 0}% | ${e.meanFollowUps.toFixed(1)} | ${CLASSES.map((c) => `${e.classes[c]} (${Math.round((100 * e.classes[c]) / all)}%)`).join(' | ')} | ${e.toolSearch} |`,
    );
  }
}
