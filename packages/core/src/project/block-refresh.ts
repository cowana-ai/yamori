// Describe again, block by block: which saved pseudocode blocks still match their code
// (by the code hash stored with each block), where every block is now, and which ones
// need the model. No model call here.
//
// A changed block's new bounds come from its current neighbours: a block between two
// current blocks starts where its old start moved with the block above and ends where
// its old end moved with the block below. When that cannot be told safely (two
// neighbouring blocks changed, a block was removed, blocks saved before code hashes),
// the answer is "full": the whole file is written again.
import graphModule from './graph.cjs';

interface Section {
  title: string;
  startLine: number;
  endLine: number;
  pseudocode: string;
  lineMap?: unknown;
  code?: string;
}
interface Def {
  name: string;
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
// A definition the block's title names (its last name: "GPT.generate" → generate),
// nearest to where the block was.
const namedDef = (title: string, defs: Def[], near: number) => {
  const names = new Set((title.match(/[A-Za-z_]\w*/g) ?? []).slice(-2));
  const found = defs.filter((def) => names.has(def.name));
  return found.sort(
    (a, b) => Math.abs((a.start || a.line) - near) - Math.abs((b.start || b.line) - near),
  )[0];
};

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
  const ranges = now.map((block) => [block.startLine, block.endLine] as [number, number]);
  const stale: number[] = [];
  for (let index = 0; index < sections.length; index++) {
    if (now[index]?.fresh) continue;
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
    if (end === undefined || start < floor || end > ceiling || end < start || !lastCode(lines, start, end))
      return { kind: 'full', reason: 'a block was removed or moved too far' };
    ranges[index] = [start, end];
    stale.push(index);
  }
  // Current blocks stay in order, without overlaps.
  for (let index = 1; index < ranges.length; index++)
    if ((ranges[index]?.[0] ?? 0) <= (ranges[index - 1]?.[1] ?? 0)) return { kind: 'full', reason: 'blocks overlap' };
  const previous = {
    title: String(view?.title ?? ''),
    summary: String(view?.summary ?? ''),
    sections: sections.map((section, index) => {
      const [startLine, endLine] = ranges[index] as [number, number];
      const { code: _code, ...rest } = section;
      if (stale.includes(index)) return { ...rest, startLine, endLine, lineMap: [] };
      const delta = startLine - section.startLine;
      return { ...rest, startLine, endLine, ...(delta ? { lineMap: graphModule.shiftLineMap(section.lineMap, delta) } : {}) };
    }),
  };
  return stale.length ? { kind: 'patch', previous, stale } : { kind: 'same', previous };
}
