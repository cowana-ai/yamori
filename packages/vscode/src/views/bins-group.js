'use strict';
// Pure helpers for the bins map (docs/specs/bins-map-ui-spec.md §3, §4), kept free of
// the DOM so they can be tested alone: how many bins a level shows (grouping), where
// they sit (the grid) and how a bin fills the canvas (the fit). The webview gets them
// through stagesClient().

// Soft and hard caps by the level whose children are counted (§3).
const BIN_CAPS = { system: { soft: 9, hard: 12 }, job: { soft: 9, hard: 12 }, stage: { soft: 12, hard: 16 }, step: { soft: 8, hard: 12 } };

// items: [{ key, title, pending?, here?, pinned?, stale?, file? }] in flow order.
// Returns { visible: (item | group)[], groups }. Under the soft cap: the items as they
// are. Over it: pending, here, pinned and stale items (in that order), then the earliest,
// stay first-class while they fit; every run of the others between them becomes one
// group bin ("Stages 8–11", "4 steps in model.py", "3 more jobs"), so that visible ≤ hard
// (and ≤ soft when it can be). The only pending or here item is never inside a group.
// Group keys depend on membership only, so a mark does not jump while rev holds.
function groupBins(items, { soft = 9, hard = 12, level = 'job', noun } = {}) {
  const list = (items || []).map((item, index) => ({ item, index }));
  if (list.length <= soft) return { visible: list.map(entry => entry.item), groups: [] };
  const words = { system: ['job', 'jobs', 'Jobs'], job: ['stage', 'stages', 'Stages'], stage: ['step', 'steps', 'Steps'], step: ['step', 'steps', 'Steps'] }[level] || ['item', 'items', 'Items'];
  const [one, many, Many] = noun || words;
  const kept = new Set();
  // Runs of not-kept items, in flow order.
  const runs = () => { const out = []; let run; for (const entry of list) { if (kept.has(entry.index)) { run = undefined; continue; } if (!run) out.push(run = []); run.push(entry); } return out; };
  // A run of one stays an item: a group of one says nothing.
  const count = () => kept.size + runs().length;
  // keep: a stop of the process on screen (map/flow), shown by name like the bin you are in.
  const rank = entry => entry.item.pending ? 0 : entry.item.here || entry.item.keep ? 1 : entry.item.pinned ? 2 : entry.item.stale ? 3 : 4;
  const order = list.slice().sort((a, b) => rank(a) - rank(b) || a.index - b.index);
  const must = entry => (entry.item.pending || entry.item.here || entry.item.keep) && kept.size < hard - 1;
  for (const entry of order) {
    kept.add(entry.index);
    if (must(entry)) continue;
    if (count() > soft) { kept.delete(entry.index); if (rank(entry) === 4) break; }
  }
  // Too many runs between kept items: merge neighbouring runs (and the kept items
  // between them that are not pending or here) until it fits the hard cap.
  let groupsOf = runs();
  while (kept.size + groupsOf.length > hard && groupsOf.length > 1) {
    let best = 0, gap = Infinity;
    for (let i = 0; i + 1 < groupsOf.length; i++) { const d = groupsOf[i + 1][0].index - groupsOf[i].at(-1).index; if (d < gap) { gap = d; best = i; } }
    const from = groupsOf[best][0].index, to = groupsOf[best + 1].at(-1).index;
    for (const entry of list) if (entry.index > from && entry.index < to && !entry.item.pending && !entry.item.here && !entry.item.keep) kept.delete(entry.index);
    groupsOf = runs();
  }
  const groups = groupsOf.filter(run => run.length > 1).map(run => {
    const members = run.map(entry => entry.item), files = [...new Set(members.map(item => item.file).filter(Boolean))];
    const first = run[0].index + 1, last = run.at(-1).index + 1;
    const label = level === 'job' ? Many + ' ' + first + '–' + last
      : files.length === 1 && level !== 'system' ? members.length + ' ' + many + ' in ' + files[0].split('/').pop()
        : members.length + ' more ' + (members.length === 1 ? one : many);
    return { key: 'group:' + level + ':' + members[0].key + '+' + members.length, group: true, level, title: label, members, first, last,
      why: files.length === 1 && level !== 'system' && level !== 'job' ? 'same file' : 'next to each other in the flow',
      pending: members.reduce((n, item) => n + (Number(item.pending) || 0), 0), stale: members.filter(item => item.stale).length, here: members.some(item => item.here) };
  });
  const groupAt = new Map(groups.map(group => [group.members[0].key, group])), inGroup = new Set(groups.flatMap(group => group.members.map(item => item.key)));
  const visible = [];
  for (const entry of list) {
    if (groupAt.has(entry.item.key)) visible.push(groupAt.get(entry.item.key));
    else if (!inGroup.has(entry.item.key)) visible.push(entry.item);
  }
  return { visible, groups };
}

