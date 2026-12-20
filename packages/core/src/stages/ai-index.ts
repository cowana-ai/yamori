// Every AI call and every ML model of a project in one list, for the map's "AI & models"
// panel (map/models). Read from the wiring the map saved (wiring.ts, ml-models.ts): no model is
// asked. Each entry says where it is (part, stage, the map's words for its step), the model
// and the setting that names it, and what it is told (prompt files) or how it is made.
import crypto from 'node:crypto';
import { mapContext } from './flow.ts';
import type { MlModel } from './ml-models.ts';
import type { AiSite, Site, Wiring } from './wiring.ts';

export type AiEntry = {
  id: string;
  part?: string;
  partName: string;
  stage?: string;
  stageName?: string;
  file: string;
  line: number;
  symbol: string;
  // What the map says the step does, or its note on what it asks a model.
  does?: string;
  output: 'text' | 'image';
  json?: true;
  models: { value: string; key: string; file: string; line: number }[];
  likely?: true;
  prompts: string[];
  pieces: number;
  saved: string[];
  // Sent through a function other AI calls share (ask_judge): where, and how many share it.
  shared?: { symbol: string; file: string; line: number; count: number };
};
export type MlEntry = {
  id: string;
  part?: string;
  partName: string;
  stage?: string;
  stageName?: string;
  name: string;
  kind: MlModel['kind'];
  framework: string;
  file: string;
  line: number;
  base?: string;
  lib?: string;
  args?: string;
  parts?: string[];
  built: { file: string; line: number }[];
  weights: { mode: 'read' | 'write'; file?: string; at: { file: string; line: number } }[];
  trained: { file: string; line: number; data: string[] }[];
  used: { file: string; line: number }[];
};
export type AiIndex = { ai: AiEntry[]; ml: MlEntry[]; saved: { part?: string; partName: string; pattern: string; example?: string }[] };

/** An AI call's id: stable while its function stays where it is. */
export const aiId = (site: Site) => crypto.createHash('sha1').update(`${site.file}:${site.line}:${site.symbol ?? ''}`).digest('hex').slice(0, 12);

export function aiIndex(db: any, wiring: Wiring | undefined): AiIndex {
  if (!wiring) return { ai: [], ml: [], saved: [] };
  const map = mapContext(db, wiring);
  const order = new Map<string, number>(map.workflows.map((workflow: any, index: number) => [workflow.id, index]));
  const partName = (part: string | undefined) => (part ? map.names.get(part) || part : 'Shared code');
  // The stage a place sits in, and its name.
  const placeOf = (site: Site) => {
    const stage = site.part ? map.stageOfSite(site.part, site) : undefined;
    const stageName = stage ? (map.stagesOf.get(site.part as string) || []).find((row: any) => row.id === stage)?.name : undefined;
    const position = stage ? (map.stagesOf.get(site.part as string) || []).findIndex((row: any) => row.id === stage) : 999;
    return { ...(stage ? { stage } : {}), ...(stageName ? { stageName } : {}), position };
  };
  const at = (site: Site) => ({ file: site.file, line: site.line });
  const ai = wiring.ai.map((item: AiSite) => {
    const place = placeOf(item.site);
    const step = item.site.part ? map.stepAt(item.site.part, item.site) : undefined;
    const note = (step?.details || []).find((detail: any) => detail.kind === 'ai')?.text;
    const does = step?.what || note;
    const entry: AiEntry = {
      id: aiId(item.site),
      ...(item.site.part ? { part: item.site.part } : {}),
      partName: partName(item.site.part),
      ...(place.stage ? { stage: place.stage } : {}),
      ...(place.stageName ? { stageName: place.stageName } : {}),
      file: item.site.file,
      line: item.site.line,
      symbol: item.site.symbol || '',
      ...(does ? { does } : {}),
      output: item.output,
      ...(item.json ? { json: true as const } : {}),
      models: item.models.map(model => ({ value: model.value, key: model.key, file: model.site.file, line: model.site.line })).filter((model, index, all) => all.findIndex(other => other.value === model.value && other.key === model.key) === index),
      ...(item.modelsBy === 'name' && item.models.length ? { likely: true as const } : {}),
      prompts: item.prompts,
      pieces: item.pieces?.length || 0,
      saved: item.saved || [],
      ...(item.shared ? { shared: { symbol: item.shared.symbol, file: item.shared.file, line: item.shared.line, count: item.shared.count } } : {}),
    };
    return { entry, sort: [order.get(item.site.part || '') ?? 999, place.position, item.site.file, item.site.line] as const };
  });
  const ml = (wiring.ml || []).filter(model => !model.inside).map(model => {
    const place = placeOf(model.site);
    const entry: MlEntry = {
      id: model.id,
      ...(model.site.part ? { part: model.site.part } : {}),
      partName: partName(model.site.part),
      ...(place.stage ? { stage: place.stage } : {}),
      ...(place.stageName ? { stageName: place.stageName } : {}),
      name: model.name,
      kind: model.kind,
      framework: model.framework,
      file: model.site.file,
      line: model.site.line,
      ...(model.base ? { base: model.base } : {}),
      ...(model.lib ? { lib: model.lib } : {}),
      ...(model.args ? { args: model.args } : {}),
      ...(model.parts?.length ? { parts: model.parts } : {}),
      built: model.built.map(item => at(item.site)),
      weights: model.weights.map(item => ({ mode: item.mode, ...(item.file ? { file: item.file } : {}), at: at(item.site) })),
      trained: model.trained.map(item => ({ ...at(item.site), data: item.data })),
      used: model.used.map(item => at(item.site)),
    };
    return { entry, sort: [order.get(model.site.part || '') ?? 999, place.position, model.site.file, model.site.line] as const };
  });
  const bySort = (a: { sort: readonly [number, number, string, number] }, b: { sort: readonly [number, number, string, number] }) => a.sort[0] - b.sort[0] || a.sort[1] - b.sort[1] || (a.sort[2] < b.sort[2] ? -1 : a.sort[2] > b.sort[2] ? 1 : 0) || a.sort[3] - b.sort[3];
  return {
    ai: ai.sort(bySort).map(item => item.entry),
    ml: ml.sort(bySort).map(item => item.entry),
    saved: (wiring.saved || []).map(item => ({ ...(item.part ? { part: item.part } : {}), partName: partName(item.part), pattern: item.pattern, ...(item.example ? { example: item.example } : {}) })),
  };
}
