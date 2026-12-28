// The human-readable side of stages: Markdown notes in an Obsidian vault
// (or <project>/.yamori/notes/ when no vault is configured).
//
// Each generated note has a managed section between
//   <!-- yamori:start --> and <!-- yamori:end -->
// that Yamori rewrites, and a free section (everything else) that it never
// overwrites. Founders and agents write intent and decisions there. All of
// this is plain file IO: nothing in this module calls a model.
import fs from 'node:fs';
import path from 'node:path';
import { ownsSharedNotes, projectName } from '../project/git-folders.ts';
import { PROJECT_DIR, PROJECT_FILES } from '../shared/constants.ts';

const START = '<!-- yamori:start -->', END = '<!-- yamori:end -->';
const NOTES_HEADING = '## Your notes';
const MAX_NOTE = 4000;

// In a vault, one folder for the whole repository: a linked worktree's is its main checkout's.
function vaultRoot({ vaultPath, root }: any) {
  return vaultPath ? path.join(vaultPath, 'Yamori', safeName(projectName(root))) : path.join(root, PROJECT_DIR, PROJECT_FILES.notes);
}
// A notes folder Yamori may write to for this project: its own .yamori/notes, or a
// Yamori/<project> folder that already exists. Anything else (a path read from a
// committed file, say) falls back to .yamori/notes; so does the shared folder in a linked
// worktree, which only the main checkout writes.
function allowedNotesDir(dir: any, root: any) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  const local = vaultRoot({ root }), resolved = path.resolve(dir);
  if (resolved === path.resolve(local)) return true;
  return ownsSharedNotes(root) && path.basename(resolved) === safeName(projectName(root)) && path.basename(path.dirname(resolved)) === 'Yamori' && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
}
// File names Obsidian and every OS accept.
function safeName(text: any) {
  return String(text || '').replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80) || 'untitled';
}
const posix = (file: any) => file.split(path.sep).join('/');

// --- front matter (a small YAML subset: scalars and inline lists) ---
function parseNote(text: any) {
  let front: any = {}, body = String(text || ''), raw: any = '';
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
  if (match) {
    raw = match[1]; body = body.slice(match[0].length);
    for (const line of raw.split(/\r?\n/)) {
      const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (!kv) continue;
      let value: any = kv[2]!.trim();
      if (/^\[.*\]$/.test(value)) value = value.slice(1, -1).split(',').map((item: any) => unquote(item.trim())).filter(Boolean);
      else value = unquote(value);
      front[kv[1]!] = value;
    }
  }
  const start = body.indexOf(START), end = body.indexOf(END);
  const managed = start >= 0 && end > start;
  return {
    front, rawFront: raw, body,
    before: managed ? body.slice(0, start) : '',
    managed: managed ? body.slice(start + START.length, end) : undefined,
    after: managed ? body.slice(end + END.length) : body
  };
}
function unquote(value: any) { return /^".*"$/.test(value) ? JSON.parse(value) : /^'.*'$/.test(value) ? value.slice(1, -1).replace(/''/g, "'") : value; }
const yamlValue = (value: any): any => Array.isArray(value) ? '[' + value.map(yamlValue).join(', ') + ']' : /^[\w./@-][\w ./@()-]*$/.test(String(value)) && !/^(true|false|null|yes|no|\d+)$/i.test(String(value)) ? String(value) : JSON.stringify(String(value));
// Yamori's keys are rewritten; any key the user added stays.
function writeFront(previousRaw: any, owned: any) {
  const lines = (previousRaw || '').split(/\r?\n/).filter(Boolean), out = [], seen = new Set();
  for (const line of lines) {
    const key = /^([A-Za-z_][\w-]*):/.exec(line)?.[1];
    if (key && key in owned) { if (!seen.has(key)) { out.push(key + ': ' + yamlValue(owned[key])); seen.add(key); } }
    else out.push(line);
  }
  for (const [key, value] of Object.entries(owned)) if (!seen.has(key)) out.push(key + ': ' + yamlValue(value));
  return '---\n' + out.join('\n') + '\n---\n';
}
// The free text a human or agent wrote: everything outside the managed section.
function freeText(parsed: any) {
  return (parsed.before + '\n' + parsed.after).replace(new RegExp('^\\s*' + NOTES_HEADING + '\\s*$', 'm'), '').trim();
}
// --- the day's log (Changes/YYYY-MM-DD.md) ---
// Entries are only ever added, between Yamori's markers. A log written before it had markers is
// told by its form: the heading, `- 14:02 · …` and the Why/Files lines under it are Yamori's.
const isLog = (parsed: any) => parsed.front.type === 'changes';
const LOG_HEADING = /^# What changed on \d{4}-\d\d-\d\d\s*$/, LOG_ENTRY = /^- \d\d:\d\d · /, LOG_DETAIL = /^ {2}- (?:Why|Files): /;
// Its entries, and the lines among them that are not Yamori's.
function logParts(parsed: any): { entries: string[]; stray: string } {
  const entries: string[] = [], stray: string[] = [];
  let inEntry = false;
  for (const line of (parsed.managed ?? parsed.body).split(/\r?\n/)) {
    if (LOG_ENTRY.test(line)) { entries.push(line); inEntry = true; }
    else if (inEntry && LOG_DETAIL.test(line)) entries[entries.length - 1] += '\n' + line;
    else { inEntry = false; if (!LOG_HEADING.test(line)) stray.push(line); }
  }
  return { entries, stray: stray.join('\n').trim() };
}
// The log with these entries; every word a person wrote in it stays, under Yamori's section.
function logNote(existing: any, day: string, entries: string[], words = '') {
  const parsed = existing === undefined ? undefined : parseNote(existing), own = [parsed ? logParts(parsed).stray : '', words].filter(Boolean).join('\n\n');
  const under = parsed?.managed === undefined ? '\n' : parsed.after, after = own ? under.replace(/\s*$/, '\n\n') + own + '\n' : under;
  return writeFront(parsed?.rawFront, { type: 'changes', date: day }) + (parsed?.before || '') + START + '\n# What changed on ' + day + '\n\n' + entries.join('\n') + '\n' + END + after;
}
// Two copies of one day's log as one: the entries of both by time, none twice, and what a person
// wrote in either. Undefined when they are not both logs of the same day.
function mergeLogs(there: string, from: string): string | undefined {
  const into = parseNote(there), other = parseNote(from), day: any = into.front.date;
  if (!isLog(into) || !isLog(other) || !day || other.front.date !== day) return undefined;
  const time = (entry: string) => entry.slice(2, 7), words = personText(other);
  const entries = [...new Set([...logParts(into).entries, ...logParts(other).entries])].sort((a, b) => time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : 0);
  return logNote(there, day, entries, personText(into).includes(words) ? '' : words);
}
// What a person wrote in a note of any kind.
function personText(parsed: any): string {
  if (!isLog(parsed)) return freeText(parsed);
  return [parsed.managed === undefined ? '' : freeText(parsed), logParts(parsed).stray].filter(Boolean).join('\n\n');
}
// What a person can change in a note: the name in its front matter and its free text.
// Yamori's own writes (the managed section, `updated:`, other keys it owns) leave it as it was.
function editable(text: any) {
  if (text === undefined) return undefined;
  const parsed = parseNote(text);
  return JSON.stringify([typeof parsed.front.name === 'string' ? parsed.front.name.trim() : '', personText(parsed)]);
}
// Replace only the managed section; keep the free section byte for byte.
function mergeNote(existing: any, { front, managed, defaultFree = '\n\n' + NOTES_HEADING + '\n\n' }: any) {
  const parsed = existing === undefined ? undefined : parseNote(existing);
  const head = writeFront(parsed?.rawFront, front);
  if (!parsed) return head + START + '\n' + managed.trim() + '\n' + END + defaultFree;
  if (parsed.managed === undefined) return head + START + '\n' + managed.trim() + '\n' + END + '\n\n' + parsed.body.trimStart();
  return head + parsed.before + START + '\n' + managed.trim() + '\n' + END + parsed.after;
}