// Where n bins sit in a box (w × h, screen pixels at this level): columns chosen so a
// cell is close to the aspect wanted (wide rows for steps), at most maxCols (3 for up
// to 9 stages, as gridLayout); cells no larger than max, the grid centred. Returns the
// cells in reading order and the columns.
// minW: no more columns than keep each card at least that wide (one column always fits).
function binGrid(n, w, h, { aspect = 1.7, gap = 20, maxCols = 4, maxW = 640, maxH = 400, minH = 56, minW = 0 } = {}) {
  if (!n) return { cols: 0, rows: 0, cells: [] };
  const size = cols => {
    const rows = Math.ceil(n / cols), room = (h - gap * (rows - 1)) / rows;
    const cw = Math.min(maxW, (w - gap * (cols - 1)) / cols), ch = Math.min(room, maxH, cw / aspect * 1.35);
    return { cols, rows, cw, ch, room };
  };
  let best, score = Infinity;
  for (let cols = 1; cols <= Math.min(n, maxCols); cols++) {
    const option = size(cols);
    if (option.cw <= 0 || option.room <= 0 || (cols > 1 && option.cw < minW)) continue;
    const value = Math.abs(Math.log(option.cw / option.ch / aspect)) + 0.12 * (option.cols * option.rows - n) / n + (option.room < minH ? 3 + (minH - option.room) / minH : 0);
    if (value < score) { score = value; best = option; }
  }
  best ||= size(Math.min(n, maxCols));
  const { cols, rows, cw, ch } = best;
  const gridW = cols * cw + (cols - 1) * gap, gridH = rows * ch + (rows - 1) * gap;
  const x0 = Math.max(0, (w - gridW) / 2), y0 = Math.max(0, Math.min((h - gridH) / 2, h * 0.08));
  const cells = Array.from({ length: n }, (_, index) => ({ x: x0 + (index % cols) * (cw + gap), y: y0 + Math.floor(index / cols) * (ch + gap), w: cw, h: ch, col: index % cols, row: Math.floor(index / cols) }));
  return { cols, rows, cells };
}

// A rectangle of the given aspect fitted in the canvas (w × h) with padding, centred:
// the bin you enter fills the canvas this way (spec §4, padding 32 as fit).
function fitRect(aspect, w, h, padding = 32) {
  const roomW = Math.max(1, w - padding * 2), roomH = Math.max(1, h - padding * 2);
  const rw = Math.min(roomW, roomH * aspect), rh = rw / aspect;
  return { x: (w - rw) / 2, y: (h - rh) / 2, w: rw, h: rh };
}

// One pseudocode line as coloured tokens (no DOM): section keys (PURPOSE:, STEPS:), flow
// words (IF, FOR EACH, RETURN), calls (name(…)), names (snake_case, camelCase, a.b,
// `name:` keys), types (GPTConfig, int, None), strings, numbers, operators and # notes.
// Math in $…$ keeps its text, set apart. Kinds: key, flow, out, fn, var, type, str, num,
// op, note, math, or '' for words.
function pseudoTokens(line) {
  const text = String(line ?? '');
  const out = [];
  const push = (value, kind) => { if (!value) return; const last = out[out.length - 1]; if (last && last.kind === kind) last.text += value; else out.push({ text: value, kind }); };
  const CODEY = /(\b[A-Z]{2,}(?: [A-Z]{2,})*:(?=\s|$))|(@?\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?=\())|(\b[A-Za-z_]\w*(?=:\s))|(@?\b(?:[a-z]\w*_\w+|_\w+|[a-z]+[A-Z]\w*|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\b)|(\b(?:(?=[A-Za-z0-9]*[a-z])[A-Z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*|int|float|bool|str|dict|list|tuple|None|True|False|Tensor)\b)|(->|=>|→|==|!=|<=|>=|\+=|-=|\*\*|[=<>+*/%])/g;
  const refine = part => {
    let at = 0;
    for (const match of part.matchAll(CODEY)) {
      if (match.index > at) push(part.slice(at, match.index), '');
      push(match[0], match[1] ? 'key' : match[2] ? 'fn' : match[3] ? 'key' : match[4] ? 'var' : match[5] ? 'type' : 'op');
      at = match.index + match[0].length;
    }
    if (at < part.length) push(part.slice(at), '');
  };
  // A quoted string starts and ends outside a word: the apostrophes in "PyTorch's state.
  // The caller's" are not a string.
  const BIG = /("(?:\\.|[^"\\])*"|(?<![A-Za-z0-9])'(?:\\.|[^'\\\n])*'(?![A-Za-z0-9])|`[^`]*`|\s#.*$|^\s*#.*$|\/\/.*$|\$[^$\n]+\$|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|(?:^\s*(?:[-*•]\s+|\d+[.)]\s+)?)?\b(?:FOR\s+EACH|IF|OTHERWISE|ELSE\s+IF|ELSE|WHILE|REPEAT|UNTIL|WHEN|THEN|AND|OR|NOT|BREAK|CONTINUE|STOP|RETURN|YIELD|PRINT|OUTPUT|RAISE)\b)/gi;
  const refineWord = (word, kind) => kind ? push(word, kind) : refine(word);
  let at = 0;
  for (const match of text.matchAll(BIG)) {
    if (match.index > at) refine(text.slice(at, match.index));
    const value = match[0];
    const lead = /^(\s*(?:[-*•]\s+|\d+[.)]\s+)?)/.exec(value)?.[1] || '';
    const word = value.slice(lead.length);
    const kind = /^\s*(#|\/\/)/.test(value) ? 'note' : /^["'`]/.test(value) ? 'str' : /^\$/.test(value) ? 'math' : /^\d/.test(value) ? 'num'
      : /^(RETURN|YIELD|PRINT|OUTPUT|RAISE|STOP|BREAK|CONTINUE)$/i.test(word.trim()) ? 'out' : 'flow';
    // A flow word counts in capitals anywhere, or as the first word of a step ("- If …").
    if (kind === 'flow' || kind === 'out') { push(lead, ''); refineWord(word, word === word.toUpperCase() || match.index === 0 || lead ? kind : ''); }
    else push(kind === 'math' ? value.slice(1, -1) : value, kind);
    at = match.index + value.length;
  }
  if (at < text.length) refine(text.slice(at));
  return out;
}

module.exports = { BIN_CAPS, groupBins, binGrid, fitRect, pseudoTokens };
