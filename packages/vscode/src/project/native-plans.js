'use strict';
// Plans made in the agents' own plan mode (/plan in Claude Code, Plan mode in
// Codex, Grok's plan mode, Antigravity's implementation plan) land on Yamori's Plan
// canvas too. None calls save_plan there: Claude Code finishes with an ExitPlanMode
// tool call that carries the plan, Codex with a <proposed_plan> block in its reply,
// Grok with exit_plan_mode after writing plan.md in its session folder, and
// Antigravity by writing implementation_plan.md for your review (its metadata file
// says requestFeedback). All are on disk where the CLIs keep their sessions, so
// Yamori reads what is new for this project and turns the plan into steps over
// mapped files: a cheap model's list (core project/plan-steps.ts) where the map's AI
// CLI answers, else the plan's Markdown read here. Files, symbols and lines come
// from the project map.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const TAIL = 4 * 1024 * 1024, RECENT = 10 * 60 * 1000, ACTIVE = 2 * 60 * 60 * 1000;
const WHO = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity' };
const hashOf = text => crypto.createHash('sha256').update(String(text).trim()).digest('hex').slice(0, 16);
// The same folder however it is spelled: symlinks, Windows 8.3 short names (RUNNER~1) and
// case on Windows.
const realOf = value => { try { return fs.realpathSync.native(value); } catch { return path.resolve(value); } };
const spelled = value => process.platform === 'win32' ? realOf(value).toLowerCase() : realOf(value);
const same = (a, b) => !!a && !!b && (path.resolve(a) === path.resolve(b) || spelled(a) === spelled(b));
// The project folder or one under it, but not one inside another checkout within it (a git
// worktree or nested repository there has a map of its own).
function within(dir, root) {
  if (!dir || !root) return false;
  if (same(dir, root)) return true;
  const top = spelled(root), rel = path.relative(top, spelled(dir));
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') return false;
  for (let folder = path.join(top, rel); folder !== top && folder !== path.dirname(folder); folder = path.dirname(folder))
    if (fs.existsSync(path.join(folder, '.git'))) return false;
  return true;
}

