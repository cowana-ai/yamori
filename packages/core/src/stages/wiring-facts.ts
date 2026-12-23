// How parts call each other (wiring.ts), told to agents as short facts for list_stages and
// get_stage. Read from the copy the map saved in its database: never worked out here, so a
// read changes nothing and asks no model. Without a saved copy (the map not opened since
// this version), there are no facts and the tools answer as before.
import type { AiCall, PartWiring, StageWiring, StepLogic } from '../types.ts';
import { type FlowAi, mapContext } from './flow.ts';
import { logicFor, logicIndex } from './logic-index.ts';
import { type Site, WIRING_VERSION, type WireKind, type WireLink, type Wiring } from './wiring.ts';

const VERB: Record<WireKind, string> = { tool: 'calls tool', route: 'requests', command: 'runs', topic: 'sends to', file: 'hands over', import: 'uses code from' };
const ORDER: WireKind[] = ['tool', 'command', 'route', 'topic', 'file', 'import'];

/** The wiring the map saved, if it was made by this version. */
export function savedWiring(db: any): Wiring | undefined {
  try {
    const value = JSON.parse(db.meta('wiring') || 'null');
    return value?.version === WIRING_VERSION && Array.isArray(value.links) ? value : undefined;
  } catch {
    return undefined;
  }
}

// "calls tool a, b +2": one kind of call and the names it uses.
const said = (kind: WireKind, names: string[]) => {
  const unique = [...new Set(names)];
  if (kind === 'import') return VERB.import;
  return `${VERB[kind]} ${unique.slice(0, 3).join(', ')}${unique.length > 3 ? ` +${unique.length - 3}` : ''}`;
};

