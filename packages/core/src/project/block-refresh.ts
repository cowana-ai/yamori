// Describe again, block by block: which saved pseudocode blocks still match their code
// (by the code hash stored with each block), where every block is now, and which ones
// need the model. No model call here.
//
// A changed block's new bounds come from its current neighbours: a block between two
// current blocks starts where its old start moved with the block above and ends where
// its old end moved with the block below. A block with no code left there was deleted:
// it is dropped. Code added between blocks (the code there no longer matches what was
// stamped when the pseudocode was saved) joins the changed block next to it; between two
// current blocks, a new function, class or script block there gets a new block of its
// own (a changed import or constant stays outside the blocks, as before). When that
// cannot be told safely (two neighbouring blocks
// changed, blocks saved before code hashes), the answer is "full": the whole file is
// written again.
import graphModule from './graph.cjs';

interface Section {
  title: string;
  startLine: number;
  endLine: number;
  pseudocode: string;
  lineMap?: unknown;
  code?: string;
  before?: string;
  after?: string;
}
interface Def {
  name: string;
  kind?: string;
  start?: number;
  line: number;
  end?: number;
}
export type BlockPlan =
  | { kind: 'same'; previous: { title: string; summary: string; sections: Section[] } }
  | { kind: 'patch'; previous: { title: string; summary: string; sections: Section[] }; stale: number[] }
  | { kind: 'full'; reason: string };