function readFile(file: any) { try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; } }
// Windows refuses a rename onto a file another process has open (EPERM, EACCES, EBUSY)
// for a moment: try again briefly (about 2 s in all) before giving up.
function renameWithRetry(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (error: any) {
      if (process.platform !== 'win32' || attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) { try { fs.unlinkSync(from); } catch { /* Gone already. */ } throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * (attempt + 1));
    }
  }
}
function writeIfChanged(file: any, text: any) {
  if (readFile(file) === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(temp, text); renameWithRetry(temp, file);
  return true;
}
function listMarkdown(dir: any) {
  const out: any = [];
  const walk = (current: any) => { let entries = []; try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) { const full = path.join(current, entry.name); if (entry.isDirectory()) { if (entry.name !== '_archive') walk(full); } else if (entry.name.endsWith('.md')) out.push(full); } };
  walk(dir);
  return out;
}

// --- links back to code ---
function codeLinks(file: any, line: any, root: any) {
  const query = 'file=' + encodeURIComponent(file) + '&line=' + (line || 1) + (root ? '&root=' + encodeURIComponent(root) : '');
  return '[open](vscode://cowana-ai.yamori/open?' + query + ') · [cursor](cursor://cowana-ai.yamori/open?' + query + ')';
}
const mermaidText = (text: any) => String(text || '').replace(/["\[\]{}()<>|#]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const KIND_LABEL: any = { decides: 'Decides', ai: 'AI', asks: 'Asks you', writes: 'Writes', reads: 'Reads', loops: 'Loops', fallback: 'Fallback', stops: 'Stops on error', limit: 'Limit', other: '' };
// Steps with what they call nested under them, and each key behavior labelled.
function howList(steps: any) {
  let top = 0;
  return steps.filter((step: any) => step.what).map((step: any) => {
    const pad = '    '.repeat(step.depth || 0), marker = step.depth ? '- ' : (++top) + '. ';
    const details = (step.details || []).map((detail: any) => pad + '    - ' + (typeof detail === 'string' ? detail : (KIND_LABEL[detail.kind] ? '**' + KIND_LABEL[detail.kind] + ':** ' : '') + detail.text));
    return [pad + marker + step.what, ...details].join('\n');
  }).join('\n');
}
const linkTo = (dir: any, file: any, label: any) => '[[' + posix(path.relative(dir, file)).replace(/\.md$/, '') + (label ? '|' + label : '') + ']]';
const GENERATED = new Set(['system', 'part', 'step', 'stage', 'file', 'index', 'inside']);
import { flowWords } from './layers.ts';
const INSIDE_LIMIT = 80;
// A Mermaid label: quotes and # are entities, line breaks are <br/>.
const mermaidLabel = (text: any) => String(text || '').replace(/#/g, '#35;').replace(/"/g, '#quot;').replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
// A class's flow as a top-to-bottom Mermaid diagram: inputs and results as pills,
// parts as boxes (repeated ones as double boxes with × n), known math as hexagons,
// joins as circles, and the condition on the arrow into a part that runs only sometimes.
function insideDiagram(anatomy: any) {
  const words = flowWords(), flow = anatomy.flow || { nodes: [], edges: [] };
  const layerOf = (name: any) => anatomy.layers.find((layer: any) => !layer.op && layer.name === name);
  const args = (layer: any) => layer?.args?.length ? '(' + layer.args.map((arg: any) => (arg.name ? arg.name + '=' : '') + (arg.value ?? arg.code)).join(', ') + ')' : '';
  const shape = (node: any) => {
    if (node.kind === 'in') return '(["' + mermaidLabel('in: ' + node.name) + '"])';
    if (node.kind === 'out') return '(["' + mermaidLabel('out: ' + (node.names?.length ? node.names.join(', ') : 'the result')) + '"])';
    if (node.kind === 'merge') return '(("' + mermaidLabel(node.name + ' ' + (words.OPERATOR[node.name] || '')) + '"))';
    if (node.kind === 'op') return '{{"' + mermaidLabel(node.name) + '"}}';
    const layer = layerOf(node.name), label = (layer ? layer.type + ' · ' : '') + node.name + (node.method ? '.' + node.method + '()' : '');
    const text = mermaidLabel(label) + (args(layer) ? '<br/>' + mermaidLabel(args(layer)) : '') + (layer?.repeat ? '<br/>× ' + mermaidLabel(words.times(layer)) : '');
    return layer?.repeat ? '[["' + text + '"]]' : '["' + text + '"]';
  };
  const at: any = new Map(flow.nodes.map((node: any) => [node.id, node]));
  const lines = ['flowchart TD', ...flow.nodes.map((node: any) => '  ' + node.id + shape(node))];
  for (const [from, to] of flow.edges || []) {
    if (!at.has(from) || !at.has(to)) continue;
    const before = at.get(from).when || [], after = at.get(to).when || [], extra = after.filter((item: any) => !before.includes(item));
    lines.push('  ' + from + (flow.order ? ' -.-> ' : extra.length ? ' -- "' + mermaidLabel(extra.join('; ')) + '" --> ' : ' --> ') + to);
  }
  return '```mermaid\n' + lines.join('\n') + '\n```\n';
}

// Notes a founder can read without knowing the code:
//   System.md                 how the whole system works, its parts and links
//   <Part>/<Part>.md          what one part does, its steps in order
//   <Part>/<Step>.md          what one step does; code references folded away
//   Changes/YYYY-MM-DD.md     what changed, what you decided and why
class Vault { declare root: any; declare vaultPath: any; declare dir: any; declare obsidian: any; declare repo: any; declare scan: any; declare seen: Map<string, string>;
  constructor({ vaultPath, root }: any) {
    this.root = root; this.vaultPath = vaultPath || '';
    this.seen = new Map();
    this.dir = vaultRoot({ vaultPath, root });
    this.obsidian = !!vaultPath;
    this.repo = projectName(root);
  }
  systemFile() { return path.join(this.dir, 'System.md'); }
  // Notes are found by their front matter, so renamed files and folders still match.
  find(match: any) {
    const entries = this.scan || listMarkdown(this.dir).map((file: any) => [file, parseNote(readFile(file)).front]);
    return entries.find(([, front]: any) => match(front))?.[0];
  }
  findStageNote(workflowId: any, stageId: any) { return this.find((front: any) => (front.type === 'step' || front.type === 'stage') && front.workflow === workflowId && front.stage_id === stageId); }
  findPartNote(workflowId: any) { return this.find((front: any) => front.type === 'part' && front.workflow === workflowId); }
  partName(db: any, workflowId: any) { const workflow = db.workflow(workflowId); return workflow?.name || workflow?.entry_symbol || workflowId; }
  partDir(db: any, workflowId: any) { const existing = this.findPartNote(workflowId); return existing ? path.dirname(existing) : path.join(this.dir, safeName(this.partName(db, workflowId))); }
  partNotePath(db: any, workflowId: any) { return this.findPartNote(workflowId) || path.join(this.partDir(db, workflowId), safeName(this.partName(db, workflowId)) + '.md'); }
  stageNotePath(db: any, workflowId: any, stage: any) {
    const found = this.findStageNote(workflowId, stage.id);
    if (found) return found;
    let file = path.join(this.partDir(db, workflowId), safeName(stage.name) + '.md');
    if (file === this.partNotePath(db, workflowId)) file = file.replace(/\.md$/, ' (step).md');
    return file;
  }
  write(file: any, front: any, managed: any, defaultFree?: any) {
    const before = readFile(file), updated = new Date().toISOString();
    const keep = before ? parseNote(before).front.updated || updated : updated;
    let text = mergeNote(before, { front: { ...front, updated: keep }, managed, ...(defaultFree ? { defaultFree } : {}) });
    if (before !== undefined && text !== before) text = mergeNote(before, { front: { ...front, updated }, managed, ...(defaultFree ? { defaultFree } : {}) });
    this.put(file, text);
    return file;
  }
  // Every note Yamori writes goes through here, so the notes watcher can tell Yamori's
  // writes from a person's edit (edited).
  put(file: any, text: any) {
    const written = writeIfChanged(file, text);
    this.seen.set(file, editable(text)!);
    return written;
  }
  // What a person can edit in every note, as it is now: the watcher's starting point.
  remember() {
    this.seen.clear();
    for (const file of listMarkdown(this.dir)) { const now = editable(readFile(file)); if (now !== undefined) this.seen.set(file, now); }
  }
  // Of these changed files, the notes whose name or free text a person changed since this
  // Vault last read or wrote them. Yamori's own writes, from this process or another one
  // (the managed section, `updated:`), are not edits; nor is a note that went away or a new
  // note with no text of a person's in it. Archived notes are not read.
  edited(files: any[]) {
    const out = [];
    for (const file of new Set(files)) {
      if (!String(file).endsWith('.md') || path.relative(this.dir, file).split(path.sep).some(part => part === '_archive' || part === '..')) continue;
      const now = editable(readFile(file)), before = this.seen.get(file);
      if (now === undefined) { this.seen.delete(file); continue; }
      this.seen.set(file, now);
      if (before === undefined ? JSON.parse(now)[1] !== '' : now !== before) out.push(file);
    }
    return out;
  }

  // Rewrite every managed section. Pure file IO; returns the files it owns.
  syncSystem(db: any, graph: any, options = {}) {
    // One read of every note's front matter for the whole sync.
    this.scan = listMarkdown(this.dir).map((file: any) => [file, parseNote(readFile(file)).front]);
    try { return this.syncAll(db, graph, options); } finally { this.scan = undefined; }
  }
  syncAll(db: any, graph: any, { summary = db.meta('system_summary') || '', notes = {}, anatomy = {} }: any = {}) {
    const owned = new Set(), workflows = db.workflows(), links = db.links();
    const name = (id: any) => this.partName(db, id);
    const day = (at: any) => String(at || '').slice(0, 10);
    const status = (change: any) => change.status === 'approved' ? 'kept' : change.status === 'rejected' ? 'rejected' : 'waiting for review';
    const requests = db.requests(200);
    // Code notes: one per file the map uses, so Obsidian's graph shows the real structure.
    const codeFiles: Set<any> = new Set();
    for (const workflow of workflows) for (const step of db.steps(workflow.id)) if (graph.files?.[step.file]) codeFiles.add(step.file);
    const codeNote = (file: any) => path.join(this.dir, 'Code', ...file.split('/')) + '.md';
    const codeLink = (file: any) => linkTo(this.dir, codeNote(file), file.split('/').at(-1));
    // Inside notes: one per class made of parts, those the map's steps use first.
    const stepKeys: any = new Set(workflows.flatMap((workflow: any) => db.steps(workflow.id).map((step: any) => step.file + '#' + step.symbol)));
    const usedAsPart: any = new Set(Object.values(anatomy).flatMap((item: any) => item.layers.map((layer: any) => layer.own).filter(Boolean)));
    const insideKeys = Object.keys(anatomy).filter(key => anatomy[key].layers.some((layer: any) => !layer.op))
      .sort((a, b) => (stepKeys.has(b) - stepKeys.has(a)) || (usedAsPart.has(b) - usedAsPart.has(a)) || a.localeCompare(b)).slice(0, INSIDE_LIMIT);
    const className = (key: any) => key.split('#').pop(), sameName = (name: any) => insideKeys.filter(key => className(key) === name).length > 1;
    const insideFile = (key: any) => this.find((front: any) => front.type === 'inside' && front.class === key) || path.join(this.dir, 'Inside', safeName(className(key) + (sameName(className(key)) ? ' (' + key.split('#')[0].split('/').pop() + ')' : '')) + '.md');
    const insidePath = new Map(insideKeys.map(key => [key, insideFile(key)]));
    const insideLink = (key: any) => insidePath.has(key) ? linkTo(this.dir, insidePath.get(key), className(key)) : '`' + className(key) + '`';
    const insideOfFile = (file: any) => insideKeys.filter(key => key.split('#')[0] === file).sort((a, b) => (anatomy[a].initLine || 0) - (anatomy[b].initLine || 0));
    for (const workflow of workflows) {
      const list = db.stages(workflow.id), partFile = this.partNotePath(db, workflow.id);
      list.forEach((stage: any, index: any) => {
        const steps = db.steps(workflow.id, stage.id), file = this.stageNotePath(db, workflow.id, stage);
        const prev = list[index - 1], next = list[index + 1];
        const code = steps.map((step: any) => '> - ' + (step.what ? step.what + ': ' : '') + '`' + step.symbol + '` in ' + codeLink(step.file) + ' · ' + codeLinks(step.file, step.line_start, this.obsidian ? this.root : undefined)).join('\n');
        // History writes itself: changes found in the code, your decisions, what you asked for.
        const history = [
          ...db.changes(workflow.id, { stageId: stage.id }).map((change: any) => ({ at: change.decided_at || change.at, text: change.summary + ' (' + status(change) + (change.why ? ': ' + change.why.replace(/\n+/g, ' ') : '') + ')' })),
          ...requests.filter((request: any) => request.targets.some((target: any) => target.part === workflow.id && target.stage === stage.id)).map((request: any) => ({ at: request.at, text: 'You asked: “' + request.intent.replace(/\n+/g, ' ') + '” (' + request.outcome + ')' }))
        ].sort((x, y) => x.at < y.at ? 1 : -1).slice(0, 12);
        const managed = [
          '# ' + stage.name, '',
          'Step ' + (index + 1) + ' of ' + list.length + ' in ' + linkTo(this.dir, partFile, name(workflow.id)), '',
          stage.gist ? '**What it does:** ' + stage.gist : '',
          '**Takes:** ' + (stage.input || '—') + ' → **Gives:** ' + (stage.output || '—'),
          [prev ? '**Before:** ' + linkTo(this.dir, this.stageNotePath(db, workflow.id, prev), prev.name) : '', next ? '**Next:** ' + linkTo(this.dir, this.stageNotePath(db, workflow.id, next), next.name) : ''].filter(Boolean).join(' · '), '',
          steps.some((step: any) => step.what) ? '**How:**\n' + howList(steps) + '\n' : '',
          '**Files:** ' + [...new Set(steps.map((step: any) => step.file))].map(codeLink).join(' · '), '',
          history.length ? '## History\n\n' + history.map(item => '- ' + day(item.at) + ' · ' + item.text).join('\n') + '\n' : '',
          '> [!note]- Where this is in the code', code || '> (no code linked)', '',
          '_Yamori writes and updates everything above. Add a rule below only if you want one; your agents read it._'
        ].join('\n').replace(/\n{3,}/g, '\n\n');
        // A name the founder typed in Obsidian that Yamori has not applied yet (it differs
        // from both the map and what Yamori last wrote) stays; the next rename check
        // turns it into a pinned name. Never overwrite it here.
        const metaKey = 'vault:name:' + workflow.id + ':' + stage.id, written = db.meta(metaKey);
        const typed = fs.existsSync(file) ? parseNote(readFile(file)).front.name : undefined;
        const pending = typeof typed === 'string' && typed.trim() && written !== undefined && typed.trim() !== written && typed.trim() !== stage.name ? typed.trim() : undefined;
        this.write(file, { type: 'step', part: name(workflow.id), workflow: workflow.id, stage_id: stage.id, name: pending || stage.name }, managed);
        // A name still to apply stays an edit to the watcher, whose event may come after this write.
        if (pending) this.seen.set(file, '');
        // Only when it moved: every write is a commit the other Yamoris notice.
        else if (written !== stage.name) db.setMeta(metaKey, stage.name);
        owned.add(file);
      });
      const uses = links.filter((link: any) => link.from === workflow.id).map((link: any) => '- It ' + link.label + ' ' + linkTo(this.dir, this.partNotePath(db, link.to), name(link.to)));
      const usedBy = links.filter((link: any) => link.to === workflow.id).map((link: any) => '- ' + linkTo(this.dir, this.partNotePath(db, link.from), name(link.from)) + ' ' + link.label + ' it');
      const flow = list.length ? '```mermaid\nflowchart LR\n' + list.map((stage: any, index: any) => '  s' + index + '["' + mermaidText((index + 1) + '. ' + stage.name) + '"]\n').join('') + list.slice(1).map((_: any, index: any) => '  s' + index + ' --> s' + (index + 1) + '\n').join('') + '```\n' : '';
      const managed = ['# ' + name(workflow.id), '',
        workflow.summary || '', '',
        flow,
        '## Steps', '',
        ...list.map((stage: any, index: any) => (index + 1) + '. ' + linkTo(this.dir, this.stageNotePath(db, workflow.id, stage), stage.name) + (stage.gist ? ': ' + stage.gist : '')), '',
        uses.length || usedBy.length ? '## Works with\n\n' + [...uses, ...usedBy].join('\n') + '\n' : '',
        (() => { const keys = [...new Set(db.steps(workflow.id).flatMap((step: any) => insideOfFile(step.file)))].slice(0, 12); return keys.length ? '## What its classes are made of\n\n' + keys.map((key: any) => '- ' + insideLink(key) + (anatomy[key].doc ? ': ' + anatomy[key].doc : '')).join('\n') + '\n' : ''; })(),
        '_Starts at `' + workflow.entry_symbol + '` in ' + codeLink(workflow.entry_file) + '._'].join('\n').replace(/\n{3,}/g, '\n\n');
      this.write(partFile, { type: 'part', workflow: workflow.id, name: name(workflow.id) }, managed);
      owned.add(partFile);
      if (graph.files?.[workflow.entry_file]) codeFiles.add(workflow.entry_file);
    }
    // Code notes: what each file is for, where it is used, what it uses.
    const edges = graph.edges || [];
    for (const file of [...codeFiles].sort().slice(0, 600)) {
      const note = notes?.files?.[file];
      const where = [];
      for (const workflow of workflows) for (const stage of db.stages(workflow.id)) if (db.steps(workflow.id, stage.id).some((step: any) => step.file === file)) where.push('- ' + linkTo(this.dir, this.stageNotePath(db, workflow.id, stage), name(workflow.id) + ' › ' + stage.name));
      const usesFiles = [...new Set(edges.filter((edge: any) => edge.from === file).map((edge: any) => edge.to))].filter(other => codeFiles.has(other));
      const usedByFiles = [...new Set(edges.filter((edge: any) => edge.to === file).map((edge: any) => edge.from))].filter(other => codeFiles.has(other));
      const managed = ['# ' + file.split('/').at(-1), '', '`' + file + '` · ' + codeLinks(file, 1, this.obsidian ? this.root : undefined), '',
        note?.purpose || '', note?.role ? '_' + note.role + '_' : '', '',
        where.length ? '## Used in\n\n' + where.join('\n') + '\n' : '',
        usesFiles.length ? '## Uses\n\n' + usesFiles.map(other => '- ' + codeLink(other)).join('\n') + '\n' : '',
        usedByFiles.length ? '## Used by\n\n' + usedByFiles.map(other => '- ' + codeLink(other)).join('\n') + '\n' : '',
        insideOfFile(file).length ? '## Classes\n\n' + insideOfFile(file).map(key => '- ' + insideLink(key)).join('\n') + '\n' : ''].join('\n').replace(/\n{3,}/g, '\n\n');
      owned.add(this.write(codeNote(file), { type: 'file', path: file }, managed, '\n'));
    }
    // Inside notes: the diagram, the flow step by step, the parts, where it is used.
    const words = flowWords();
    const stepWhat = (key: any) => { const [file, symbol] = [key.split('#')[0], className(key)]; for (const workflow of workflows) { const step = db.steps(workflow.id).find((item: any) => item.file === file && item.symbol === symbol && item.what); if (step) return step.what; } return ''; };
    const madeOf = (key: any) => { const types = (anatomy[key]?.layers || []).filter((layer: any) => !layer.op && !layer.unused).map((layer: any) => layer.type); return types.length ? 'Made of ' + [...new Set(types)].join(', ') + '.' : ''; };
    const whatOf = (layer: any) => (layer.own && stepWhat(layer.own)) || layer.doc || layer.plain || (layer.own ? madeOf(layer.own) : '');
    const args = (layer: any) => layer.args?.length ? ' (' + layer.args.map((arg: any) => (arg.name ? arg.name + '=' : '') + (arg.value ?? arg.code)).join(', ') + ')' : '';
    for (const key of insideKeys) {
      const item = anatomy[key], file = key.split('#')[0], name = className(key), flow = item.flow || { nodes: [], edges: [] };
      // A link to one line, named by the line: [model.py:177](vscode://…).
      const lineLink = (line: any) => codeLinks(file, line, this.obsidian ? this.root : undefined).split(' · ')[0]!.replace('[open]', '[' + file!.split('/').pop() + ':' + line + ']');
      const graphOf = words.links(flow), at = (node: any) => node.line ? ' · ' + lineLink(node.line) : '';
      const containers = insideKeys.filter(other => anatomy[other].layers.some((layer: any) => layer.own === key));
      const managed = ['# Inside ' + name, '',
        '`' + key.split('#')[0] + '` · ' + codeLink(file) + (item.initLine ? ' · ' + codeLinks(file, item.initLine, this.obsidian ? this.root : undefined) : ''), '',
        stepWhat(key) || item.doc || madeOf(key), '',
        flow.order ? '_Only the order its parts are used in is known here, not what feeds what._' : (item.runs ? '_Read from `' + item.runs + '()`: arrows show what feeds what, circles are where two paths join._' : ''),
        item.defaults?.length ? '_Numbers use ' + item.defaults.join(', ') + '; a run can pass other values._' : '', '',
        flow.nodes.length > 1 ? insideDiagram(item) : '',
        flow.nodes.length > 1 ? '## Step by step\n\n' + flow.nodes.map((node: any, index: any) => (index + 1) + '. ' + words.sentence(item, node, { name, whatOf, graph: graphOf }) + at(node)).join('\n') + '\n' : '',
        '## Parts\n\n' + item.layers.filter((layer: any) => !layer.op).map((layer: any) => '- **' + layer.name + '** · ' + (layer.own ? insideLink(layer.own) : '`' + layer.type + '`') + args(layer) + (layer.repeat ? ' × ' + words.times(layer) : '') + (whatOf(layer) ? ': ' + whatOf(layer) : '') + (layer.unused ? ' _(not used by ' + (item.runs || 'its main method') + ')_' : '') + (layer.line ? ' · ' + lineLink(layer.line) : '')).join('\n') + '\n',
        containers.length ? '## Part of\n\n' + containers.map(other => '- ' + insideLink(other) + ' (as ' + anatomy[other].layers.filter((layer: any) => layer.own === key).map((layer: any) => '`' + layer.name + '`').join(', ') + ')').join('\n') + '\n' : '',
        '_Yamori reads this from the code (no AI) and updates it when the code changes._'].join('\n').replace(/\n{3,}/g, '\n\n');
      owned.add(this.write(insidePath.get(key), { type: 'inside', class: key, name }, managed, '\n'));
    }
    // The system note: what it does, a diagram, the parts, and what happened lately.
    const view = workflows.map((workflow: any, index: any) => ({ id: workflow.id, key: 'p' + index }));
    const key = (id: any) => view.find((item: any) => item.id === id)?.key;
    const diagram = workflows.length ? '```mermaid\nflowchart LR\n' + workflows.map((workflow: any) => '  ' + key(workflow.id) + '["' + mermaidText(name(workflow.id)) + '"]').join('\n') + '\n' +
      links.filter((link: any) => key(link.from) && key(link.to)).map((link: any) => '  ' + key(link.from) + ' -- "' + mermaidText(link.label || 'uses') + '" --> ' + key(link.to) + '\n').join('') + '```\n' : '';
    const recent = [
      ...workflows.flatMap((workflow: any) => db.changes(workflow.id).map((change: any) => ({ at: change.decided_at || change.at, text: name(workflow.id) + ' › ' + (db.stage(workflow.id, change.stage_id)?.name || change.stage_id) + ': ' + change.summary + ' (' + status(change) + ')' }))),
      ...requests.map((request: any) => ({ at: request.at, text: 'You asked: “' + request.intent.replace(/\n+/g, ' ') + '” (' + request.outcome + ')' }))
    ].sort((x, y) => x.at < y.at ? 1 : -1).slice(0, 15);
    const managed = ['# How ' + this.repo + ' works', '', summary || '', '',
      diagram,
      '## Parts', '',
      ...workflows.map((workflow: any) => '- ' + linkTo(this.dir, this.partNotePath(db, workflow.id), name(workflow.id)) + (workflow.summary ? ': ' + workflow.summary : '')), '',
      links.length ? '## How they work together\n\n' + links.map((link: any) => '- ' + linkTo(this.dir, this.partNotePath(db, link.from), name(link.from)) + ' ' + link.label + ' ' + linkTo(this.dir, this.partNotePath(db, link.to), name(link.to))).join('\n') + '\n' : '',
      recent.length ? '## Lately\n\n' + recent.map(item => '- ' + day(item.at) + ' · ' + item.text).join('\n') + '\n' : '',
      '_Yamori writes and updates everything above. Rules you add below apply to every change; your agents read them._'].join('\n').replace(/\n{3,}/g, '\n\n');
    owned.add(this.write(this.systemFile(), { type: 'system', repo: this.repo }, managed));
    this.archiveOrphans(owned);
    return [...owned];
  }
  // Kept for callers that sync one workflow: the whole system is cheap to write.
  syncWorkflow(db: any, graph: any) { return this.syncSystem(db, graph); }
  // Generated notes Yamori no longer writes move to _archive/. Nothing is deleted;
  // notes you created yourself (no managed section) are never touched.
  archiveOrphans(owned: any) {
    const moved = [];
    for (const file of listMarkdown(this.dir)) {
      if (owned.has(file) || file.startsWith(path.join(this.dir, 'Changes') + path.sep)) continue;
      const parsed = parseNote(readFile(file));
      if (!GENERATED.has(parsed.front.type) || parsed.managed === undefined) continue;
      const target = path.join(this.dir, '_archive', path.relative(this.dir, file));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(file, fs.existsSync(target) ? target.replace(/\.md$/, ' ' + Date.now() + '.md') : target);
      this.seen.delete(file);
      moved.push(file);
    }
    // Folders left empty by a move go too.
    for (const entry of fs.readdirSync(this.dir, { withFileTypes: true })) if (entry.isDirectory() && entry.name !== '_archive') removeEmpty(path.join(this.dir, entry.name));
    return moved;
  }

  // --- reading the free sections (zero model calls) ---
  stageNotes(workflowId: any, stageId: any) {
    const file = this.findStageNote(workflowId, stageId);
    return file ? { text: freeText(parseNote(readFile(file))), file } : { text: '', file: undefined };
  }
  systemNotes() { const text = readFile(this.systemFile()); return text === undefined ? '' : freeText(parseNote(text)); }
  partNotes(workflowId: any) { const file = this.findPartNote(workflowId); return file ? freeText(parseNote(readFile(file))) : ''; }
  // Everything an agent must respect for one step: system, part and step notes.
  constraints(workflowId: any, stageId: any) {
    return [['Whole system', this.systemNotes()], ['This part', this.partNotes(workflowId)], ['This step', this.stageNotes(workflowId, stageId).text]].filter(([, text]) => text).map(([label, text]) => label + ':\n' + text).join('\n\n');
  }
  // A rename in a note's front matter becomes a pinned override.
  renames(db: any, workflowId: any) {
    const out = [];
    for (const file of listMarkdown(this.dir)) {
      const front: any = parseNote(readFile(file)).front;
      if (!['step', 'stage'].includes(front.type) || front.workflow !== workflowId || typeof front.name !== 'string' || !front.name.trim()) continue;
      const stage = db.stage(workflowId, front.stage_id), written = db.meta('vault:name:' + workflowId + ':' + front.stage_id);
      if (stage && written !== undefined && front.name.trim() !== written && front.name.trim() !== stage.name) out.push({ stageId: stage.id, name: front.name.trim() });
    }
    return out;
  }
  appendTo(file: any, text: any, author: any, at: any) {
    const clean = String(text || '').replace(/\r/g, '').trim().slice(0, MAX_NOTE);
    if (!clean) throw new Error('Write a note first.');
    let current = readFile(file);
    if (!new RegExp('^' + NOTES_HEADING + '\\s*$', 'm').test(parseNote(current).after)) current = current!.replace(/\s*$/, '\n\n' + NOTES_HEADING + '\n');
    const lines = clean.split('\n');
    const entry = '- ' + at.toISOString().slice(0, 10) + ' · ' + String(author).replace(/[\n\r]/g, ' ').slice(0, 60) + ': ' + lines[0] + (lines.length > 1 ? '\n' + lines.slice(1).map(line => '  ' + line).join('\n') : '');
    this.put(file, current!.replace(/\s*$/, '\n') + entry + '\n');
    return file;
  }
  // Append to a step's notes (the card's note box, or MCP add_note).
  addNote(db: any, workflowId: any, stageId: any, text: any, { author = 'You', at = new Date() }: any = {}) {
    if (!db.stage(workflowId, stageId)) throw new Error(`No step "${stageId}" in "${workflowId}".`);
    let file = this.findStageNote(workflowId, stageId);
    if (!file) { this.syncSystem(db, { files: {} }); file = this.findStageNote(workflowId, stageId); }
    const written = this.appendTo(file, text, author, at);
    // Other processes (the open map, other agents) hear about it through the store's events.
    db.noteAdded?.(workflowId, stageId);
    return written;
  }
  addSystemNote(db: any, text: any, { author = 'You', at = new Date() }: any = {}) {
    if (!fs.existsSync(this.systemFile())) this.syncSystem(db, { files: {} });
    const written = this.appendTo(this.systemFile(), text, author, at);
    db.noteAdded?.(null, null);
    return written;
  }
  // Adds one entry to the day's log.
  log(at: Date, entry: string) {
    const day = at.toISOString().slice(0, 10), file = path.join(this.dir, 'Changes', day + '.md'), before = readFile(file);
    this.put(file, logNote(before, day, [...(before === undefined ? [] : logParts(parseNote(before)).entries), entry]));
    return file;
  }
  // What you asked for, in the day's log.
  appendRequest(db: any, request: any, { at = new Date() }: any = {}) {
    const where = (request.targets || []).map((target: any) => target.file ? target.file : this.partName(db, target.part) + (target.stage ? ' › ' + (db.stage(target.part, target.stage)?.name || target.stage) : '')).join(', ');
    return this.log(at, '- ' + at.toISOString().slice(11, 16) + ' · You asked: “' + String(request.intent).replace(/\n+/g, ' ') + '”' + (where ? ' in ' + where : '') + '. **' + request.outcome[0].toUpperCase() + request.outcome.slice(1) + '.**' + (request.files?.length ? '\n  - Files: ' + request.files.join(', ') : ''));
  }
  // The change log in plain words: what changed, where, the decision and why.
  // recorded: a change the map settled as it read it (there is no review queue): no decision word.
  appendChange(db: any, change: any, { at = new Date(), recorded = false }: any = {}) {
    const stage = db.stage(change.workflow_id, change.stage_id) || { id: change.stage_id, name: change.stage_id };
    const where = this.partName(db, change.workflow_id) + ' › ' + linkTo(this.dir, this.stageNotePath(db, change.workflow_id, stage), stage.name);
    return this.log(at, '- ' + at.toISOString().slice(11, 16) + ' · ' + where + ': ' + String(change.summary).replace(/\n+/g, ' ') + (recorded ? '' : ' **' + (change.status === 'approved' ? 'Approved' : change.status === 'rejected' ? 'Rejected' : change.status) + '.**') +
      (change.why ? '\n  - Why: ' + change.why.replace(/\n+/g, ' ') : ''));
  }
}
function removeEmpty(dir: any) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) if (entry.isDirectory()) removeEmpty(path.join(dir, entry.name));
  try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* Not empty. */ }
}

export { allowedNotesDir, Vault, vaultRoot, parseNote, mergeLogs, mergeNote, freeText, personText, safeName, START, END, codeLinks };
