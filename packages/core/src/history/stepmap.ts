// The map's steps, as Yamori history's evidence model reads them (evidence.ts StepMap): the
// steps in each file (with the symbol that holds their code), part and stage names, the
// parts that use a part (the map's links), and a file's symbols with their line ranges
// (the project's own indexer, so a step is found in an old snapshot by its symbol).
import type { CodeSymbol, StepInfo, StepMap } from './evidence.ts';

interface StageDb {
  all(sql: string, ...params: unknown[]): Record<string, unknown>[];
  workflows(): Record<string, unknown>[];
  stages(part: string): Record<string, unknown>[];
}
type Extract = (
  file: string,
  text: string,
) => Promise<{ defs?: { name: string; kind?: string; start?: number; end?: number; line?: number }[] }>;

export function dbStepMap(db: StageDb, extract: Extract): StepMap {
  const parts = new Map(db.workflows().map((row) => [String(row.id), String(row.name || row.id)]));
  const stages = new Map<string, string>();
  for (const part of parts.keys())
    for (const stage of db.stages(part)) stages.set(`${part}/${stage.id}`, String(stage.name || stage.id));
  const byFile = new Map<string, StepInfo[]>();
  for (const row of db.all(
    'SELECT workflow_id AS part, stage_id AS stage, position, file, symbol, line_start AS line, line_end AS end, what FROM steps ORDER BY workflow_id, stage_id, position',
  )) {
    if (!row.symbol || !row.file) continue;
    const step: StepInfo = {
      id: `${row.part}/${row.stage}/${row.position}`,
      part: String(row.part),
      stage: String(row.stage),
      position: Number(row.position),
      file: String(row.file),
      symbol: String(row.symbol),
      line: Number(row.line) || 0,
      ...(Number(row.end) ? { end: Number(row.end) } : {}),
      what: String(row.what ?? ''),
    };
    byFile.set(step.file, [...(byFile.get(step.file) ?? []), step]);
  }
  const links = db.all('SELECT from_id, to_id FROM part_links');
  return {
    steps: (file) => byFile.get(file) ?? [],
    files: () => [...byFile.keys()].sort(),
    async symbols(file, text): Promise<CodeSymbol[]> {
      const { defs = [] } = await extract(file, text);
      return defs
        .map((def) => ({
          name: def.name,
          ...(def.kind ? { kind: def.kind } : {}),
          start: def.start ?? def.line ?? 0,
          end: def.end ?? def.start ?? def.line ?? 0,
        }))
        .filter((def) => def.start > 0 && def.end >= def.start);
    },
    dependents: (part) =>
      [...new Set(links.filter((link) => String(link.from_id) === part).map((link) => String(link.to_id)))].filter(
        (other) => other !== part && parts.has(other),
      ),
    partsOf: (file) => [...new Set((byFile.get(file) ?? []).map((step) => step.part))],
    partName: (part) => parts.get(part) ?? part,
    stageName: (part, stage) => stages.get(`${part}/${stage}`) ?? stage,
  };
}