const lastCode = (lines: string[], from: number, to: number) => {
  for (let line = Math.min(to, lines.length); line >= from; line--) if (lines[line - 1]?.trim()) return line;
  return undefined;
};
// Lines with code (not blank, not a comment), as gapCode counts them.
const codeLines = (lines: string[], from: number, to: number) => {
  const found: number[] = [];
  for (let line = Math.max(1, from); line <= Math.min(to, lines.length); line++) {
    const text = lines[line - 1] ?? '';
    if (text.trim() && !/^\s*(?:#|\/\/)/.test(text)) found.push(line);
  }
  return found;
};
// A definition the block's title names (its last name: "GPT.generate" → generate),
// nearest to where the block was.
const namedDef = (title: string, defs: Def[], near: number) => {
  const names = new Set((title.match(/[A-Za-z_]\w*/g) ?? []).slice(-2));
  const found = defs.filter((def) => names.has(def.name));
  return found.sort(
    (a, b) => Math.abs((a.start || a.line) - near) - Math.abs((b.start || b.line) - near),
  )[0];
};
const startOf = (def: Def) => def.start || def.line;
const endOf = (def: Def) => def.end ?? def.line;
// Functions, classes and script blocks wholly in these lines, outermost only (single
// assignments and imports are left out; so is a class whose header sits between blocks
// and whose body is in them).
const SKIPPED = new Set(['constant', 'variable', 'field', 'property', 'import']);
const definitionsIn = (defs: Def[], from: number, to: number) => {
  const inside = defs.filter((def) => !SKIPPED.has(def.kind ?? '') && startOf(def) >= from && endOf(def) <= to);
  return inside.filter(
    (def) =>
      !inside.some(
        (other) =>
          other !== def &&
          startOf(other) <= startOf(def) &&
          endOf(other) >= endOf(def) &&
          (startOf(other) < startOf(def) || endOf(other) > endOf(def)),
      ),
  );
};
const titleOf = (found: Def[]) => {
  const names = [...new Set(found.map((def) => def.name))];
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
};

interface Block {
  at?: number; // the saved block; none for a new one
  range: [number, number];
  state: 'fresh' | 'stale' | 'new';
  title?: string;
}

export function planBlockRefresh(
  view: { title?: string; summary?: string; hash?: string; sections?: Section[] } | undefined,
  text: string,
  defs: Def[] = [],
): BlockPlan {
  const sections = view?.sections ?? [];
  if (!sections.length) return { kind: 'full', reason: 'no saved pseudocode' };
  if (sections.some((section) => !section.code)) return { kind: 'full', reason: 'saved before block hashes' };
  const lines = text.split('\n');
  const now = graphModule.blockFreshness(view, text);
  const kept: Block[] = [];
  const gone = new Set<number>();
  for (let index = 0; index < sections.length; index++) {
    const at = now[index];
    if (at?.fresh) {
      kept.push({ at: index, range: [at.startLine, at.endLine], state: 'fresh' });
      continue;
    }
    if (index > 0 && !now[index - 1]?.fresh) return { kind: 'full', reason: 'neighbouring blocks changed' };
    const old = sections[index] as Section;
    const prev = index > 0 ? { old: sections[index - 1] as Section, at: now[index - 1]! } : undefined;
    const next = index + 1 < sections.length ? { old: sections[index + 1] as Section, at: now[index + 1]! } : undefined;
    if (next && !next.at.fresh) return { kind: 'full', reason: 'neighbouring blocks changed' };
    const def = namedDef(old.title, defs, old.startLine);
    const start = prev ? old.startLine + (prev.at.startLine - prev.old.startLine) : (def?.start ?? def?.line ?? old.startLine);
    const end = next
      ? old.endLine + (next.at.startLine - next.old.startLine)
      : (def?.end ?? lastCode(lines, start, lines.length));
    const floor = prev ? prev.at.endLine + 1 : 1;
    const ceiling = next ? next.at.startLine - 1 : lines.length;
    // Its lines are gone (what is left between its neighbours, if anything, is checked
    // below as the code between blocks).
    if (end === undefined || end < start || !lastCode(lines, start, end) || !codeLines(lines, floor, ceiling).length) {
      gone.add(index);
      continue;
    }
    if (start < floor || end > ceiling) return { kind: 'full', reason: 'a block moved too far' };
    kept.push({ at: index, range: [start, end], state: 'stale' });
  }
  if (!kept.length) return { kind: 'full', reason: 'every block was removed' };

  // The code between blocks: before the first, between each two, after the last.
  const empty = graphModule.gapCode([]);
  const blocks: Block[] = [];
  for (let gap = 0; gap <= kept.length; gap++) {
    const left = kept[gap - 1];
    const right = kept[gap];
    const from = left ? left.range[1] + 1 : 1;
    const to = right ? right.range[0] - 1 : lines.length;
    const code = codeLines(lines, from, to);
    if (code.length) {
      // What was stamped there: after the block on the left (before the first block),
      // plus after each deleted block in between.
      const low = left?.at ?? -1;
      const high = right?.at ?? sections.length;
      const stamps = [low < 0 ? sections[0]?.before : sections[low]?.after];
      for (let index = low + 1; index < high; index++) if (gone.has(index)) stamps.push(sections[index]?.after);
      const filled = stamps.filter((stamp) => stamp !== empty);
      const first = code[0] as number;
      const last = code.at(-1) as number;
      const found = definitionsIn(defs, first, last);
      // Saved without these stamps: only a definition there counts as added.
      const changed = stamps.some((stamp) => stamp === undefined)
        ? found.length > 0
        : filled.length !== 1 || graphModule.gapCode(lines.slice(from - 1, to)) !== filled[0];
      if (changed) {
        if (left?.state === 'stale') left.range[1] = last;
        else if (right?.state === 'stale') right.range[0] = first;
        else if (found.length)
          blocks.push({
            range: [Math.max(from, Math.min(...found.map(startOf))), Math.min(to, Math.max(...found.map(endOf)))],
            state: 'new',
            title: titleOf(found),
          });
      }
    }
    if (right) blocks.push(right);
  }
  blocks.sort((a, b) => a.range[0] - b.range[0]);
  // Current blocks stay in order, without overlaps.
  for (let index = 1; index < blocks.length; index++)
    if ((blocks[index]?.range[0] ?? 0) <= (blocks[index - 1]?.range[1] ?? 0)) return { kind: 'full', reason: 'blocks overlap' };

  const stale: number[] = [];
  const out = blocks.map((block, position): Section => {
    const [startLine, endLine] = block.range;
    if (block.state !== 'fresh') stale.push(position);
    if (block.state === 'new') return { title: block.title ?? '', startLine, endLine, pseudocode: '', lineMap: [] };
    const section = sections[block.at as number] as Section;
    const { code: _code, before: _before, after: _after, ...rest } = section;
    if (block.state === 'stale') return { ...rest, startLine, endLine, lineMap: [] };
    const delta = startLine - section.startLine;
    return { ...rest, startLine, endLine, ...(delta ? { lineMap: graphModule.shiftLineMap(section.lineMap, delta) } : {}) };
  });
  const previous = { title: String(view?.title ?? ''), summary: String(view?.summary ?? ''), sections: out };
  return stale.length ? { kind: 'patch', previous, stale } : { kind: 'same', previous };
}
