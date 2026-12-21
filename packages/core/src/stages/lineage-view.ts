// Where an AI call's prompt comes from, flattened for a picture: one row per part of the prompt
// (the system text, a named input, the task), in the order it is sent, each with the few things
// its text comes from (a prompt file, a file it reads, another AI call's answer, a value its caller
// hands in, a setting, a helper that builds it, text written in the code). Read from the lineage
// (lineage.ts), no AI; a choice between ways of building it becomes one row with what each uses.
import type { Lineage, Source } from './lineage.ts';

type At = { file: string; line: number };
type By = { symbol: string; key: string };
export type ViewChip =
  | ({ kind: 'prompt'; files: string[]; field?: string; via?: string } & At)
  | ({ kind: 'file'; pattern: string; via?: string; example?: { file: string; at: string } } & At)
  | ({ kind: 'ai'; id: string; symbol: string; key: string } & At)
  | ({ kind: 'config'; key: string } & At)
  | ({ kind: 'caller'; param: string; symbol: string; key: string; value?: string } & At)
  | ({ kind: 'built'; symbol: string; key: string } & Partial<At>)
  | ({ kind: 'text'; text: string; end?: number; read?: string } & At)
  | ({ kind: 'image' } & At)
  | ({ kind: 'computed'; code: string } & At)
  | ({ kind: 'constant'; name?: string; value: string } & At)
  // Nothing to show, and why: no caller hands it in, too many steps, or it comes back to itself.
  | { kind: 'none'; why: 'default' | 'budget' | 'loop' };
export type ViewRow = {
  role: string;
  name: string;
  // The helper that builds the group of inputs it is one of, and the one that wraps each.
  from?: By;
  wrap?: By;
  // One of several, each made the same way (each skill listed, each input).
  each?: true;
  chips: ViewChip[];
  more: number;
  // With nothing to show: why it was not followed.
  why?: 'default' | 'budget' | 'loop';
};
export type LineageView = { rows: ViewRow[]; unresolved: number; nodes: number };

export const VIEW_LIMITS = { rows: 60, chips: 6, text: 140, read: 6000 };
// The text it opens as: read from the code (a prompt kept in a string), not the code itself.
export type ReadText = (file: string, line: number, end: number) => string | undefined;
// The order chips are shown in: what says the most about where the text comes from first.
const RANK: Record<ViewChip['kind'], number> = { ai: 0, prompt: 1, file: 2, caller: 3, config: 4, built: 5, constant: 6, image: 7, text: 8, computed: 9, none: 10 };

// Text that is only joins and gaps (`"\n\n".join(…)`, f"{a}\n{b}") says nothing of its own.
const words = (text: string) => text.replace(/⟨[^⟩]*⟩/g, ' ').replace(/\\[ntr]/g, ' ').replace(/[^A-Za-z]+/g, ' ').trim();
// Words of its own: a sentence, not a label or a value ("problem", "image/png").
// A name made of a text's first words (no label of its own): the instructions when it leads its role.
const OPENING = '\u0001';
const ownText = (source: Extract<Source, { kind: 'text' }>) => /[A-Za-z]+[ \t]+[A-Za-z]+/.test(source.text.replace(/⟨[^⟩]*⟩/g, '').replace(/\\[ntr]/g, '\n')) && words(source.text).replace(/ /g, '').length >= 8;
// Tagged text somewhere in it (a section added only when it applies: cond ? `<notes>…</notes>` : '').
const tagged = (source: Source, depth = 0): boolean => depth < 6 && ((source.kind === 'text' && !!tagSections(source.text)) || (source.kind === 'either' && source.options.some(one => tagged(one, depth + 1))) || (source.kind === 'seq' && source.items.some(one => tagged(one, depth + 1))));