// Links grouped by a key (a part, or a part and its stage), strongest kind first.
function grouped(links: WireLink[], keyOf: (link: WireLink) => string | undefined) {
  const groups = new Map<string, WireLink[]>();
  for (const link of links) {
    const key = keyOf(link);
    if (key) (groups.get(key) ?? groups.set(key, []).get(key))?.push(link);
  }
  return [...groups]
    .map(([key, list]) => {
      const kind = ORDER.find(item => list.some(link => link.kind === item)) as WireKind;
      const exact = list.some(link => link.confidence === 'exact');
      return { key, kind, exact, count: list.length, text: `${key}: ${said(kind, list.filter(link => link.kind === kind).map(link => link.name))}${exact ? '' : ' (one of several parts offering it)'}` };
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.count - a.count)
    .map(item => item.text);
}

/** Every pair of parts that call each other, as "A → B: calls tool x". */
export function systemLinks(db: any, wiring: Wiring | undefined): { from: string; to: string; label: string }[] {
  if (!wiring) return [];
  const known = new Set(db.workflows().map((workflow: any) => workflow.id));
  return (wiring.partLinks || [])
    .filter(link => known.has(link.from) && known.has(link.to))
    .sort((a, b) => Number(b.confidence === 'exact') - Number(a.confidence === 'exact') || ORDER.indexOf(a.kinds.find(kind => ORDER.includes(kind)) as WireKind) - ORDER.indexOf(b.kinds.find(kind => ORDER.includes(kind)) as WireKind) || b.count - a.count)
    .map(link => ({ from: link.from, to: link.to, label: link.label + (link.confidence === 'exact' ? '' : ' (maybe)') }));
}

/** One part: who calls into it, and what it calls, by part. */
export function partWiring(db: any, wiring: Wiring | undefined, part: string): PartWiring | undefined {
  if (!wiring) return undefined;
  const map = mapContext(db, wiring);
  const name = (id: string | undefined) => (id ? map.names.get(id) : undefined);
  const into = map.links.filter(link => link.to.part === part && link.from.part !== part);
  const out = map.links.filter(link => link.from.part === part && link.to.part && link.to.part !== part);
  const value = { calledBy: grouped(into, link => name(link.from.part)), calls: grouped(out, link => name(link.to.part)) };
  return value.calledBy.length || value.calls.length ? value : undefined;
}

/** One stage: calls into its steps from other parts, calls out of them, the files they read
 * and write (with the other parts using each file), and where they ask a model. */
export function stageWiring(db: any, wiring: Wiring | undefined, part: string, stage: string): StageWiring | undefined {
  if (!wiring) return undefined;
  const map = mapContext(db, wiring);
  const where = (id: string | undefined, site: Site) => {
    if (!id) return undefined;
    const stageId = map.stageOfSite(id, site);
    const stageName = stageId ? (map.stagesOf.get(id) || []).find((row: any) => row.id === stageId)?.name : undefined;
    return `${map.names.get(id) || id}${stageName ? ` › ${stageName}` : ''}`;
  };
  const here = (site: Site) => map.stageOfSite(part, site) === stage;
  const into = map.links.filter(link => link.to.part === part && link.from.part !== part && here(link.to));
  const out = map.links.filter(link => link.from.part === part && link.to.part && link.to.part !== part && here(link.from));
  // Each file with the other parts that use it: what an edit here may change for them.
  const others = (file: string) => {
    const asset = (wiring.assets || []).find(item => (item.path || item.pattern) === file);
    const parts = new Set([...(asset?.readers || []), ...(asset?.writers || []), ...(asset?.users || [])].map(site => site.part).filter(id => id && id !== part) as string[]);
    return parts.size ? ` (also ${[...parts].map(id => map.names.get(id) || id).slice(0, 3).join(', ')})` : '';
  };
  const files = map.filesFor(part, stage);
  const value = {
    calledBy: grouped(into, link => where(link.from.part, link.from)),
    calls: grouped(out, link => where(link.to.part, link.to)),
    reads: files.reads.map(file => file + others(file)),
    writes: files.writes.map(file => file + others(file)),
    // Calls with a model named first: what an agent most often needs to find.
    ai: map.aiFor(part, stage).sort((a, b) => Number(b.models.length > 0) - Number(a.models.length > 0)).map(aiCall),
    logic: stageLogic(map, wiring, part, stage),
  };
  if (!Object.values(value).some(list => list.length)) return undefined;
  const counts = wiring.logic ? logicIndex(db, wiring).stages[`${part}/${stage}`] : undefined;
  return counts ? { ...value, logicCounts: { ai: counts.ai, ml: counts.ml, rules: counts.rules, ...(counts.models ? { models: counts.models } : {}) } } : value;
}

// Each step of a stage with logic in its code, in the stage's order: its marks, line by line.
function stageLogic(map: ReturnType<typeof mapContext>, wiring: Wiring, part: string, stage: string): StepLogic[] {
  if (!wiring.logic) return [];
  const steps = (map.stepsOf.get(part) || []).filter(step => step.stage_id === stage).sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0));
  const out: StepLogic[] = [];
  for (const step of steps) {
    const found = logicFor(wiring, step.file, step.symbol, step.line_start || undefined);
    const marks = found.marks.map(mark => ({ kind: mark.kind, text: mark.kind === 'rule' ? `${mark.rule}: ${mark.text}` : mark.text, ...(mark.kind === 'ai' || (mark.kind === 'call' && (mark.counts.ai || mark.counts.ml)) ? { ai: true } : {}) }));
    if (marks.length) out.push({ symbol: step.symbol, marks });
  }
  return out;
}

/** A stage's logic in one line, for a brief answer: "2 AI calls (claude-x, gpt-y), 1 ML model,
 * 40 rules in its code and what it calls". */
export function logicSum(counts: NonNullable<StageWiring['logicCounts']>): string {
  const parts = [counts.ai ? `${counts.ai} AI call${counts.ai > 1 ? 's' : ''}${counts.models?.length ? ` (${counts.models.join(', ')})` : ''}` : '', counts.ml ? `${counts.ml} ML model${counts.ml > 1 ? 's' : ''}` : '', counts.rules ? `${counts.rules} rule${counts.rules > 1 ? 's' : ''}` : ''].filter(Boolean);
  return `${parts.join(', ')} in its code and what it calls; detail full lists them by step`;
}