// ---- Transcripts ----
// Claude Code keeps one folder per working directory, named after its path.
const claudeFolder = (root, home = os.homedir()) => path.join(home, '.claude', 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
// Codex keeps sessions by day (sessions/YYYY/MM/DD); look at the days around now.
function codexFolders(home = os.homedir(), now = Date.now()) {
  const days = new Set();
  for (let hours = -36; hours <= 14; hours += 2) {
    const at = new Date(now + hours * 3600000), pad = n => String(n).padStart(2, '0');
    days.add([at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join('/'));
    days.add([at.getUTCFullYear(), pad(at.getUTCMonth() + 1), pad(at.getUTCDate())].join('/'));
  }
  return [...days].map(day => path.join(home, '.codex', 'sessions', ...day.split('/')));
}
// Grok keeps one folder per working directory (its path, URL-encoded), a folder per session in it.
const grokFolders = (root, home = os.homedir(), env = process.env) => {
  const base = path.join(env.GROK_HOME && home === os.homedir() ? env.GROK_HOME : path.join(home, '.grok'), 'sessions', encodeURIComponent(path.resolve(root)));
  try { return fs.readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => path.join(base, entry.name)); } catch { return []; }
};
// Antigravity's editor and CLI: each conversation's folder (brain/<id>), from its conversation list.
const antigravityHomes = (home = os.homedir()) => [path.join(home, '.gemini', 'antigravity'), path.join(home, '.gemini', 'antigravity-cli')];
function antigravityFolders(roots, home = os.homedir()) {
  let list = new Map();
  try { list = require('yamori/internal/agentwatch/paths').antigravityConversations(antigravityHomes(home)); } catch {}
  return [...list].filter(([, item]) => roots.some(root => within(item.cwd, root))).map(([id, item]) => ({ id, folder: path.join(item.home, 'brain', id) }));
}
// An Antigravity plan's text, with links into the project made relative so its files read as paths.
const antigravityText = (text, roots) => String(text).replace(/\(file:\/\/(\/[^)\s]+)\)/g, (all, link) => {
  let abs; try { abs = decodeURIComponent(link.replace(/#.*$/, '')); } catch { return all; }
  // On Windows a link is /C:/work/app.py and a folder C:\work: the same slashes, any case.
  const windows = /^\/[A-Za-z]:\//.test(abs);
  if (windows) abs = abs.slice(1);
  const key = value => windows ? value.toLowerCase() : value;
  const root = roots.map(item => (windows ? item.replace(/\\/g, '/') : item).replace(/\/$/, '')).find(item => key(abs) === key(item) || key(abs).startsWith(key(item) + '/'));
  // Its line anchor (#L5-L12) as the lines a plan step names (file:5-12).
  const lines = /#L(\d+)(?:-L?(\d+))?$/.exec(link);
  return root ? '(' + (abs.slice(root.length + 1) || '.') + (lines ? ':' + lines[1] + (lines[2] ? '-' + lines[2] : '') : '') + ')' : all;
});
const listJsonl = folder => { try { return fs.readdirSync(folder).filter(name => name.endsWith('.jsonl')).map(name => path.join(folder, name)); } catch { return []; } };
function readRange(file, start, end) {
  const length = Math.max(0, end - start); if (!length) return '';
  const fd = fs.openSync(file, 'r');
  try { const buffer = Buffer.alloc(length); const read = fs.readSync(fd, buffer, 0, length, start); return buffer.subarray(0, read).toString('utf8'); } finally { fs.closeSync(fd); }
}
const codexBlock = text => { const all = [...String(text || '').matchAll(/<proposed_plan>\s*\n([\s\S]*?)\n\s*<\/proposed_plan>/g)]; return all.length ? all[all.length - 1][1].trim() : undefined; };

// The plans in some transcript lines. `cwd` is the session's folder when the
// lines themselves do not say (Codex says it once, in the first line).
function plansInLines(lines, { agent, roots, cwd, file }) {
  const found = [], ours = dir => roots.some(root => same(dir, root)), inside = dir => roots.some(root => within(dir, root));
  for (const line of lines) {
    if (agent === 'codex' ? !line.includes('proposed_plan>') : !line.includes('ExitPlanMode')) continue;
    let row; try { row = JSON.parse(line); } catch { continue; }
    // Grok writes seconds (and microseconds in timestamp_us); the others an ISO time.
    const at = (typeof row.timestamp_us === 'number' ? Math.floor(row.timestamp_us / 1000) : typeof row.timestamp === 'number' ? (row.timestamp < 1e12 ? row.timestamp * 1000 : row.timestamp) : Date.parse(row.timestamp)) || Date.now();
    if (agent === 'grok') {
      // Grok's exit_plan_mode carries no text: the plan is the session's plan.md (the folder of its
      // log, which is this project's by its name).
      const update = row.params?.update;
      if (update?.sessionUpdate !== 'tool_call_update' || update.rawInput?.variant !== 'ExitPlanMode' || !file) continue;
      let text = ''; try { text = fs.readFileSync(path.join(path.dirname(file), 'plan.md'), 'utf8').trim(); } catch {}
      if (text) found.push({ agent, text, at, session: row.params?.sessionId });
    } else if (agent === 'claude') {
      // A line's cwd is the agent's shell folder at the time, so after a `cd` into a
      // subfolder it is that subfolder: still this project.
      if (row.type !== 'assistant' || !inside(row.cwd || cwd)) continue;
      for (const part of Array.isArray(row.message?.content) ? row.message.content : [])
        if (part?.type === 'tool_use' && part.name === 'ExitPlanMode' && typeof part.input?.plan === 'string' && part.input.plan.trim()) found.push({ agent, text: part.input.plan.trim(), at, session: row.sessionId });
    } else {
      if (!ours(cwd)) continue;
      const payload = row.payload || {};
      const text = payload.type === 'message' && payload.role === 'assistant' ? (payload.content || []).map(part => part?.text || '').join('\n')
        : payload.type === 'agent_message' ? payload.message : '';
      const plan = codexBlock(text);
      if (plan) found.push({ agent, text: plan, at });
    }
  }
  return found;
}

// Reads only what is new in each transcript since the last look. The first
// look at a file reads its tail, so a plan made just before Yamori opened
// still arrives; older files are only remembered.
function createNativePlanReader({ root, home = os.homedir(), since = Date.now() - RECENT } = {}) {
  const seen = new Map(), cwds = new Map();
  // The CLIs record the real path; the editor may hold a symlinked one.
  let real = root; try { real = fs.realpathSync(root); } catch {}
  const folders = [...new Set([claudeFolder(root, home), claudeFolder(real, home), claudeFolder(realOf(root), home)])];
  const files = () => [
    ...folders.flatMap(listJsonl).map(file => ({ file, agent: 'claude' })),
    ...codexFolders(home).flatMap(folder => listJsonl(folder).map(file => ({ file, agent: 'codex' }))),
    ...[...new Set([root, real])].flatMap(dir => grokFolders(dir, home)).map(folder => ({ file: path.join(folder, 'updates.jsonl'), agent: 'grok' })),
    ...antigravityFolders([root, real], home).map(({ folder }) => ({ file: path.join(folder, 'implementation_plan.md.metadata.json'), agent: 'antigravity', folder })),
  ];
  function codexCwd(file) {
    if (cwds.has(file)) return cwds.get(file);
    let cwd; try { const first = readRange(file, 0, Math.min(fs.statSync(file).size, 256 * 1024)).split('\n')[0]; const row = JSON.parse(first); cwd = row.type === 'session_meta' ? row.payload?.cwd : undefined; } catch {}
    if (cwd !== undefined && cwds.size < 5000) cwds.set(file, cwd);
    return cwd;
  }
  return {
    read(now = Date.now()) {
      const plans = [];
      for (const { file, agent, folder } of files()) {
        let stat; try { stat = fs.statSync(file); } catch { continue; }
        const known = seen.get(file);
        if (known && known.size === stat.size && known.mtime === stat.mtimeMs) continue;
        if (!known && stat.mtimeMs < since) { seen.set(file, { size: stat.size, mtime: stat.mtimeMs, rest: '' }); continue; }
        if (now - stat.mtimeMs > ACTIVE && !known) { seen.set(file, { size: stat.size, mtime: stat.mtimeMs, rest: '' }); continue; }
        // Antigravity: its plan's metadata changed. A plan it asks you to review is on the canvas;
        // its session log for the review is the conversation's transcript.
        if (agent === 'antigravity') {
          seen.set(file, { size: stat.size, mtime: stat.mtimeMs, rest: '' });
          let meta, text; try { meta = JSON.parse(fs.readFileSync(file, 'utf8')); text = fs.readFileSync(path.join(folder, 'implementation_plan.md'), 'utf8').trim(); } catch { continue; }
          const at = Date.parse(meta?.updatedAt) || stat.mtimeMs;
          if (meta?.requestFeedback && text && at >= since) {
            // Known by the text it wrote (what its transcript holds, for the plan's review); shown
            // with its links into the project as paths.
            plans.push({ agent, text: antigravityText(text, [root, real]), at, hash: hashOf(text), file: path.join(folder, '.system_generated', 'logs', 'transcript_full.jsonl') });
          }
          continue;
        }
        const cwd = agent === 'codex' ? codexCwd(file) : root;
        if (agent === 'codex' && !same(cwd, root) && !same(cwd, real)) { seen.set(file, { size: stat.size, mtime: stat.mtimeMs, rest: '' }); continue; }
        // A file that shrank was rewritten: read its tail again.
        const from = known && stat.size >= known.size ? known.size : Math.max(0, stat.size - TAIL);
        let chunk; try { chunk = (known && stat.size >= known.size ? known.rest : '') + readRange(file, from, stat.size); } catch { continue; }
        const lines = chunk.split('\n'), rest = lines.pop();
        if (!known && from > 0) lines.shift();
        seen.set(file, { size: stat.size, mtime: stat.mtimeMs, rest: rest.length > TAIL ? '' : rest });
        for (const plan of plansInLines(lines, { agent, roots: [root, real], cwd, file })) if (plan.at >= since) plans.push({ ...plan, hash: hashOf(plan.text), file });
      }
      return plans.sort((a, b) => a.at - b.at);
    }
  };
}

// ---- Markdown plan → canvas steps ----
const plain = text => String(text || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
const clip = (text, max) => { const value = plain(text); return value.length > max ? value.slice(0, max - 1).trimEnd() + '…' : value; };
// Sections that describe the plan rather than change the code.
// Where the work goes (branches, pull requests) is not a change either.
const ABOUT = /^(?:context|summary|overview|background|goal|goals|why|motivation|assumptions?|defaults|risks?|notes?|open questions|questions|out of scope|non-goals|verification|how to verify|validation|rollout|where it goes|branch(?:es|ing)?|git|pull requests?|delivery|shipping)\b/i;

// File references in a piece of text: `path/to/file.ext`, path:12 or path:12-30.
function fileMentions(text, graph) {
  const files = Object.keys(graph?.files || {}), found = [];
  const kinds = new Set(['py', 'js', 'ts', 'tsx', 'jsx', 'md', 'json', 'yaml', 'yml', 'toml', 'go', 'rs', 'java', 'rb', 'sh', 'css', 'html', ...files.map(rel => rel.split('.').pop())]);
  const bySuffix = name => { if (Object.hasOwn(graph.files, name)) return name; const ends = files.filter(rel => rel.endsWith('/' + name)); return ends.length === 1 ? ends[0] : undefined; };
  for (const match of String(text).matchAll(/(?:^|[\s`'"(\[])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z][\w]{0,7})(?::(\d+)(?:\s*[-–]\s*(\d+))?)?/g)) {
    const raw = match[1].replace(/^\.\//, '').replace(/[.,;:]+$/, ''), rel = bySuffix(raw);
    const start = match[2] ? Number(match[2]) : undefined, end = match[3] ? Number(match[3]) : start;
    const at = match.index + match[0].indexOf(match[1]), after = at + match[1].length;
    if (rel) found.push({ file: rel, start, end, at, after });
    else if (kinds.has(raw.split('.').pop()) && (/\//.test(raw) || /`/.test(match[0]))) found.push({ file: raw, unknown: true, start, end, at, after });
  }
  return found;
}
// The words right beside a file say the plan creates it: "New `x`", "create x", "`x` (new)".
const NEW_BEFORE = /\b(?:new|create[sd]?|creating|add(?:s|ed|ing)? (?:a |the )?new)\s+(?:file\s+)?(?:called\s+|named\s+)?[`'"(*]*$/i;
const NEW_AFTER = /^[`'")*]*\s*(?:\((?:new|new file)\)|(?:is |as )?(?:a )?new file\b)/i;
const isNew = (text, mention) => NEW_BEFORE.test(text.slice(Math.max(0, mention.at - 40), mention.at)) || NEW_AFTER.test(text.slice(mention.after, mention.after + 30));
// Lines for a symbol the text names (`Class.method`, `name`, **name**).
function symbolLines(text, entry) {
  const defs = entry?.defs || []; if (!defs.length) return undefined;
  for (const match of String(text).matchAll(/`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\(\))?`|\*\*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\(\))?\*\*/g)) {
    const parts = (match[1] || match[2]).split('.'), name = parts.pop(), owner = parts.pop();
    const outer = owner && defs.find(def => def.name === owner);
    const def = defs.find(item => item.name === name && (!outer || (item.start >= outer.start && item.end <= outer.end)));
    if (def) return { start: def.start, end: def.end };
  }
  return undefined;
}
// Lines that run past the file's map become the whole file.
const fits = (lines, entry) => lines?.start && lines.start <= (entry?.lines || 0) ? { start: lines.start, end: Math.min(entry.lines, Math.max(lines.start, lines.end || lines.start)) } : undefined;

function planFromMarkdown(markdown, graph, { agent } = {}) {
  const text = String(markdown || '').replace(/\r\n/g, '\n');
  const lines = text.split('\n'), units = [], headings = [];
  let goal = '', summary = '', current, fence = false;
  const flush = () => { if (current && current.text.trim()) units.push(current); current = undefined; };
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; if (current) current.text += '\n' + line; continue; }
    if (fence) { if (current) current.text += '\n' + line; continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush();
      const level = heading[1].length, title = heading[2].replace(/^\s*(?:step\s*)?\d+[.)]\s*/i, '').trim();
      if (level === 1 && !goal) { goal = plain(title).replace(/^plan\s*[:—-]\s*/i, ''); continue; }
      while (headings.length && headings[headings.length - 1].level >= level) headings.pop();
      headings.push({ level, title });
      continue;
    }
    const item = line.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (item && item[1].length < 2) { flush(); current = { text: item[2], headings: [...headings] }; continue; }
    if (!line.trim()) { if (current?.paragraph) flush(); else if (current) current.blank = true; continue; }
    // Indented lines and sub-items belong to the item above; a new paragraph after a gap does not.
    if (current && !(current.blank && !/^\s/.test(line))) { current.text += '\n' + line; continue; }
    flush(); current = { text: line, headings: [...headings], paragraph: true };
  }
  flush();
  // The summary: the first paragraph, preferring one under a summary-like heading.
  const about = units.filter(unit => unit.paragraph && (!unit.headings.length || ABOUT.test(plain(unit.headings[unit.headings.length - 1].title))));
  summary = clip((about.find(unit => unit.headings.length && /^(summary|overview|goal)/i.test(plain(unit.headings[unit.headings.length - 1].title))) || about[0])?.text || '', 600);
  if (!goal) goal = clip(units[0]?.text || 'Plan from ' + (WHO[agent] || 'Claude Code'), 200);

  const steps = [], unplaced = [];
  for (const unit of units) {
    const section = unit.headings.map(item => item.title);
    if (unit.headings.some(item => ABOUT.test(plain(item.title)))) continue;
    // A file named in the item wins; otherwise the nearest heading that names one.
    let source = unit.text, mentions = fileMentions(source, graph);
    for (let index = unit.headings.length - 1; !mentions.length && index >= 0; index--) mentions = fileMentions(source = unit.headings[index].title, graph);
    // The first mapped file the item names, or a file the words beside it say the plan creates
    // ("new branch" or "someone new" elsewhere in the item does not make a file new).
    const named = mentions.find(item => !item.unknown || isNew(source, item));
    // Lines from any mention of the same file (a link's label, then its path with lines).
    const lined = named && !named.start && mentions.find(item => item.file === named.file && item.start);
    const target = lined ? { ...named, start: lined.start, end: lined.end } : named;
    // The item's first sentence names the change; a bare paragraph takes its heading.
    const first = plain(unit.text.split('\n')[0]).split(/(?<=[.;])\s/)[0].replace(/:$/, '');
    const title = clip(unit.paragraph && section.length ? section[section.length - 1] : first, 90);
    const change = clip(unit.text, 500);
    if (!target) { if (!unit.paragraph) unplaced.push(change); continue; }
    const file = target.file, step = { file, title: title || 'Change ' + file.split('/').pop(), change, why: '' };
    // Items that say to leave something alone stay visible, marked skipped.
    if (/^[^.]{0,80}\b(no change(s)? (needed|required)|leave (it |this |them )?as is|stays? unchanged|unchanged)\b/i.test(plain(unit.text))) step.status = 'skipped';
    if (target.unknown) Object.assign(step, { newFile: true, startLine: 0, endLine: 0 });
    else { const entry = graph.files[file], range = fits(target, entry) || fits(symbolLines(unit.text, entry), entry); if (range) Object.assign(step, { startLine: range.start, endLine: range.end }); }
    steps.push(step);
  }
  // Too many small items: one step per file and section.
  let merged = steps;
  if (steps.length > 30) {
    const groups = new Map();
    for (const step of steps) { const key = step.file; const group = groups.get(key); if (group) { group.change = clip(group.change + ' ' + step.change, 500); group.startLine = Math.min(group.startLine ?? Infinity, step.startLine ?? Infinity); group.endLine = Math.max(group.endLine ?? 0, step.endLine ?? 0); } else groups.set(key, { ...step, title: 'Change ' + step.file.split('/').pop() }); }
    merged = [...groups.values()].map(step => Number.isFinite(step.startLine) ? step : (({ startLine, endLine, ...rest }) => rest)(step)).slice(0, 30);
  }
  return { goal: clip(goal, 600), summary, steps: merged, unplaced };
}

// Plans not yet on the canvas: one already shown, deleted, or also saved with save_plan (that
// richer copy stays) is left out.
const isNewPlan = (plans, item) => !((plans?.agentPlans || []).includes(item.hash) || [plans?.current, ...(plans?.history || [])].some(plan => plan?.native?.hash === item.hash))
  && !(plans?.current?.origin === 'agent' && Math.abs((plans.current.createdAt || 0) - item.at) < 10 * 60 * 1000);
const newNativePlans = (plans, found) => found.filter(item => isNewPlan(plans, item));

// Each new plan's steps from a cheap model (core project/plan-steps.ts), by the plan's hash:
// asked before the plan goes on the canvas, so its steps never change under you. A plan the
// model does not answer for (no model, untrusted folder, a failure, too slow) is read from its
// Markdown by adoptNativePlans.
async function placeNativePlans(found, graph, { root, ask, read = require('yamori/internal/project/plan-steps').readPlanSteps } = {}) {
  const placed = new Map();
  for (const item of found) {
    const steps = await read({ root, hash: item.hash, plan: item.text, graph, ask }).catch(() => undefined);
    if (steps) placed.set(item.hash, steps);
  }
  return placed;
}

// Puts plans found in the agents' logs on the project's Plan canvas (plans.current), as both
// the VS Code panel and the browser map do: with the model's steps where `placed` has them,
// else the plan's Markdown read here. Returns the last plan it put there (undefined: nothing new).
function adoptNativePlans(plans, found, graph, {
  planner = require('yamori/internal/project/plan'),
  journal = require('yamori/internal/project/conversation'),
  adoptPlan = require('yamori/internal/project/session-tools').adoptPlan,
  placed = new Map(),
} = {}) {
  let shown;
  for (const item of found) {
    if (!isNewPlan(plans, item)) continue;
    plans.agentPlans = [...(plans.agentPlans || []), item.hash].slice(-20);
    const read = planFromMarkdown(item.text, graph, { agent: item.agent }), model = placed.get(item.hash);
    const raw = model ? { ...read, steps: model.steps, unplaced: model.unplaced } : read;
    const { plan } = planner.normalizePlan({ ...raw, unmapped: raw.unplaced, origin: 'native', native: { agent: item.agent, hash: item.hash, at: item.at, steps: model ? 'model' : 'rules', ...(item.file ? { file: item.file } : {}) }, createdAt: item.at }, graph);
    const who = WHO[item.agent] || 'Claude Code';
    const left = raw.unplaced.length ? '\n\nNot on the map: ' + raw.unplaced.slice(0, 6).join(' · ') : '';
    adoptPlan(plans, plan, who + ' plan mode' + (plan.steps.length ? ' (' + plan.steps.length + ' step' + (plan.steps.length === 1 ? '' : 's') + ' on the canvas)' : ' (no step names a mapped file)') + ':\n\n' + item.text + left, journal);
    shown = plan;
  }
  return shown;
}

// What the plan decided on its own and why the agent says so (core problems/plan-review.ts),
// read from the plan's session log: put on that plan (current or kept) for the plan view.
// Returns whether a plan took it. Both hosts call it after adopting a plan.
async function reviewNativePlan(plan, { root, ask, review = require('yamori/internal/problems/plan-review').reviewPlan } = {}) {
  if (!plan?.native?.hash) return undefined;
  return review({ root, native: plan.native, ...(ask ? { ask } : {}) }).catch(() => undefined);
}
// Puts a review on its plan (current or kept): whether one took it.
function attachPlanReview(plans, hash, found) {
  const target = found && [plans?.current, ...(plans?.history || [])].find(item => item?.native?.hash === hash);
  if (!target) return false;
  target.review = found; target.updatedAt = Date.now();
  return true;
}

module.exports = { reviewNativePlan, attachPlanReview, newNativePlans, placeNativePlans, adoptNativePlans, createNativePlanReader, planFromMarkdown, plansInLines, claudeFolder, codexFolders, grokFolders, antigravityText, hashOf, fileMentions };
