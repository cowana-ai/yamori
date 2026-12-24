'use strict';
// The plan's canvas: its files and ideas laid out, for the map's Plan view.
// Conservative display hints for cached plans: mixed or unclear actions are changes.
function proposalKind(steps) {
  const kinds = (Array.isArray(steps) ? steps : [steps]).filter(Boolean).map(step => {
    const title = String(step.title || '').trim(), change = String(step.change || '').trim();
    const action = /^(?:add|create|introduce|append|implement|new|remove|delete|drop|eliminate)\b/i.test(title) ? title : change;
    if (/^(?:add|create|introduce|append|implement|new)\b/i.test(action) && !/\b(?:remove|delete|drop|refactor|replace)\b/i.test(change)) return 'add';
    if (/^(?:remove|delete|drop|eliminate)\b/i.test(action) && !/\b(?:add|create|replace|refactor)\b/i.test(change)) return 'remove';
    return 'change';
  });
  return kinds.length && kinds.every(kind => kind === kinds[0]) ? kinds[0] : 'change';
}


// Compare cached pseudocode locally. Removed text is never repeated in the reader.
function planPseudocodeDiff(text, step = {}) {
  const lines = String(text || '').split(/\r?\n/).map(text => ({ text, change: '' }));
  const key = text => text.replace(/^L\d+(?:[–-]\d+)?\s+/, '').trim().replace(/\s+/g, ' ');
  const next = lines.filter(line => key(line.text)), old = String(step.before || '').split(/\r?\n/).map(key).filter(Boolean);
  if (step.newFile || !old.length) {
    const change = step.newFile || proposalKind(step) === 'add' ? 'add' : 'change';
    for (const line of next) line.change = change;
    return { lines, removed: 0 };
  }
  // Bounded by cached preview size, not by the size of a source file.
  const keys = next.map(line => key(line.text));
  const table = Array.from({ length: old.length + 1 }, () => new Uint16Array(keys.length + 1));
  for (let i = old.length - 1; i >= 0; i--) for (let j = keys.length - 1; j >= 0; j--) table[i][j] = old[i] === keys[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  let i = 0, j = 0, deleted = 0, removed = 0, pending = [];
  const flush = () => {
    for (const line of pending) line.change = deleted ? 'change' : 'add';
    removed += Math.max(0, deleted - pending.length); deleted = 0; pending = [];
  };
  while (i < old.length || j < keys.length) {
    if (i < old.length && j < keys.length && old[i] === keys[j]) { flush(); i++; j++; }
    else if (i < old.length && (j === keys.length || table[i + 1][j] >= table[i][j + 1])) { deleted++; i++; }
    else pending.push(next[j++]);
  }
  flush(); return { lines, removed };
}

// Connections are grounded in saved changes and exact file references, not inferred semantics.
function planIdeaGraph(plan, knownFiles = []) {
  const modified = [...new Set((plan?.steps || []).map(step => step.file))];
  const known = [...new Set([...modified, ...knownFiles])], byBase = new Map();
  for (const file of known) { const base = file.split('/').at(-1); byBase.set(base, [...(byBase.get(base) || []), file]); }
  const groups = new Map();
  for (const step of plan?.steps || []) {
    if (step.status === 'skipped' || plan.dismissed?.includes(step.file)) continue;
    const title = String(step.title || step.change || 'Explore change').trim();
    const key = title.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
    if (!groups.has(key)) groups.set(key, { id: step.id, title, steps: [], files: [] });
    const group = groups.get(key); group.steps.push(step); group.files.push(step.file);
    const text = [step.title, step.change, step.why].join(' ');
    for (const file of known) {
      const base = file.split('/').at(-1), names = [file, ...(byBase.get(base).length === 1 ? [base] : [])];
      if (names.some(name => new RegExp('(^|[^A-Za-z0-9_./-])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^A-Za-z0-9_./-]|[.,;:!?](?:\\s|$))').test(text))) group.files.push(file);
    }
  }
  const ideas = [...groups.values()].map(group => ({ ...group, files: [...new Set(group.files)], kind: proposalKind(group.steps), reuse: /^(reuse|keep|preserve|retain)\b/i.test(group.title) }));
  const files = [...new Set([...modified, ...ideas.flatMap(idea => idea.files)])].map(id => ({ id, count: (plan.steps || []).filter(step => step.file === id).length, changed: modified.includes(id) }));
  return { ideas, files };
}
function planFilePathLines(file) {
  const lines = []; let remaining = String(file);
  while (remaining.length > 30) {
    const slash = remaining.lastIndexOf('/', 29), cut = slash >= 8 ? slash + 1 : 30;
    lines.push(remaining.slice(0, cut)); remaining = remaining.slice(cut);
  }
  if (remaining) lines.push(remaining);
  return lines.length ? lines : ['.'];
}
function planFileHeight(file) { return 66 + planFilePathLines(file).length * 14; }
function planCanvasLayout(graph, { expanded, offsets = {}, ideaOffsets = {} } = {}) {
  const files = {}, ideas = {}, occupied = [], columns = graph.files.length <= 4 ? 2 : 3;
  const expandedIndex = graph.files.findIndex(file => file.id === expanded), expandedRow = Math.floor(expandedIndex / columns);
  const extra = expandedIndex < 0 ? 0 : graph.files[expandedIndex].count * 48 + 12;
  graph.files.forEach((file, index) => {
    const row = Math.floor(index / columns), manual = offsets[file.id];
    const preceding = Array.from({ length: row }, (_, r) => Math.max(250, ...graph.files.slice(r * columns, (r + 1) * columns).map(f => planFileHeight(f.id) + 120))).reduce((a, b) => a + b, 0);
    const rect = { x: manual?.x ?? 120 + index % columns * 360, y: manual?.y ?? 160 + preceding + (expandedIndex >= 0 && row > expandedRow ? extra : 0), w: 240, h: planFileHeight(file.id) + (file.id === expanded ? extra : 0) };
    files[file.id] = rect; occupied.push(rect);
  });
  const overlaps = rect => occupied.some(other => rect.x < other.x + other.w + 18 && rect.x + rect.w + 18 > other.x && rect.y < other.y + other.h + 18 && rect.y + rect.h + 18 > other.y);
  for (const idea of graph.ideas) {
    if (ideaOffsets[idea.id]) { ideas[idea.id] = { ...ideaOffsets[idea.id], w: 240, h: 54 }; occupied.push(ideas[idea.id]); continue; }
    const related = idea.files.map(file => files[file]).filter(Boolean);
    const cx = related.reduce((sum, file) => sum + file.x + file.w / 2, 0) / related.length;
    const cy = related.reduce((sum, file) => sum + file.y + file.h / 2, 0) / related.length;
    let chosen;
    for (let ring = 0; !chosen && ring < 40; ring++) {
      for (const dy of [-100 - ring * 78, 112 + ring * 78]) {
        for (const dx of [0, -260, 260, -520, 520]) {
          const rect = { x: cx - 120 + dx, y: cy + dy - 27, w: 240, h: 54 };
          if (!overlaps(rect)) { chosen = rect; break; }
        }
        if (chosen) break;
      }
    }
    chosen ||= { x: cx - 120, y: cy - 3400, w: 240, h: 54 };
    ideas[idea.id] = chosen; occupied.push(chosen);
  }
  return { files, ideas };
}

module.exports = { proposalKind, planPseudocodeDiff, planIdeaGraph, planFilePathLines, planFileHeight, planCanvasLayout };