/** One step's logic in a line: "planSet: asks gpt-5.2; table: picks by kind …; check: …". The
 * AI calls and the calls on the way to one come first; brief keeps three, each cut short. */
export function logicLine(step: StepLogic, { brief = false }: { brief?: boolean } = {}): string {
  const order = (mark: StepLogic['marks'][number]) => (mark.kind === 'ai' || mark.kind === 'ml' ? 0 : mark.ai ? 1 : mark.kind === 'rule' ? 2 : 3);
  const marks = [...step.marks].sort((a, b) => order(a) - order(b)).filter(mark => !brief || mark.kind !== 'call' || mark.ai);
  const size = brief ? 70 : 100;
  const shown = marks.slice(0, brief ? 3 : 8).map(mark => (mark.text.length > size ? `${mark.text.slice(0, size - 1)}…` : mark.text));
  return `${step.symbol}: ${shown.join('; ')}${marks.length > shown.length ? `; +${marks.length - shown.length} more` : ''}`;
}

const aiCall = (item: FlowAi): AiCall => ({
  symbol: item.symbol || item.step,
  file: item.file,
  line: item.line,
  output: item.output,
  models: item.models.map(({ value, key, file, line }) => ({ value, key, file, line })),
  prompts: item.prompts,
  ...(item.inputs?.length ? { inputs: item.inputs } : {}),
  ...(item.likely ? { likely: true } : {}),
  ...(item.note ? { note: item.note } : {}),
});

/** One AI call in a line: "createSet (src/set.ts:40): text from vendor/model-a (setting
 * planner.model, conf/config.json:12); prompt prompts/plan.md". Brief leaves out the call's own
 * file (its step lists it) and keeps only file names; with no model named in the code, the
 * map's note on the step says what it asks. */
export function aiLine(call: AiCall, { brief = false }: { brief?: boolean } = {}): string {
  const file = (rel: string) => (brief ? rel.split('/').pop() : rel);
  const where = brief ? call.symbol : `${call.symbol} (${call.file}:${call.line})`;
  const prompts = (call.prompts.length ? `; prompt ${call.prompts.slice(0, 2).map(file).join(', ')}${call.prompts.length > 2 ? ` +${call.prompts.length - 2}` : ''}` : '') +
    (call.inputs?.length ? `; pasted in ${call.inputs.slice(0, 2).map(file).join(', ')}${call.inputs.length > 2 ? ` +${call.inputs.length - 2}` : ''}` : '');
  const output = call.output === 'image' ? 'a picture' : 'text';
  if (!call.models.length) return `${where}: ${call.note ? `${call.note.replace(/\.$/, '')} (model chosen at run time)` : `${output} from a model chosen at run time`}${prompts}`;
  // Models one setting holds share its name: gpt-5.2, grok-4 (setting PANEL, settings.py:7).
  const shown = call.models.slice(0, 4);
  const models = shown.map((model, at) => {
    const next = shown[at + 1];
    return next?.key && next.key === model.key && next.file === model.file ? model.value : `${model.value} (${model.key ? `setting ${model.key}` : 'written in the code'}, ${file(model.file)}:${model.line})`;
  }).join(', ') + (call.models.length > shown.length ? ` +${call.models.length - shown.length} more` : '');
  return `${where}: ${output} from ${models}${call.likely ? ', likely (matched by setting name)' : ''}${prompts}`;
}

/** A list cut to `limit` entries, the rest counted in a last "+N more". */
export function capped(list: string[], limit: number): string[] {
  return list.length > limit ? [...list.slice(0, limit), `+${list.length - limit} more`] : list;
}