// A template's sections by tag (<style>⟨style⟩</style>), each with the gaps inside it, by their
// order in the text; the gaps outside any tag. A section's own nested tags count as the section.
const TAG = /<([A-Za-z_][\w.-]*)(?:\s[^<>]*)?>|<\/([A-Za-z_][\w.-]*)>|⟨[^⟩]*⟩/g;
export function tagSections(text: string): { sections: { name: string; slots: number[] }[]; outside: number[] } | undefined {
  const sections = new Map<string, number[]>(), outside: number[] = [], stack: string[] = [];
  let slot = 0;
  for (const found of text.matchAll(TAG)) {
    const [, open, close] = found;
    if (open) { if (text.includes(`</${open}>`) || !text.slice((found.index || 0) + found[0].length).includes('<')) { stack.push(open); if (!sections.has(open)) sections.set(open, []); } }
    else if (close) { const at = stack.lastIndexOf(close); if (at >= 0) stack.length = at; }
    else { const top = stack[0]; if (top) sections.get(top)?.push(slot); else outside.push(slot); slot++; }
  }
  const list = [...sections].map(([name, slots]) => ({ name, slots }));
  return list.some(one => one.slots.length) ? { sections: list, outside } : undefined;
}

/** The picture of a lineage: rows by role, in the order sent. */
export function lineageView(lineage: Lineage, newest?: (pattern: string) => { file: string; at: string } | undefined, read?: ReadText): LineageView {
  let unresolved = 0;
  const examples = new Map<string, { file: string; at: string } | undefined>();
  const example = (pattern: string) => {
    if (!newest || !pattern || !/[^{}/]\.[A-Za-z0-9]{1,6}$/.test(pattern)) return undefined;
    // Folders named while it runs ({repo}/assets/a.md): any file ending that way.
    if (!examples.has(pattern)) examples.set(pattern, newest(pattern.replace(/^(\{[^}]*\}\/)+/, '')));
    return examples.get(pattern);
  };

  const reads = new Map<string, string | undefined>();
  const textChip = (source: Extract<Source, { kind: 'text' }>): ViewChip => {
    const key = `${source.file}:${source.line}`;
    if (read && !reads.has(key)) reads.set(key, read(source.file, source.line, source.end || source.line)?.slice(0, VIEW_LIMITS.read));
    const full = reads.get(key);
    return { kind: 'text', text: source.text.slice(0, VIEW_LIMITS.text), file: source.file, line: source.line, ...(source.end ? { end: source.end } : {}), ...(full ? { read: full } : {}) };
  };
  // Everything a value is made of, as chips.
  // inside: within what a helper builds, only where its text comes from (files, settings, other
  // calls' answers), not every helper it calls on the way: that one helper says how.
  function leaves(source: Source, out: ViewChip[], depth = 0, inside = false): ViewChip[] {
    if (depth > 12) return out;
    // Made by a helper of the program: that helper says where it comes from.
    if ('by' in source && source.by) { if (!inside) out.push({ kind: 'built', symbol: source.by.symbol, key: source.by.key }); inside = true; }
    const next = (one: Source) => leaves(one, out, depth + 1, inside);
    switch (source.kind) {
      case 'text':
        if (inside) { for (const one of source.fill) next(one); break; }
        if (ownText(source)) out.push(textChip(source));
        // A value written as it is ("<none>", "image/png"): the value.
        else if (!source.fill.length && source.text.trim()) out.push({ kind: 'constant', value: JSON.stringify(source.text.length > 40 ? `${source.text.slice(0, 39)}…` : source.text), file: source.file, line: source.line });
        for (const one of source.fill) next(one);
        break;
      case 'parts': for (const entry of source.entries) next(entry.from); break;
      case 'messages': for (const item of source.items) next(item.from); break;
      case 'many': next(source.of); if (source.each) next(source.each); break;
      case 'seq': for (const one of source.items) next(one); break;
      case 'either': for (const one of source.options) next(one); break;
      case 'file': { const found = example(source.found || source.pattern); out.push({ kind: 'file', pattern: source.pattern, ...(source.via ? { via: source.via } : {}), ...(found ? { example: found } : {}), file: source.file, line: source.line }); break; }
      case 'prompt': out.push({ kind: 'prompt', files: source.files, ...(source.field ? { field: source.field } : {}), ...(source.via ? { via: source.via } : {}), file: source.file, line: source.line }); break;
      // Its own answer from an earlier run (a field it set last time) is not where this one comes from.
      case 'ai': if (source.id !== lineage.id) out.push({ kind: 'ai', id: source.id, symbol: source.symbol, key: source.key, file: source.file, line: source.line }); break;
      case 'config': out.push({ kind: 'config', key: source.key, file: source.file, line: source.line }); break;
      case 'built': if (!inside) out.push({ kind: 'built', symbol: source.symbol, key: source.key, file: source.file, line: source.line }); break;
      case 'constant': if (!inside) out.push({ kind: 'constant', ...(source.name ? { name: source.name } : {}), value: source.value, file: source.file, line: source.line }); break;
      case 'image': out.push({ kind: 'image', file: source.file, line: source.line }); if (source.from) next(source.from); break;
      case 'computed': if (!inside) out.push({ kind: 'computed', code: source.code, file: source.file, line: source.line }); for (const one of source.uses || []) next(one); break;
      case 'caller':
        for (const caller of source.callers) {
          const inner = leaves(caller.from, [], depth + 1, inside);
          // A caller that hands in something it computes, or a value as it is, is itself the source.
          if (inner.some(chip => !['computed', 'text', 'constant', 'none'].includes(chip.kind))) out.push(...inner);
          else {
            const value = inner.find(chip => chip.kind === 'constant');
            out.push({ kind: 'caller', param: source.param, symbol: caller.symbol, key: caller.key, file: caller.file, line: caller.line, ...(value?.kind === 'constant' ? { value: value.value } : {}) });
          }
        }
        break;
      case 'cut': unresolved++; if (source.why) out.push({ kind: 'none', why: source.why }); break;
    }
    return out;
  }
  const idOf = (chip: ViewChip) => {
    switch (chip.kind) {
      case 'prompt': return `prompt:${chip.files.join(',')}:${chip.field || ''}`;
      case 'file': return `file:${chip.pattern}`;
      case 'ai': return `ai:${chip.id}`;
      case 'config': return `config:${chip.key}`;
      case 'caller': return `caller:${chip.symbol}:${chip.param}`;
      case 'built': return `built:${chip.key}`;
      case 'text': return `text:${chip.text}`;
      case 'image': return `image:${chip.file}:${chip.line}`;
      case 'computed': return `computed:${chip.code}`;
      case 'constant': return `constant:${chip.name || ''}=${chip.value}`;
      case 'none': return `none:${chip.why}`;
    }
  };
  // The few that say where it comes from: code it computes only when there is nothing else.
  const tidy = (all: ViewChip[]): { chips: ViewChip[]; more: number; why?: 'default' | 'budget' | 'loop' } => {
    const none = all.find(chip => chip.kind === 'none');
    const chips = all.filter(chip => chip.kind !== 'none');
    if (!chips.length && none?.kind === 'none') return { chips: [], more: 0, why: none.why };
    const unique = [...new Map(chips.map(chip => [idOf(chip), chip])).values()].sort((a, b) => RANK[a.kind] - RANK[b.kind]);
    const named = (chip: ViewChip) => chip.kind !== 'file' || /[^{}/]\.[A-Za-z0-9]{1,6}$/.test(chip.pattern);
    // A value written as it is is a fallback (research or "<none>") beside a real source.
    const real = unique.some(chip => !['computed', 'constant', 'text'].includes(chip.kind) && named(chip));
    const strong = unique.filter(chip => chip.kind !== 'computed' && named(chip) && !(real && chip.kind === 'constant'));
    const kept = strong.length ? strong : unique.slice(0, 1);
    return { chips: kept.slice(0, VIEW_LIMITS.chips), more: Math.max(0, kept.length - VIEW_LIMITS.chips) };
  };

  type Raw = { role: string; name: string; from?: By; wrap?: By; each?: true; chips: ViewChip[] };
  const named = (source: Source): string => {
    switch (source.kind) {
      case 'prompt': return source.field || 'prompt file';
      case 'file': return source.pattern.split('/').pop() || 'a file';
      case 'ai': return `answer of ${source.symbol}`;
      case 'config': return source.key.split('.').pop() || source.key;
      case 'built': return source.symbol;
      case 'caller': return source.param;
      case 'image': return 'image';
      case 'computed': return source.code;
      case 'text': {
        // A piece of a prompt by what it says it is ("Tone: …" → Tone), else by its first words;
        // its tagged sections are rows of their own.
        const plain = source.text.replace(/<([A-Za-z_][\w.-]*)(?:\s[^<>]*)?>[\s\S]*?<\/\1>/g, ' ').replace(/\\[ntr]/g, '\n').replace(/⟨[^⟩]*⟩/g, ' ').trim();
        const label = /^([A-Za-z][\w ,'()/-]{1,38}?)\s*:/.exec(plain)?.[1];
        if (label && label.split(/\s+/).length <= 6) return label.replace(/[\s,;]+$/, '');
        const opening = plain.split(/\s+/).filter(Boolean).slice(0, 5).join(' ');
        return opening.length >= 12 ? `${OPENING}${opening}…` : 'written in the code';
      }
      default: return '…';
    }
  };
  // The parts of the prompt a value makes, in order.
  function rowsOf(source: Source, role: string, out: Raw[], extra: Partial<Raw> = {}, depth = 0): Raw[] {
    if (depth > 10) return out;
    switch (source.kind) {
      case 'seq': for (const one of source.items) rowsOf(one, role, out, extra, depth + 1); break;
      case 'either': for (const one of source.options) rowsOf(one, role, out, extra, depth + 1); break;
      case 'messages': for (const item of source.items) rowsOf(item.from, item.role, out, extra, depth + 1); break;
      case 'parts':
        for (const entry of source.entries) out.push({ role, name: entry.name, ...extra, ...(source.by ? { from: source.by } : {}), chips: leaves(entry.from, []) });
        break;
      case 'many': {
        const wrap = source.each && 'by' in source.each ? source.each.by : undefined;
        if (source.of.kind === 'parts' || source.of.kind === 'either' || source.of.kind === 'seq') rowsOf(source.of, role, out, { ...extra, each: true, ...(wrap ? { wrap } : {}) }, depth + 1);
        else out.push({ role, name: named(source.of), ...extra, each: true, ...(wrap ? { wrap } : {}), chips: [...leaves(source.of, []), ...(source.each ? leaves(source.each, []) : [])] });
        break;
      }
      case 'text':
        {
          // A template with its inputs in tags: one row per tag, with what fills it.
          const split = tagSections(source.text);
          if (split) {
            const from = source.by ? { from: source.by } : {};
            const used = new Set<number>();
            const here: ViewChip[] = [];
            for (const section of split.sections) {
              section.slots.forEach(at => used.add(at));
              const chips = section.slots.flatMap(at => (source.fill[at] ? leaves(source.fill[at] as Source, []) : []));
              out.push({ role, name: section.name, ...extra, ...from, chips });
            }
            // What fills the gaps outside the tags: its own rows when it is tagged text too, else the text's.
            source.fill.forEach((one, at) => {
              if (used.has(at)) return;
              if (tagged(one)) rowsOf(one, role, out, { ...extra, ...from }, depth + 1);
              else here.push(...leaves(one, []));
            });
            const own = source.text.replace(TAG, ' ').replace(/\\[ntr]/g, ' ');
            if (words(own).length >= 3 || here.length) out.push({ role, name: named(source), ...extra, ...from, chips: [textChip(source), ...here] });
            break;
          }
        }
        // Joins and gaps only: the text is what fills it.
        if (!ownText(source)) { for (const one of source.fill) rowsOf(one, role, out, extra, depth + 1); break; }
        out.push({ role, name: named(source), ...extra, ...(source.by ? { wrap: source.by } : {}), chips: leaves(source, []) });
        break;
      case 'caller': {
        const before = out.length;
        for (const caller of source.callers) rowsOf(caller.from, role, out, extra, depth + 1);
        if (out.length === before) out.push({ role, name: source.param, ...extra, chips: leaves(source, []) });
        break;
      }
      case 'cut': unresolved++; break;
      default: out.push({ role, name: named(source), ...extra, chips: leaves(source, []) });
    }
    return out;
  }

  const raw: Raw[] = [];
  for (const part of lineage.parts) rowsOf(part.from, part.name, raw);
  // The same part made in more than one way (a choice in the code): one row, with what each uses.
  const merged = new Map<string, Raw>();
  for (const row of raw) {
    const key = `${row.role}\u0000${row.name}`;
    const have = merged.get(key);
    if (!have) merged.set(key, { ...row, chips: [...row.chips] });
    else { have.chips.push(...row.chips); have.from ??= row.from; have.wrap ??= row.wrap; }
  }
  const rows = [...merged.values()].slice(0, VIEW_LIMITS.rows).map(row => {
    // The helpers the row names already (the group's builder, the wrapper) are not its sources.
    const { chips, more, why } = tidy(row.chips.filter(chip => chip.kind !== 'built' || (chip.key !== row.wrap?.key && chip.key !== row.from?.key)));
    // Text with no label of its own: the instructions when it leads its role, else by its first words.
    const first = [...merged.values()].find(one => one.role === row.role) === row;
    const plain = row.name.startsWith(OPENING) || row.name === 'written in the code';
    const name = row.name === '…' ? 'more inputs' : plain && (first || row.role === 'system') ? 'instructions' : row.name.replace(OPENING, '');
    return { ...(why ? { why } : {}), role: row.role, name, ...(row.from ? { from: row.from } : {}), ...(row.wrap ? { wrap: row.wrap } : {}), ...(row.each ? { each: true as const } : {}), chips, more };
  });
  return { rows, unresolved, nodes: lineage.nodes };
}

/** The AI calls whose prompt takes this call's answer, and as which input: the innermost named input
 * it lands in (outline), not a group of inputs taken over in bulk. */
export function usedBy(all: Record<string, Lineage> | undefined, id: string): { id: string; part: string }[] {
  const out: { id: string; part: string }[] = [];
  const walk = (source: Source, name: string, found: Set<string>, depth: number) => {
    if (depth > 24) return;
    switch (source.kind) {
      case 'ai': if (source.id === id) found.add(name); return;
      case 'parts': for (const entry of source.entries) walk(entry.from, entry.name === '…' ? name : entry.name, found, depth + 1); return;
      case 'messages': for (const item of source.items) walk(item.from, name, found, depth + 1); return;
      case 'text': for (const one of source.fill) walk(one, name, found, depth + 1); return;
      case 'many': walk(source.of, name, found, depth + 1); if (source.each) walk(source.each, name, found, depth + 1); return;
      case 'seq': for (const one of source.items) walk(one, name, found, depth + 1); return;
      case 'either': for (const one of source.options) walk(one, name, found, depth + 1); return;
      case 'caller': for (const caller of source.callers) walk(caller.from, name, found, depth + 1); return;
      case 'image': if (source.from) walk(source.from, name, found, depth + 1); return;
      case 'computed': for (const one of source.uses || []) walk(one, name, found, depth + 1); return;
      default: return;
    }
  };
  for (const other of Object.values(all || {})) {
    if (other.id === id) continue;
    // The part of its prompt it shows in ("What the image must show"), unless that part is a group of
    // inputs taken over in bulk: then the input inside it (outline).
    const rows = lineageView(other).rows.filter(row => row.chips.some(chip => chip.kind === 'ai' && chip.id === id)).map(row => row.name);
    const found = new Set<string>();
    for (const part of other.parts) walk(part.from, part.name, found, 0);
    const names = rows.length && !rows.includes('more inputs') ? rows : [...found];
    for (const name of new Set(names)) out.push({ id: other.id, part: name });
  }
  return out.slice(0, 8);
}

