'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { diffArrays } = require('../vendor/diff.min.cjs');
const { hash, lowerView, parseResult, PROMPT_FORMAT_VERSION, FLOW_FORMAT_VERSION } = require('../engine/engine.cjs');
// Schema of the on-disk explanation record. Newer builds reject records above
// this. Records from schema 1 stay readable: the explanation payload did not
// change, and a missing promptVersion means PROMPT_FORMAT_VERSION.
const CACHE_SCHEMA_VERSION = 2;
const CACHE_SCHEMA_MIN = 1;
// Explanation files plus saved name-flows. Drafts, revisions and project maps
// are not counted; they are removed by Yamori: Clear Cached Explanations.
const CACHE_BYTE_LIMIT = 64 * 1024 * 1024;
const linesOf = text => text.replace(/\r\n/g, '\n').split('\n');

// Dates are the cheap signal; content determines whether an explanation is old.
// Myers alignment is bounded so a large rewrite cannot freeze the editor.
function linePlan(before, after) {
  const old = linesOf(before), next = linesOf(after);
  const parts = diffArrays(old, next, { timeout: 100, maxEditLength: 4000 });
  const mapped = new Map(), changed = [], removed = new Set();
  if (!parts) return { unknown: true, changed: [{ oldStart: 1, oldEnd: old.length, newStart: 1, newEnd: next.length, meaningful: true }], map: line => Math.max(1, Math.min(line, next.length)), removed };
  let a = 1, b = 1;
  for (let i = 0; i < parts.length;) {
    const part = parts[i];
    if (!part.added && !part.removed) { for (let n = 0; n < part.count; n++) mapped.set(a++, b++); i++; continue; }
    const oldStart = a, newStart = b, oldValues = [], newValues = [];
    while (i < parts.length && (parts[i].added || parts[i].removed)) {
      const chunk = parts[i++];
      if (chunk.removed) { oldValues.push(...chunk.value); a += chunk.count; }
      else { newValues.push(...chunk.value); b += chunk.count; }
    }
    changed.push({ oldStart, oldEnd: a - 1, newStart, newEnd: b - 1, meaningful: [...oldValues, ...newValues].some(line => line.trim()) });
    for (let n = oldStart; n < a; n++) {
      mapped.set(n, Math.max(1, Math.min(next.length, newStart + Math.min(n - oldStart, Math.max(0, b - newStart - 1)))));
      if (!newValues.length) removed.add(n);
    }
  }
  return { unknown: false, changed, removed, map: line => Math.max(1, Math.min(next.length, mapped.get(line) ?? next.length)) };
}
function currentSnapshot(previous, fullText, stamp = {}) {
  const full = linesOf(fullText), plan = linePlan(previous.fullText ?? previous.text, fullText);
  const startLine = previous.selected ? previous.fullText ? plan.map(previous.startLine) : Math.min(previous.startLine, full.length) : 1;
  const endLine = previous.selected ? Math.max(startLine, previous.fullText ? plan.map(previous.endLine) : Math.min(previous.endLine, full.length)) : full.length;
  const selectionMappingUnknown = !!previous.selected && (plan.unknown || !!previous.fullText && Array.from({ length: previous.endLine - previous.startLine + 1 }, (_, index) => previous.startLine + index).every(line => plan.removed.has(line)));
  return { ...previous, selectionMappingUnknown, text: previous.selected ? full.slice(startLine - 1, endLine).join(fullText.includes('\r\n') ? '\r\n' : '\n') : fullText, startLine, endLine, fullText, fullHash: hash(fullText), stamp, observedAt: Date.now() };
}
function analyzeSource(before, after, value, previousStale = []) {
  const selectedWithoutBaseline = before.selected && (!before.fullText || !after.fullText);
  const plan = linePlan(before.fullText ?? before.text, after.fullText ?? after.text);
  const offset = before.fullText ? 0 : before.startLine - 1;
  const affected = new Set(previousStale), removed = [], meaningful = plan.changed.filter(change => change.meaningful);
  const afterLines = linesOf(after.fullText ?? after.text);
  const addsDefinition = change => change.oldEnd < change.oldStart && /^(?:async\s+)?(?:def|class|function|export\s+(?:default\s+)?function)\b/.test(afterLines.slice(change.newStart - 1, change.newEnd).find(line => line.trim() && !/^\s*(#|\/\/|@)/.test(line)) || '');
  let shared = plan.unknown || selectedWithoutBaseline;
  const sections = value.sections.map((section, index) => {
    const start = section.startLine - offset, end = section.endLine - offset;
    const touches = meaningful.some(change => change.oldEnd < change.oldStart ? change.oldStart >= start && (change.oldStart !== start || !addsDefinition(change)) && (change.oldStart <= end || change.oldStart === end + 1 && !addsDefinition(change)) : change.oldStart <= end && change.oldEnd >= start);
    if (touches || shared) affected.add(index);
    if (Array.from({ length: Math.max(0, end - start + 1) }, (_, n) => start + n).every(line => plan.removed.has(line))) removed.push(index);
    let startLine = Math.max(after.startLine, Math.min(after.endLine, plan.map(start) + (after.fullText ? 0 : after.startLine - 1)));
    let endLine = Math.max(startLine, Math.min(after.endLine, plan.map(end) + (after.fullText ? 0 : after.startLine - 1)));
    const full = linesOf(after.fullText ?? after.text), baseOffset = after.fullText ? 0 : after.startLine - 1;
    const first = full[startLine - baseOffset - 1] || '';
    if (/^\s*(?:async\s+)?(?:def|class)\b/.test(first)) {
      const indent = first.match(/^\s*/)[0].length;
      for (const change of meaningful) if (change.oldEnd < change.oldStart && change.oldStart === end + 1) {
        const inserted = full.slice(change.newStart - 1, change.newEnd).filter(line => line.trim());
        if (inserted.length && inserted.every(line => line.match(/^\s*/)[0].length > indent)) endLine = Math.min(after.endLine, Math.max(endLine, change.newEnd));
      }
      while (startLine > after.startLine && /^\s*@/.test(full[startLine - baseOffset - 2] || '')) startLine--;
    }
    const lineMap = (section.lineMap || []).flatMap(mapping => {
      const hit = meaningful.some(change => change.oldStart <= mapping.endLine - offset && change.oldEnd >= mapping.startLine - offset);
      if (hit || affected.has(index)) return [];
      const a = plan.map(mapping.startLine - offset) + (after.fullText ? 0 : after.startLine - 1), b = plan.map(mapping.endLine - offset) + (after.fullText ? 0 : after.startLine - 1);
      return a < after.startLine || b > after.endLine ? [] : [{ ...mapping, startLine: a, endLine: Math.max(a, b) }];
    });
    return { ...section, startLine, endLine, lineMap };
  });
  // Changes outside named blocks may alter globals, imports or introduce a new
  // idea. Be conservative instead of declaring unrelated-looking blocks fresh.
  for (const change of meaningful) {
    if (addsDefinition(change) && !sections.some(section => change.newStart <= section.endLine && change.newEnd >= section.startLine)) {
      const code = afterLines.slice(change.newStart - 1, change.newEnd).join('\n');
      const name = code.match(/\b(?:def|class|function)\s+([A-Za-z_]\w*)/)?.[1];
      affected.add(sections.length);
      sections.push({ title: 'New code' + (name ? ': ' + name : ''), startLine: change.newStart, endLine: change.newEnd, pseudocode: '# New source block. Update this block to explain its behavior.', lineMap: [] });
      continue;
    }
    if (!value.sections.some((section, index) => change.oldStart + offset >= section.startLine && Math.max(change.oldStart, change.oldEnd) + offset <= section.endLine + (change.oldEnd < change.oldStart && change.newStart >= sections[index].startLine && change.newEnd <= sections[index].endLine ? 1 : 0))) shared = true;
    if (change.newEnd >= change.newStart && !sections.some(section => change.newStart >= section.startLine && change.newEnd <= section.endLine)) shared = true;
  }
  if (removed.length) shared = true;
  if (shared) sections.forEach((_, index) => affected.add(index));
  // A changed helper can invalidate a caller even when that caller's own
  // lines did not move. Follow named definitions and simple aliases; when a
  // conceptual fragment has no identifiable boundary, prefer a full review.
  const sourceLines = linesOf(after.text), oldLines = linesOf(before.text);
  const namesIn = text => [...text.matchAll(/\b(?:def|function|class|fn|func)\s+([A-Za-z_]\w*)/g)].map(match => match[1]);
  const dependencies = new Set();
  for (const index of affected) {
    const section = sections[index]; if (!section) continue;
    const oldSection = value.sections[index];
    const text = sourceLines.slice(section.startLine - after.startLine, section.endLine - after.startLine + 1).join('\n');
    const previousText = oldSection ? oldLines.slice(oldSection.startLine - before.startLine, oldSection.endLine - before.startLine + 1).join('\n') : '';
    const names = [...namesIn(text), ...namesIn(previousText)];
    if (!names.length) {
      const assigned = [...(text + '\n' + previousText).matchAll(/^\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*(?:\[[^\n]*?\])?\s*(?:=|\+=|-=)/gm)].map(match => match[1].split('.').at(-1));
      names.push(...assigned);
      if (!assigned.length) shared = true;
    }
    names.forEach(name => dependencies.add(name));
  }
  for (let pass = 0; pass < sections.length + 1; pass++) {
    let added = false;
    for (const match of after.text.matchAll(/^\s*(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\b/gm)) if (dependencies.has(match[2]) && !dependencies.has(match[1])) { dependencies.add(match[1]); added = true; }
    sections.forEach((section, index) => {
      if (affected.has(index)) return;
      const text = sourceLines.slice(section.startLine - after.startLine, section.endLine - after.startLine + 1).join('\n');
      if ([...dependencies].some(name => new RegExp('\\b' + name + '\\b').test(text))) { affected.add(index); namesIn(text).forEach(name => dependencies.add(name)); added = true; }
    });
    if (!added) break;
  }
  if (shared) sections.forEach((_, index) => affected.add(index));
  for (const index of affected) if (sections[index]) sections[index].lineMap = [];
  return { value: { ...value, views: undefined, sections }, staleBlocks: [...affected].filter(index => index < sections.length), removedBlocks: removed, shared, changedRanges: plan.changed };
}
function dependencyBlocks(source, value, symbol) {
  const leaf = symbol.split('.').at(-1), escaped = leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), pattern = new RegExp('\\b' + escaped + '\\b');
  const lines = linesOf(source.text);
  const found = value.sections.flatMap((section, index) => lines.slice(Math.max(0, section.startLine - source.startLine), section.endLine - source.startLine + 1).some(line => pattern.test(line)) ? [index] : []);
  return found;
}
// Dependency signatures follow parsed definitions, rather than invalidating every
// caller whenever an unrelated function in the supporting file changes.
function dependencyFingerprint(text, defs, name, kind) {
  const lines = linesOf(text), callable = defs.filter(def => ['function', 'class', 'method'].includes(def.kind));
  const roots = callable.filter(def => def.name === name && (!kind || def.kind === kind));
  if (roots.length !== 1 || !Number.isInteger(roots[0].end)) return undefined;
  const reached = new Set(roots), pending = [...roots];
  while (pending.length) {
    const def = pending.pop(); if (!Number.isInteger(def.end)) return undefined;
    const body = lines.slice((def.start || def.line) - 1, def.end || def.line).join('\n');
    for (const next of callable) if (!reached.has(next) && new RegExp('\\b' + next.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(body)) { reached.add(next); pending.push(next); }
  }
  const global = lines.filter((_, i) => !callable.some(def => i + 1 >= (def.start || def.line) && i + 1 <= (def.end || def.line))).join('\n');
  return hash(JSON.stringify([global.trim(), [...reached].map(def => [def.kind, def.name, lines.slice((def.start || def.line) - 1, def.end || def.line).join('\n').trim()]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]));
}

function refreshSupport(source, sections, defs, budget = 10000, referencesOnly = false, directOnly = false) {
  const lines = linesOf(source.text), blocks = defs.filter(def => ['function','class','method'].includes(def.kind));
  if (blocks.some(def => !Number.isInteger(def.end))) return 'Full definition boundaries are unavailable. Treat unsupplied custom-function behavior as unknown.';
  const numbered = (start,end) => lines.slice(start - source.startLine, end - source.startLine + 1).map((line,i) => (start + i) + ': ' + line).join('\n');
  let search = sections.map(section => numbered(section.startLine, section.endLine)).join('\n'), used = 0;
  const pieces = [], included = new Set(), missing = new Set();
  for (let pass = 0; pass <= blocks.length; pass++) {
    let added = false;
    for (const def of blocks) {
      const start = def.start || def.line, end = def.end || def.line;
      if (included.has(def) || sections.some(section => start >= section.startLine && end <= section.endLine) || !new RegExp('\\b' + def.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(search)) continue;
      if ([...included].some(parent => start >= (parent.start || parent.line) && end <= (parent.end || parent.line))) continue;
      const snippet = referencesOnly && !source.stamp?.dirty
        ? (source.relPath || source.name) + ':' + start + '–' + end + ' ' + def.name : numbered(start,end);
      if (used + snippet.length > budget) { missing.add(def.name); continue; }
      pieces.push(snippet); included.add(def); missing.delete(def.name); used += snippet.length;
      if (!directOnly) search += '\n' + snippet;
      added = true;
    }
    if (!added || directOnly) break;
  }
  const names = new Set(search.match(/[A-Za-z_$][\w$]*/g) || []);
  const globals = lines.flatMap((line,i) => {
    const number = i + source.startLine;
    if (blocks.some(def => number >= (def.start || def.line) && number <= (def.end || def.line)) ||
        !(line.match(/[A-Za-z_$][\w$]*/g) || []).some(name => names.has(name))) return [];
    return [referencesOnly && !source.stamp?.dirty ? (source.relPath || source.name) + ':' + number : number + ': ' + line];
  }).join('\n');
  const room = Math.max(0, budget - used);
  if (globals) pieces.push('MODULE CONTEXT:\n' + globals.slice(0, room) + (globals.length > room ? '\n[Module context shortened; omitted values are unknown.]' : ''));
  if (missing.size) pieces.push('Definitions omitted by the context budget; do not invent their internals: ' + [...missing].join(', '));
  return pieces.join('\n\n');
}

// Rebuild block ownership locally after moves/deletions. Historical source is
// evidence only when the SAME cached explanation was fresh for that source.
function focusedRefresh(source, section, origin) {
  if (!origin || section.endLine - section.startLine < 6) return undefined;
  const old = origin.section;
  const before = linesOf(origin.source.text).slice(old.startLine - origin.source.startLine, old.endLine - origin.source.startLine + 1);
  const after = linesOf(source.text).slice(section.startLine - source.startLine, section.endLine - source.startLine + 1);
  if (before.length !== old.endLine - old.startLine + 1 || after.length !== section.endLine - section.startLine + 1) return undefined;
  const plan = linePlan(before.join('\n'), after.join('\n'));
  const changes = plan.changed.filter(change => change.meaningful);
  if (plan.unknown || !changes.length || changes.some(change => change.oldStart === 1 || change.newStart === 1)) return undefined;
  const hunks = changes.map(change => ({
    removed: before.slice(change.oldStart - 1, change.oldEnd).map((text, i) => [old.startLine + change.oldStart - 1 + i, text]),
    added: after.slice(change.newStart - 1, change.newEnd).map((text, i) => [section.startLine + change.newStart - 1 + i, text]),
    currentLine: section.startLine + change.newStart - 1
  }));
  const linesChanged = hunks.reduce((sum, hunk) => sum + hunk.removed.length + hunk.added.length, 0);
  if (linesChanged > 24 || linesChanged >= after.length || JSON.stringify(hunks).length >= after.join('\n').length) return undefined;
  const lineMap = (old.lineMap || []).filter(link => {
    const start = link.startLine - old.startLine + 1, end = link.endLine - old.startLine + 1;
    return start >= 1 && end <= before.length && !changes.some(change => change.oldEnd >= change.oldStart
      ? change.oldStart <= end && change.oldEnd >= start : change.oldStart > start && change.oldStart <= end);
  }).map(link => [link.pseudocodeLine, ...[link.startLine, link.endLine].map(line => section.startLine + plan.map(line - old.startLine + 1) - 1)]);
  return { hunks, lineMap };
}

async function reconcileRefresh(source, value, origins, indexer, focusChanges = false) {
  const records = await indexer.extract(source.name || new URL(source.uri).pathname, source.text);
  const top = defs => defs.filter(def => ['function', 'class', 'method'].includes(def.kind) && !defs.some(parent => parent !== def && ['function', 'class', 'method'].includes(parent.kind) && parent.line <= def.line && (parent.end || parent.line) >= (def.end || def.line) && (parent.line < def.line || (parent.end || parent.line) > (def.end || def.line))));
  const current = top(records.defs || []), parsed = new Map();
  if (source.selected || !current.length || current.some(def => !Number.isInteger(def.end))) return undefined;
  const body = (snapshot, def) => linesOf(snapshot.text).slice((def.start || def.line) - snapshot.startLine, (def.end || def.line) - snapshot.startLine + 1).join('\n').trim();
  const renamedBody = (snapshot, def) => {
    const rows = linesOf(snapshot.text).slice((def.start || def.line) - snapshot.startLine, def.end - snapshot.startLine + 1);
    const at = def.line - (def.start || def.line);
    const name = new RegExp('(^|[^\\w$])(' + def.name.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&') + ')(?![\\w$])');
    rows[at] = rows[at]?.replace(name, '$1@symbol') || '';
    return rows.join('\n').trim();
  };
  const key = def => def.kind + ':' + def.name;
  const occupied = new Set(), rows = [], changedNames = new Set(), changedGlobalLines = new Set(); let recovered = 0, removed = 0;
  const dependencies = snapshot => JSON.stringify((snapshot.callContext?.definitions || []).map(def => [def.uri, def.symbol, def.watchSignature || def.fullHash]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  const currentDependencies = dependencies(source);
  for (let index = 0; index < value.sections.length; index++) {
    const section = value.sections[index], origin = origins.get(index);
    if (!origin) {
      // Scaffolds carry no user explanation and are reconstructed from syntax.
      if (/^# New source block\. Update this block to explain its behavior\.$/.test(section.pseudocode)) { removed++; continue; }
      rows.push({ section, dirty: true }); continue;
    }
    // A successful batch is already grounded in this exact source and helper
    // context. Older unfinished blocks must not invalidate it again on retry.
    // Preserve its conceptual boundaries, including sub-blocks of one function.
    if (origin.source.fullHash === source.fullHash && origin.source.text === source.text && origin.source.startLine === source.startLine && dependencies(origin.source) === currentDependencies) {
      const owners = current.filter(def => (def.start || def.line) <= section.endLine && def.end >= section.startLine);
      owners.forEach(def => occupied.add(key(def)));
      rows.push({ section, origin, dirty: false, currentBaseline: true, names: owners.map(def => def.name) }); recovered++; continue;
    }
    if (!parsed.has(origin.source.fullHash)) parsed.set(origin.source.fullHash, await indexer.extract(origin.source.name || source.name || new URL(source.uri).pathname, origin.source.text));
    const oldDefs = top(parsed.get(origin.source.fullHash).defs || []).filter(def => def.line >= origin.section.startLine && def.line <= origin.section.endLine);
    if (!oldDefs.length) {
      const oldText = linesOf(origin.source.text).slice(origin.section.startLine - origin.source.startLine, origin.section.endLine - origin.source.startLine + 1).join('\n');
      const nextLines = linesOf(source.text), length = linesOf(oldText).length, hits = [];
      if (oldText.trim()) for (let line = 0; line + length <= nextLines.length; line++) if (nextLines.slice(line, line + length).join('\n') === oldText) hits.push(line + source.startLine);
      const oldOwner = top(parsed.get(origin.source.fullHash).defs || []).find(def => def.line <= origin.section.startLine && (def.end || def.line) >= origin.section.endLine);
      const nextOwner = hits.length === 1 && current.find(def => def.line <= hits[0] && (def.end || def.line) >= hits[0] + length - 1);
      const sameOwner = !oldOwner && !nextOwner || oldOwner && nextOwner && key(oldOwner) === key(nextOwner) && Number.isInteger(oldOwner.end) && body(origin.source, oldOwner) === body(source, nextOwner);
      if (hits.length === 1 && sameOwner) {
        const shift = hits[0] - origin.section.startLine;
        rows.push({ section: { ...section, startLine: hits[0], endLine: hits[0] + length - 1, lineMap: (origin.section.lineMap || []).map(link => ({ ...link, startLine: link.startLine + shift, endLine: link.endLine + shift })) }, origin, dirty: false }); recovered++;
      } else rows.push({ section, dirty: true });
      continue;
    }
    if (oldDefs.some(def => !Number.isInteger(def.end))) { rows.push({ section, dirty: true }); continue; }
    const matched = oldDefs.flatMap(def => {
      const matches = current.filter(next => key(next) === key(def));
      if (matches.length === 1) return [{ old: def, next: matches[0] }];
      if (matches.length || oldDefs.length !== 1) return [];
      const signature = renamedBody(origin.source, def);
      const unmatched = current.filter(next => next.kind === def.kind && !occupied.has(key(next)) &&
        !top(parsed.get(origin.source.fullHash).defs || []).some(old => key(old) === key(next)) &&
        renamedBody(source, next) === signature);
      return unmatched.length === 1 ? [{ old: def, next: unmatched[0], renamed: true }] : [];
    });
    for (const def of oldDefs) if (!matched.some(pair => pair.old === def)) changedNames.add(def.name);
    if (!matched.length) { removed++; recovered++; continue; }
    const startLine = Math.min(...matched.map(pair => pair.next.start || pair.next.line)), endLine = Math.max(...matched.map(pair => pair.next.end || pair.next.line));
    const inside = current.filter(def => def.line >= startLine && def.line <= endLine);
    matched.forEach(pair => occupied.add(key(pair.next))); inside.forEach(def => occupied.add(key(def)));
    const identical = matched.length === oldDefs.length && inside.length === matched.length && matched.every((pair,i) => i === 0 || pair.next.line > matched[i - 1].next.line) && matched.every(pair => pair.renamed || body(origin.source, pair.old) === body(source, pair.next));
    if (!identical) oldDefs.forEach(def => changedNames.add(def.name));
    const alignment = linePlan(origin.source.fullText || origin.source.text, source.fullText || source.text);
    const lineMap = identical ? (origin.section.lineMap || []).map(link => ({ ...link, startLine: alignment.map(link.startLine), endLine: alignment.map(link.endLine) })).filter(link => link.startLine >= startLine && link.endLine <= endLine) : [];
    const replacement = matched.find(pair => pair.renamed);
    const rename = text => replacement ? text.replace(new RegExp('(^|[^\\w$])' + replacement.old.name.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&') + '(?![\\w$])', 'g'),
      (_match, prefix) => prefix + replacement.next.name) : text;
    rows.push({ section: { ...section, title: rename(section.title), pseudocode: rename(section.pseudocode), startLine, endLine, lineMap }, dirty: !identical, origin, names: matched.map(pair => pair.next.name) }); recovered++;
  }
  if (!recovered) return undefined;
  for (const def of current) if (!occupied.has(key(def)) && !rows.some(row => row.section.startLine <= def.line && row.section.endLine >= (def.end || def.line))) {
    rows.push({ section: { title: def.name, startLine: def.start || def.line, endLine: def.end || def.line, pseudocode: '# New source block. Update this block to explain its behavior.', lineMap: [] }, dirty: true, names: [def.name] }); changedNames.add(def.name);
  }
  // Changes to imported names/constants may affect definitions whose bodies did
  // not change. Ignore unreferenced import removals, but propagate actual uses.
  for (const origin of origins.values()) {
    const oldRecords = parsed.get(origin.source.fullHash); if (!oldRecords) continue;
    const oldDefs = top(oldRecords.defs || []);
    const oldGlobal = linesOf(origin.source.text).filter((_,i) => !oldDefs.some(def => i + origin.source.startLine >= (def.start || def.line) && i + origin.source.startLine <= (def.end || def.line)));
    const nextGlobalRows = linesOf(source.text).map((text,i) => ({ text, line: i + source.startLine })).filter(row => !current.some(def => row.line >= (def.start || def.line) && row.line <= (def.end || def.line)));
    const nextGlobal = nextGlobalRows.map(row => row.text);
    for (const change of linePlan(oldGlobal.join('\n'), nextGlobal.join('\n')).changed.filter(change => change.meaningful)) {
      for (const row of nextGlobalRows.slice(change.newStart - 1, change.newEnd)) if (row.text.trim()) changedGlobalLines.add(row.line);
      const words = oldGlobal.slice(change.oldStart - 1, change.oldEnd).join('\n') + '\n' + nextGlobal.slice(change.newStart - 1, change.newEnd).join('\n');
      for (const name of words.match(/[A-Za-z_$][\w$]*/g) || []) if (!['from','import','as','export','const','let','var','def','class','function'].includes(name)) changedNames.add(name);
    }
  }
  // New module-level statements also need an explanation; they cannot be
  // declared covered merely because every function body stayed unchanged.
  const uncovered = [...changedGlobalLines].filter(line => !rows.some(row => line >= row.section.startLine && line <= row.section.endLine)).sort((a,b) => a-b);
  const spans = [];
  for (const line of uncovered) { const last = spans.at(-1); if (last && line === last[1] + 1) last[1] = line; else spans.push([line,line]); }
  for (const [startLine,endLine] of spans) rows.push({ section: { title: 'Module setup', startLine, endLine, pseudocode: '# New source block. Update this block to explain its behavior.', lineMap: [] }, dirty: true });
  // Main-source equality does not imply external helpers stayed the same.
  for (const row of rows) if (!row.dirty && row.origin) {
    const code = linesOf(source.text).slice(row.section.startLine - source.startLine, row.section.endLine - source.startLine + 1).join('\n');
    for (const old of row.origin.source.callContext?.definitions || []) {
      const name = old.symbol.split('.').at(-1);
      if (!new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(code)) continue;
      const next = source.callContext?.definitions?.find(def => def.uri === old.uri && def.symbol === old.symbol);
      if (!next || (old.watchSignature && next.watchSignature ? old.watchSignature !== next.watchSignature : old.fullHash !== next.fullHash)) { row.dirty = true; (row.names || []).forEach(name => changedNames.add(name)); }
    }
  }

  for (let pass = 0; pass <= rows.length; pass++) {
    let added = false;
    for (const row of rows) {
      if (row.dirty || row.currentBaseline) continue;
      const code = linesOf(source.text).slice(row.section.startLine - source.startLine, row.section.endLine - source.startLine + 1).map((line,i) => {
        // A declaration's own name is not a use of a changed global. Keep
        // parameter defaults and recursive calls, which are real references.
        for (const def of current.filter(def => def.line === row.section.startLine + i)) line = line.replace(new RegExp('\\b' + def.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b'), '');
        return line;
      }).join('\n');
      if ([...changedNames].some(name => new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(code))) { row.dirty = true; (row.names || []).forEach(name => changedNames.add(name)); added = true; }
    }
    if (!added) break;
  }
  rows.sort((a,b) => a.section.startLine - b.section.startLine || a.section.endLine - b.section.endLine);
  const focused = new Map();
  if (focusChanges && !changedGlobalLines.size) rows.forEach((row, index) => {
    if (!row.dirty || !row.origin || dependencies(row.origin.source) !== currentDependencies) return;
    const change = focusedRefresh(source, row.section, row.origin);
    if (!change) return;
    const code = linesOf(source.text).slice(row.section.startLine - source.startLine, row.section.endLine - source.startLine + 1).join('\n');
    if ((code.match(/[A-Za-z_$][\w$]*/g) || []).some(name => changedNames.has(name) && !row.names?.includes(name))) return;
    focused.set(index, change);
  });
  return { value: { ...value, views: undefined, sections: rows.map(row => row.dirty ? { ...row.section, lineMap: [] } : row.section) }, staleBlocks: rows.flatMap((row,i) => row.dirty ? [i] : []), removed, focused };
}


function filePathOf(source) {
  if (!source || typeof source.uri !== 'string' || !source.uri.startsWith('file:')) return undefined;
  try { return require('node:url').fileURLToPath(source.uri); } catch { return undefined; }
}
// Optional provenance. A commit change does not invalidate an explanation; the
// content hash does. Reading .git avoids spawning git, including in Restricted Mode.
async function gitCommit(filePath) {
  if (!filePath) return undefined;
  let directory = path.dirname(path.resolve(filePath));
  for (;;) {
    const marker = path.join(directory, '.git');
    let gitDir;
    try {
      const stat = await fs.stat(marker);
      if (stat.isDirectory()) gitDir = marker;
      else {
        const text = await fs.readFile(marker, 'utf8');
        const match = text.match(/^gitdir:\s*(.+)\s*$/m);
        if (match) gitDir = path.resolve(directory, match[1].trim());
      }
    } catch { /* not this directory */ }
    if (gitDir) {
      try {
        const head = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
        const ref = head.match(/^ref:\s+(\S+)$/);
        if (!ref) return /^[0-9a-f]{7,64}$/i.test(head) ? { commit: head, root: directory } : { root: directory };
        let commit;
        try { commit = (await fs.readFile(path.join(gitDir, ref[1]), 'utf8')).trim(); } catch { commit = ''; }
        if (!/^[0-9a-f]{7,64}$/i.test(commit)) {
          const packed = await fs.readFile(path.join(gitDir, 'packed-refs'), 'utf8').catch(() => '');
          const line = packed.split('\n').find(row => row.endsWith(' ' + ref[1]) && /^[0-9a-f]{7,64}\s/i.test(row));
          commit = line ? line.split(/\s+/)[0] : '';
        }
        return /^[0-9a-f]{7,64}$/i.test(commit) ? { commit, root: directory } : { root: directory };
      } catch { return undefined; }
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
// Windows refuses a rename onto a file another process has open (EPERM, EACCES, EBUSY)
// for a moment: try again briefly before giving up.
async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(from, to); return; }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 5 * (attempt + 1)));
    }
  }
}
function sectionHash(source, section) {
  const lines = linesOf(source?.fullText ?? source?.text ?? '');
  const base = source?.fullText ? 0 : (source?.startLine || 1) - 1;
  const start = section.startLine - base - 1, end = section.endLine - base;
  if (start < 0 || end > lines.length || end < start) return hash('\u0000missing');
  return hash(lines.slice(start, end).join('\n'));
}
function blockRecords(source, sections) {
  return (sections || []).map(section => ({ hash: sectionHash(source, section), startLine: section.startLine, endLine: section.endLine }));
}
// A remapped block whose source text no longer matches the stored hash is stale.
// Its line links are dropped so they cannot point at the wrong lines.
function verifyBlockHashes(analysis, blocks, nextSource) {
  if (!analysis || !Array.isArray(blocks) || !blocks.length) return analysis;
  const stale = new Set(analysis.staleBlocks);
  const sections = analysis.value.sections.map((section, index) => {
    const recorded = blocks[index];
    if (!recorded || stale.has(index)) return section;
    if (sectionHash(nextSource, section) === recorded.hash) return section;
    stale.add(index);
    return { ...section, lineMap: [] };
  });
  return { ...analysis, value: { ...analysis.value, sections }, staleBlocks: [...stale].filter(index => index < sections.length).sort((a, b) => a - b) };
}
function contentIdentity(source) {
  return [source.workspace || '', source.relPath || source.uri, hash(source.text || ''), source.fullHash || null, source.selected ? [source.startLine, source.endLine] : null];
}
// Workspace (or repo root) + path + content hash + the settings that change the
// explanation. The git commit is metadata on the record, not part of this key.
function explainAddress(source, opts) {
  return hash(JSON.stringify(['explanation', CACHE_SCHEMA_VERSION, PROMPT_FORMAT_VERSION, ...contentIdentity(source), opts.provider, opts.level, opts.model || '', opts.effort ?? null, opts.refinementSteps || 0]));
}
function acceptsCache(meta) {
  if (!meta || typeof meta.version !== 'number' || meta.version > CACHE_SCHEMA_VERSION || meta.version < CACHE_SCHEMA_MIN) return false;
  const prompt = Object.hasOwn(meta, 'promptVersion') ? meta.promptVersion : (meta.version === 1 ? PROMPT_FORMAT_VERSION : undefined);
  return prompt === PROMPT_FORMAT_VERSION;
}
function isCurrent(meta) {
  return acceptsCache(meta) && !(meta.staleBlocks || []).length && !meta.sharedChange && !meta.sourceMissing;
}
class LocalCache {
  constructor(root, options = {}) {
    this.root = root; this.writes = new Map(); this.versions = new Map();
    this.maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : CACHE_BYTE_LIMIT;
    this.accounted = 0; this.measured = false; this.evictChain = Promise.resolve(); this.useChain = Promise.resolve(); this.clock = 0;
  }
  async json(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return undefined; } }
  write(file, value) {
    const previous = this.writes.get(file) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temp = file + '.' + randomUUID() + '.tmp';
      try { await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 }); await renameWithRetry(temp, file); }
      finally { await fs.unlink(temp).catch(() => {}); }
    });
    this.writes.set(file, next);
    return next.finally(() => { if (this.writes.get(file) === next) this.writes.delete(file); });
  }
  variant(source, opts) { return hash(JSON.stringify([source.uri, source.selected ? [source.startLine, source.endLine] : null, opts.provider, opts.level, opts.model || '', opts.effort ?? null, ...(opts.refinementSteps ? ['refinement-v1', opts.refinementSteps] : [])])); }
  draftScope(source, opts) { return hash(JSON.stringify([source.uri, opts.provider, opts.level, opts.model || ''])); }
  sameRequest(meta, source, opts) {
    return acceptsCache(meta) && meta.source?.uri === source.uri && meta.opts?.provider === opts.provider && meta.opts?.level === opts.level && (meta.opts?.model || '') === (opts.model || '') && (meta.opts?.effort ?? null) === (opts.effort ?? null) && (meta.opts?.refinementSteps || 0) === (opts.refinementSteps || 0);
  }
  async entry(key, source) {
    if (!/^[a-f0-9]{64}$/.test(key || '')) return undefined;
    const raw = await this.json(path.join(this.root, key + '.json'));
    if (!raw) return undefined;
    const snapshot = source || raw._yamori?.source;
    if (!snapshot || typeof snapshot.text !== 'string' || typeof snapshot.uri !== 'string') return undefined;
    try { return { value: parseResult(JSON.stringify(raw), snapshot), meta: raw._yamori }; } catch { return undefined; }
  }
  async origins(source, opts, value) {
    const result = new Map(), signatures = value.sections.map(section => JSON.stringify([section.title, section.pseudocode])), wanted = new Map(signatures.flatMap((key,index) => signatures.indexOf(key) === signatures.lastIndexOf(key) ? [[key,index]] : []));
    const files = (await fs.readdir(this.root).catch(() => [])).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    for (const file of files) {
      const raw = await this.json(path.join(this.root, file)), meta = raw?._yamori;
      if (!acceptsCache(meta) || meta.source?.uri !== source.uri || meta.opts?.level !== opts.level || !Array.isArray(raw.sections)) continue;
      raw.sections.forEach((section,index) => {
        const target = wanted.get(JSON.stringify([section.title, section.pseudocode]));
        if (target === undefined || meta.staleBlocks?.includes(index) || meta.sourceMissing || raw.sections.filter(other => other.title === section.title && other.pseudocode === section.pseudocode).length !== 1) return;
        if (!result.has(target) || (result.get(target).at || 0) < meta.savedAt) result.set(target, { source: meta.source, section, at: meta.savedAt });
      });
    }
    return result;
  }
  noteUse(token) {
    this.useChain = this.useChain.catch(() => {}).then(async () => {
      const file = path.join(this.root, 'lru.json');
      const current = await this.json(file) || {};
      if (!this.clock) for (const value of Object.values(current)) if (typeof value === 'number' && value > this.clock) this.clock = value;
      this.clock = Math.max(Date.now(), this.clock + 1);
      current[token] = this.clock;
      await this.write(file, current);
    });
    return this.useChain;
  }
  async forget(tokens) {
    this.useChain = this.useChain.catch(() => {}).then(async () => {
      const file = path.join(this.root, 'lru.json');
      const current = await this.json(file);
      if (!current) return;
      for (const token of tokens) delete current[token];
      await this.write(file, current);
    });
    return this.useChain;
  }
  // Provider and model are provenance for a saved explanation. Reading can
  // reuse coherent pseudocode when the selected writer has no current record.
  async readable(source, level, { historical = false, excludeProvider } = {}) {
    let best;
    const files = await fs.readdir(this.root).catch(() => []);
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const raw = await this.json(path.join(this.root, file)), meta = raw?._yamori, saved = meta?.source;
      if (!isCurrent(meta) || (excludeProvider && meta.opts?.provider === excludeProvider) || saved?.uri !== source.uri || !!saved.selected !== !!source.selected ||
          (source.selected && (saved.startLine !== source.startLine || saved.endLine !== source.endLine))) continue;
      const currentSource = saved.text === source.text && (saved.fullText || saved.text) === (source.fullText || source.text);
      if (!historical && !currentSource) continue;
      const from = meta.opts?.level, direct = from === level;
      if (!direct && (from !== 'logic' || level !== 'overview')) continue;
      const score = Number(currentSource) * 2 + Number(direct);
      if (best && (best.score > score || best.score === score && (best.meta.savedAt || 0) >= (meta.savedAt || 0))) continue;
      let value;
      try { value = parseResult(JSON.stringify(raw), saved); } catch { continue; }
      if (!value.sections.length || value.sections.some(section => /^# (?:Waiting for pseudocode|New source block)\./.test(section.pseudocode))) continue;
      if (direct) best = { value, meta, score, currentSource, file };
      else best = { value: lowerView(value, from, level), meta: { ...meta, blocks: undefined }, score, currentSource, file };
    }
    if (best) await this.noteUse(best.file);
    return best;
  }
  async latest(source, opts, legacy = false) {
    const pointer = await this.json(path.join(this.root, 'latest', this.variant(source, opts) + '.json'));
    const entry = pointer && await this.entry(pointer.key);
    if (!entry && legacy && opts.refinementSteps) return this.latest(source, { ...opts, refinementSteps: 0 }, legacy);
    if (!entry || !this.sameRequest(entry.meta, source, opts)) return undefined;
    await this.noteUse(pointer.key + '.json');
    return entry;
  }
  // Exact hit: this workspace, path and content were explained with these settings.
  async exact(source, opts) {
    if (!source || typeof source.text !== 'string' || typeof source.uri !== 'string') return undefined;
    const address = explainAddress(source, opts);
    const pointer = await this.json(path.join(this.root, 'by-content', address + '.json'));
    const entry = pointer && await this.entry(pointer.key);
    if (!entry || !this.sameRequest(entry.meta, source, opts)) return undefined;
    const saved = entry.meta.source || {};
    if (hash(saved.text || '') !== hash(source.text || '') || (saved.fullHash || null) !== (source.fullHash || null)) return undefined;
    if (!!saved.selected !== !!source.selected) return undefined;
    if (source.selected && (saved.startLine !== source.startLine || saved.endLine !== source.endLine)) return undefined;
    await this.noteUse(pointer.key + '.json');
    return entry;
  }
  async moved(source, opts) {
    if (!source.workspace || source.selected) return undefined;
    const matches = new Map();
    for (const file of await fs.readdir(this.root).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const raw = await this.json(path.join(this.root, file)), meta = raw?._yamori, from = meta?.source;
      if (!from || from.uri === source.uri || from.workspace !== source.workspace || from.selected ||
          from.fullHash !== source.fullHash || from.text !== source.text || !isCurrent(meta) || !this.sameRequest(meta, from, opts)) continue;
      const absolute = filePathOf(from);
      if (!absolute) continue;
      const gone = await fs.stat(absolute).then(() => false, error => error.code === 'ENOENT');
      if (!gone || (matches.get(from.uri)?.meta.savedAt || 0) >= meta.savedAt) continue;
      try { matches.set(from.uri, { value: parseResult(JSON.stringify(raw), source), meta, moved: true }); } catch {}
    }
    return matches.size === 1 ? [...matches.values()][0] : undefined;
  }
  async movedBlocks(source, opts, wanted) {
    if (!source.workspace || source.selected || !wanted.length) return new Map();
    const matches = new Map(), checked = new Map();
    for (const file of await fs.readdir(this.root).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const raw = await this.json(path.join(this.root, file)), meta = raw?._yamori, from = meta?.source;
      if (!from || from.uri === source.uri || from.workspace !== source.workspace || from.selected || !isCurrent(meta) ||
          !this.sameRequest(meta, from, opts)) continue;
      for (const record of meta.blocks || []) {
        const index = wanted.findIndex(item => item.identity === record.identity && item.contentHash === record.contentHash &&
          item.depsHash === record.depsHash);
        if (index === -1) continue;
        const absolute = filePathOf(from);
        if (!absolute) continue;
        if (!checked.has(absolute)) checked.set(absolute, fs.stat(absolute).then(stat => stat.isFile() && stat.size <= 120000 ?
          fs.readFile(absolute, 'utf8') : undefined, error => error.code === 'ENOENT' ? '' : undefined).catch(() => undefined));
        const live = await checked.get(absolute);
        const oldText = linesOf(from.text).slice(record.startLine - 1, record.endLine).join('\n');
        if (typeof live !== 'string' || !oldText || live.replace(/\r\n/g, '\n').includes(oldText)) continue;
        let cached;
        try { cached = parseResult(JSON.stringify(raw), from); } catch { continue; }
        const section = cached.sections[(meta.blocks || []).indexOf(record)];
        if (!section || /^# (Waiting for pseudocode|New source block)/.test(section.pseudocode)) continue;
        const prior = matches.get(index) || new Map();
        const key = from.uri + ':' + record.identity;
        if (!prior.has(key) || prior.get(key).at < meta.savedAt) prior.set(key, { section, from, at: meta.savedAt });
        matches.set(index, prior);
      }
    }
    return new Map([...matches].filter(([, candidates]) => candidates.size === 1)
      .map(([index, candidates]) => [index, [...candidates.values()][0]]));
  }
  logicStatePath(source) {
    return path.join(this.root, 'logic-state', hash(JSON.stringify([source.workspace || '', source.relPath || source.uri])) + '.json');
  }
  async logicState(source) {
    const state = await this.json(this.logicStatePath(source));
    return { reviews: state?.reviews || {}, activity: Array.isArray(state?.activity) ? state.activity.slice(0, 40) : [] };
  }
  saveLogicState(source, reviews, activity) {
    return this.write(this.logicStatePath(source), { reviews, activity: activity.slice(0, 40) });
  }
  async fileGist(source) {
    return this.json(this.logicStatePath(source).replace(/\.json$/, '.gist.json'));
  }
  saveFileGist(source, gist) {
    return this.write(this.logicStatePath(source).replace(/\.json$/, '.gist.json'), gist);
  }
  async fileUsage(source) {
    return this.json(this.logicStatePath(source).replace(/\.json$/, '.usage.json'));
  }
  saveFileUsage(source, usage) {
    return this.write(this.logicStatePath(source).replace(/\.json$/, '.usage.json'), usage);
  }
  // A review can look up historical snapshots independently of the reader's
  // active model and latest pointer. Match actual text and full-file line maps.
  async reviewViews(sources) {
    const results = sources.map(() => ({}));
    const targets = sources.map(source => source && { ...source, text: source.text.replace(/\r\n/g, '\n') });
    if (!targets.some(Boolean)) return results;
    const files = await fs.readdir(this.root).catch(() => []);
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const raw = await this.json(path.join(this.root, file)), meta = raw?._yamori, saved = meta?.source;
      if (!isCurrent(meta) || !saved || saved.selected || saved.startLine !== 1) continue;
      const text = saved.fullText ?? saved.text;
      if (typeof text !== 'string' || typeof saved.text !== 'string') continue;
      const index = targets.findIndex(target => target && target.uri === saved.uri && target.text === text.replace(/\r\n/g, '\n') && target.text === saved.text.replace(/\r\n/g, '\n'));
      if (index === -1) continue;
      let value;
      try { value = parseResult(JSON.stringify(raw), saved); } catch { continue; }
      for (const [level, view] of Object.entries({ ...value.views, [meta.opts?.level]: value })) {
        if (!['logic', 'overview'].includes(level)) continue;
        const at = meta.savedAt || 0;
        if (!results[index][level] || results[index][level].at < at) results[index][level] = { value: view, at };
      }
    }
    // Identical before/after snapshots can share the result of the same lookup.
    return targets.map((target, index) => target ? results[targets.findIndex(other => other?.uri === target.uri && other.text === target.text)] : results[index]);
  }
  async save(source, opts, value, key, status = {}, { index = true } = {}) {
    const variant = index && this.variant(source, opts), version = (this.versions.get(variant) || 0) + 1;
    if (index) this.versions.set(variant, version);
    const git = index ? await gitCommit(filePathOf(source)).catch(() => undefined) : undefined;
    const contentHash = hash(source.text || '');
    const ranges = blockRecords(source, value.sections);
    const meta = {
      staleBlocks: [], removedBlocks: [], ...status,
      version: CACHE_SCHEMA_VERSION, promptVersion: PROMPT_FORMAT_VERSION,
      source, opts: { provider: opts.provider, level: opts.level, model: opts.model || '', effort: opts.effort ?? null, refinementSteps: opts.refinementSteps || 0 },
      savedAt: Date.now(), contentHash, workspace: source.workspace || '', relPath: source.relPath || '',
      git: git || null, blocks: ranges.map((range, index) => ({
        ...range, ...status.workspaceBlocks?.[index]
      }))
    };
    delete meta.workspaceBlocks;
    const file = path.join(this.root, key + '.json');
    await this.write(file, { ...value, _yamori: meta });
    if (index) {
      await this.write(path.join(this.root, 'by-content', explainAddress(source, opts) + '.json'), { key });
      if (this.versions.get(variant) === version) await this.write(path.join(this.root, 'latest', variant + '.json'), { key });
    }
    await this.noteUse(key + '.json');
    await this.track(file, key + '.json');
    return meta;
  }
  async readFlow(key) {
    if (!/^[a-f0-9]{64}$/.test(key || '')) return undefined;
    const file = path.join(this.root, 'flows', key + '.json');
    const record = await this.json(file);
    if (!record || record.version !== CACHE_SCHEMA_VERSION || record.promptVersion !== PROMPT_FORMAT_VERSION || record.flowVersion !== FLOW_FORMAT_VERSION) return undefined;
    if (!record.value || typeof record.value.summary !== 'string' || !Array.isArray(record.value.sections)) return undefined;
    await this.noteUse('flows/' + key + '.json');
    return record;
  }
  async saveFlow(key, value, meta = {}) {
    if (!/^[a-f0-9]{64}$/.test(key || '')) return undefined;
    const record = { version: CACHE_SCHEMA_VERSION, promptVersion: PROMPT_FORMAT_VERSION, flowVersion: FLOW_FORMAT_VERSION, savedAt: Date.now(), ...meta, value };
    const file = path.join(this.root, 'flows', key + '.json');
    await this.write(file, record);
    await this.noteUse('flows/' + key + '.json');
    await this.track(file, 'flows/' + key + '.json');
    return record;
  }
  async track(file, protect) {
    const stat = await fs.stat(file).catch(() => undefined);
    if (!this.measured) { this.measured = true; await this.enqueueEvict(protect); }
    this.accounted += stat?.size || 0;
    if (this.maxBytes > 0 && this.accounted > this.maxBytes) {
      await this.enqueueEvict(protect);
      this.accounted = Math.min(this.accounted, this.maxBytes);
    }
  }
  enqueueEvict(protect) {
    const run = this.evictChain.catch(() => {}).then(() => this.evict(protect));
    this.evictChain = run;
    return run;
  }
  async evict(protect) {
    if (!(this.maxBytes > 0)) return;
    const files = [];
    const consider = async (dir, prefix) => {
      let names = [];
      try { names = await fs.readdir(dir); } catch { return; }
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const file = path.join(dir, name);
        try {
          const stat = await fs.stat(file);
          if (stat.isFile()) files.push({ file, token: prefix + name, key: name.slice(0, -5), mtime: stat.mtimeMs, size: stat.size });
        } catch { /* removed while measuring */ }
      }
    };
    await consider(this.root, '');
    await consider(path.join(this.root, 'flows'), 'flows/');
    let total = files.reduce((sum, item) => sum + item.size, 0);
    if (total <= this.maxBytes) return;
    const order = await this.json(path.join(this.root, 'lru.json')) || {};
    const removed = new Set(), removedTokens = [];
    for (const item of files.sort((a, b) => (order[a.token] || a.mtime) - (order[b.token] || b.mtime) || (a.token < b.token ? -1 : 1))) {
      if (total <= this.maxBytes) break;
      if (item.token === protect) continue;
      await fs.unlink(item.file).catch(() => {});
      total -= item.size; removed.add(item.key); removedTokens.push(item.token);
    }
    if (removedTokens.length) await this.forget(removedTokens);
    if (!removed.size) return;
    const dir = path.join(this.root, 'by-content');
    let pointers = [];
    try { pointers = await fs.readdir(dir); } catch { return; }
    for (const name of pointers) {
      const pointer = await this.json(path.join(dir, name));
      if (pointer && removed.has(pointer.key)) await fs.unlink(path.join(dir, name)).catch(() => {});
    }
  }
  async drafts(scope) { return await this.json(path.join(this.root, 'drafts', scope + '.json')) || []; }
  saveDrafts(scope, rows) { return this.write(path.join(this.root, 'drafts', scope + '.json'), rows); }
  async flush() {
    await this.useChain.catch(() => {});
    while (this.writes.size) await Promise.all([...this.writes.values()].map(promise => promise.catch(() => {})));
    await this.evictChain.catch(() => {});
    while (this.writes.size) await Promise.all([...this.writes.values()].map(promise => promise.catch(() => {})));
  }
}
module.exports = { refreshSupport, dependencyFingerprint, reconcileRefresh, LocalCache, linePlan, currentSnapshot, analyzeSource, dependencyBlocks, verifyBlockHashes, sectionHash, explainAddress, gitCommit, acceptsCache, isCurrent, CACHE_SCHEMA_VERSION, CACHE_SCHEMA_MIN, CACHE_BYTE_LIMIT, PROMPT_FORMAT_VERSION };
