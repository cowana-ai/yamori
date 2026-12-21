// What happens for something you type into the map's search ("images", "billing emails"),
// as a path across the project's parts, without a model: the stage whose steps match it
// best, the parts that set it off (following the calls into it, wiring.ts), the parts it
// hands on to, and at every stop where AI is asked (the step, the model and where it is set,
// the prompt) and which files it reads and writes. M4 adds a model's plain-words story.
import path from 'node:path';
import { stepSearch } from '../shared/text.ts';
import { linkWords } from './link-words.ts';
import type { AiSite, Site, WireLink, Wiring } from './wiring.ts';

export type FlowAi = {
  step: string;
  file: string;
  line: number;
  symbol?: string;
  note?: string;
  output: 'text' | 'image';
  models: { value: string; key: string; file: string; line: number; source: 'config' | 'code' }[];
  likely?: boolean;
  prompts: string[];
  inputs?: string[];
};
export type FlowHop = {
  part: string;
  partName: string;
  stage?: string;
  stageName?: string;
  role: 'start' | 'on the way' | 'here' | 'then' | 'related';
  // related: the files it shares with the stop in focus.
  shares?: string[];
  // say: the same in plain words (link-words.ts), for people who do not read the code.
  via?: { kind: string; label: string; say?: string; names: string[]; from: Site; to: Site };
  matched: string[];
  ai: FlowAi[];
  reads: string[];
  writes: string[];
};
// alternatives: the next best stages, for "not this one?".
export type Flow = {
  q: string;
  words: string[];
  hops: FlowHop[];
  score: number;
  ai: number;
  alternatives: { part: string; partName: string; stage: string; stageName: string; score: number }[];
  // A process named by a model (processes.ts), when this is one; its plain-words story.
  process?: { id: string; name: string };
  story?: string;
};

// Words that ask how, not what: never searched for.
const FILLER = new Set('how where what which who when does do did the a an of for to in on is are be process processes flow pipeline path work works working happen happens step steps part parts made make'.split(' '));
const WEIGHT: Record<string, number> = { tool: 4, command: 4, route: 3, topic: 3, file: 2 };

/** The words of a search that say what, not how ("how are images made" → imag). */
export function queryWords(q: string): string[] {
  return stepSearch()
    .queryWords(q)
    .filter((word: string) => !FILLER.has(word));
}

type Step = { workflow_id: string; stage_id: string; file: string; symbol: string; what?: string; line_start?: number; line_end?: number; parent?: string; details?: { kind: string; text: string }[] };

// focus: a stage chosen instead of the best match (from "Not this? Also matches…").
export function flowFor(q: string, { db, wiring, focus: chosen }: { db: any; wiring?: Wiring; focus?: { part: string; stage: string } }): Flow | undefined {
  const words = queryWords(q);
  if (!words.length) return undefined;
  const map = mapContext(db, wiring, words);
  const { search, workflows, names, stagesOf, stepsOf, aiSites, offers, links, stepAt, aiOf, stageOfSite } = map;

  // 1. The stage this is about: its steps' words, AI and tools, and its own name and gist.
  const items: { part: string; stage: any; step: Step }[] = [];
  for (const workflow of workflows) for (const step of stepsOf.get(workflow.id) || []) items.push({ part: workflow.id, stage: (stagesOf.get(workflow.id) || []).find(stage => stage.id === step.stage_id), step });
  const fieldsOf = ({ part, stage, step }: (typeof items)[number]) => {
    const ai = aiOf(part, step);
    const tools = offers.filter(offer => offer.site.part === part && offer.site.file === step.file && offer.site.symbol === step.symbol).map(offer => offer.name.replace(/[_-]/g, ' '));
    return [
      [step.what, 3], [step.symbol, 2], [stage?.name, 2], [tools.join(' '), 2],
      [ai.some(item => item.output === 'image') ? 'image picture generate' : '', 2],
      [ai.flatMap(item => item.models.map(model => model.value)).join(' '), 1],
      [(step.details || []).map(item => item.text).join(' '), 1], [stage?.gist, 1], [names.get(part), 1], [path.posix.basename(step.file), 1],
    ];
  };
  const ranked = search.rank(items, words, fieldsOf, { limit: 400 });
  if (!ranked.length) return undefined;
  // A stage scores by its best three steps, so a long stage is not chosen for being long.
  const byStage = new Map<string, { part: string; stage: any; score: number; tops: number[] }>();
  for (const hit of ranked) {
    const key = hit.item.part + '|' + hit.item.stage?.id;
    const entry = byStage.get(key) ?? { part: hit.item.part, stage: hit.item.stage, score: 0, tops: [] };
    entry.tops = [...entry.tops, hit.score * 10 + hit.exact * 3 + hit.weight].sort((a, b) => b - a).slice(0, 3);
    entry.score = entry.tops.reduce((sum, value) => sum + value, 0);
    byStage.set(key, entry);
  }
  // A stage other parts call into is where a process runs; one that asks a picture model is
  // where pictures are made, when the query is about pictures.
  const aboutPictures = words.some((word: string) => search.matches('image picture visual diagram', [word]));
  for (const entry of byStage.values()) {
    if (!entry.stage) continue;
    const steps = new Set((stepsOf.get(entry.part) || []).filter(step => step.stage_id === entry.stage.id));
    const into = new Set(links.filter(link => link.from.part !== entry.part && (link.to.part === entry.part || link.candidates?.includes(entry.part)) && steps.has(stepAt(entry.part, link.to) as Step)).map(link => link.name));
    if (into.size) entry.score += 40 + 10 * Math.min(2, into.size - 1) + [...into].filter(name => search.matches(name, words)).length * 10;
    if (aboutPictures && aiSites.some(item => item.site.part === entry.part && item.output === 'image' && steps.has(stepAt(entry.part, item.site) as Step))) entry.score += 40;
    // Every word of the query in the stage's own name ("visuals" and "Make and approve visuals").
    if (words.every((word: string) => search.matches(entry.stage.name, [word]))) entry.score += 30;
  }
  const picked = chosen ? byStage.get(chosen.part + '|' + chosen.stage) ?? (() => { const stage = (stagesOf.get(chosen.part) || []).find(item => item.id === chosen.stage); return stage ? { part: chosen.part, stage, score: 0, tops: [] } : undefined; })() : undefined;
  const focus = picked ?? [...byStage.values()].filter(entry => entry.stage).sort((a, b) => b.score - a.score)[0];
  if (!focus) return undefined;
  const matchedIn = (part: string, stage: string) => ranked.filter((hit: any) => hit.item.part === part && hit.item.stage?.id === stage).slice(0, 4).map((hit: any) => hit.item.step.what || hit.item.step.symbol);

  const hop = (part: string, stage: string | undefined, role: FlowHop['role'], via?: WireLink): FlowHop => map.hop(part, stage, role, via, stage ? matchedIn(part, stage) : []);
  const wordsIn = (text: string) => search.matches(text, words) ? 2 : 0;
  // The stage of a part a link lands in, or else the one of its stages most like the query.
  const landing = (part: string, site: Site | undefined, fallback: WireLink[]) => {
    const own = stageOfSite(part, site);
    if (own) return own;
    for (const link of fallback) { const stage = stageOfSite(part, link.from.part === part ? link.from : link.to); if (stage) return stage; }
    return [...byStage.values()].filter(entry => entry.part === part).sort((a, b) => b.score - a.score)[0]?.stage?.id;
  };

  // 2. Upstream: who sets it off, following the calls into each stop, best evidence first.
  const hops: FlowHop[] = [hop(focus.part, focus.stage.id, 'here')];
  const inPath = new Set([focus.part]);
  map.upstream(hops, inPath, (part, stage) => hop(part, stage, 'on the way'), {
    fit: wordsIn,
    bonus: (part, stage) => (byStage.get(part + '|' + stage)?.score || 0) / 60,
    fallback: part => [...byStage.values()].filter(entry => entry.part === part).sort((a, b) => b.score - a.score)[0]?.stage?.id,
  });
  // The first stop starts it, unless it is the stop in focus (nothing calls into it).
  if (hops.length > 1 && hops[0]) hops[0].role = 'start';

  // 3. Then: what the stop in focus hands on (calls or files from its steps, when they match),
  //    and related parts: the ones reading the same project files it reads (a reviewer using
  //    the same rubric), at their stage that best fits.
  const here = hops.find(item => item.role === 'here') as FlowHop;
  const hereSteps = new Set((stepsOf.get(here.part) || []).filter(step => step.stage_id === here.stage));
  const bestStageOf = (part: string) => [...byStage.values()].filter(entry => entry.part === part && entry.stage).sort((a, b) => b.score - a.score)[0];
  const onward = links
    .filter(link => link.from.part === here.part && hereSteps.has(stepAt(here.part, link.from) as Step) && link.to.part && !inPath.has(link.to.part))
    .map(link => {
      const part = link.to.part as string, best = bestStageOf(part);
      return { link, part, stage: best && best.score >= focus.score * 0.3 ? best.stage.id : landing(part, link.to, []), score: (link.kind === 'file' ? 6 : 0) + wordsIn(link.name) + (best ? best.score / 20 : 0) };
    })
    .filter(item => item.score >= 6)
    .sort((a, b) => b.score - a.score);
  for (const item of onward.slice(0, 2)) {
    if (inPath.has(item.part)) continue;
    inPath.add(item.part);
    hops.push(hop(item.part, item.stage, 'then', item.link));
  }
  const assets = (wiring?.assets || []).filter(asset => asset.path && asset.kind !== 'runtime');
  const readsHere = new Set(assets.filter(asset => [...asset.readers, ...asset.users].some(user => user.part === here.part && hereSteps.has(stepAt(here.part, user) as Step))).map(asset => asset.path as string));
  const related = workflows
    .map((workflow: any) => workflow.id as string)
    .filter((part: string) => !inPath.has(part))
    .map((part: string) => {
      const shared = assets.filter(asset => readsHere.has(asset.path as string) && [...asset.readers, ...asset.users].some(user => user.part === part));
      return { part, shared: shared.map(asset => asset.path as string) };
    })
    .filter((item: { shared: string[] }) => item.shared.length >= 2)
    .sort((a: { shared: string[] }, b: { shared: string[] }) => b.shared.length - a.shared.length);
  for (const item of related.slice(0, 2)) {
    // Its stage: AI calls whose names fit the query, the files it shares, the query's words.
    const stages = (stagesOf.get(item.part) || []).map(stage => {
      const steps = new Set((stepsOf.get(item.part) || []).filter(step => step.stage_id === stage.id));
      const aiHere = aiSites.filter(site => site.site.part === item.part && steps.has(stepAt(item.part, site.site) as Step));
      const fits = aiHere.filter(site => search.matches([site.site.symbol, path.posix.basename(site.site.file), ...site.prompts].join(' '), words)).length;
      const sharedHere = assets.filter(asset => item.shared.includes(asset.path as string) && [...asset.readers, ...asset.users].some(user => user.part === item.part && steps.has(stepAt(item.part, user) as Step))).length;
      return { stage: stage.id, score: fits * 5 + (aiHere.length ? 2 : 0) + sharedHere * 2 + (byStage.get(item.part + '|' + stage.id)?.score || 0) / 20 };
    }).sort((a, b) => b.score - a.score);
    inPath.add(item.part);
    hops.push({ ...hop(item.part, stages[0]?.stage, 'related'), shares: item.shared });
  }
  const alternatives = [...byStage.values()]
    .filter(entry => entry.stage && entry !== focus)
    .sort((a, b) => b.score - a.score)
    .slice(0, Number(process.env.YAMORI_FLOW_ALTERNATIVES) || 3)
    .map(entry => ({ part: entry.part, partName: names.get(entry.part) || entry.part, stage: entry.stage.id, stageName: entry.stage.name, score: Math.round(entry.score) }));
  return { q, words, hops, score: Math.round(focus.score), ai: hops.reduce((count, item) => count + item.ai.length, 0), alternatives: [{ part: focus.part, partName: names.get(focus.part) || focus.part, stage: focus.stage.id, stageName: focus.stage.name, score: Math.round(focus.score) }, ...alternatives].slice(1) };
}

/**
 * A process named by a model (processes.ts), drawn like a search's path: its stops in order,
 * each reached by the strongest call from the stop before it (or from an earlier one), with
 * its AI calls and files. Stops that are not on the map are left out.
 */
export function flowAlong(
  stops: { part: string; stage: string }[],
  { db, wiring, q = '', process, story }: { db: any; wiring?: Wiring; q?: string; process: { id: string; name: string }; story?: string },
): Flow | undefined {
  const words = queryWords(q);
  const map = mapContext(db, wiring, words);
  const real = stops.filter(stop => (map.stagesOf.get(stop.part) || []).some(stage => stage.id === stop.stage));
  if (!real.length) return undefined;
  const inStage = (part: string, stage: string | undefined, site: Site) => !!stage && map.stageOfSite(part, site) === stage;
  const hops = real.map((stop, index) => map.hop(stop.part, stop.stage, index ? 'then' : 'start'));
  // A caller whose call is written in config, not in a stage: its stage that calls out most.
  const callsOut = (part: string) => {
    const count = new Map<string, number>();
    for (const link of map.links) {
      const stage = link.from.part === part && link.to.part !== part ? map.stageOfSite(part, link.from) : undefined;
      if (stage) count.set(stage, (count.get(stage) || 0) + 1);
    }
    return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  // What the code shows sets it off: the calls into its first stop, as a search follows them.
  const named = hops.length;
  map.upstream(hops, new Set(hops.map(item => item.part)), (part, stage) => map.hop(part, stage, 'on the way'), { fallback: callsOut, anyLanding: true });
  const added = hops.length - named;
  if (added) {
    (hops[added] as FlowHop).role = 'then';
    (hops[0] as FlowHop).role = 'start';
  }
  // Each later stop in another part than the one before it: reached by the strongest call from
  // the stop before, else from any stop before it (calls landing in its stage first). The next
  // stage of the same program needs no call.
  for (let index = added + 1; index < hops.length; index++) {
    const stop = hops[index] as FlowHop;
    if (hops[index - 1]?.part === stop.part) continue;
    for (const from of hops.slice(0, index).reverse()) {
      if (from.part === stop.part) continue;
      const calls = map.links.filter(link => link.from.part === from.part && (link.to.part === stop.part || link.candidates?.includes(stop.part)));
      const score = (link: WireLink) => (inStage(stop.part, stop.stage, link.to) ? 3 : 0) + (inStage(from.part, from.stage, link.from) ? 3 : 0) + (link.confidence === 'exact' ? 1 : 0) + (WEIGHT[link.kind] || 0);
      const best = calls.sort((a, b) => score(b) - score(a))[0];
      if (!best) continue;
      stop.via = { kind: best.kind, label: labelOf(best), names: [best.name], from: best.from, to: best.to };
      break;
    }
  }
  return { q: q || process.name, words, hops, score: 0, ai: hops.reduce((count, item) => count + item.ai.length, 0), alternatives: [], process, ...(story ? { story } : {}) };
}

// The map's parts, stages and steps with the wiring on them: which step a place in the code
// belongs to, a stage's AI calls and files, and a stop of a path as the panel shows it.
export function mapContext(db: any, wiring: Wiring | undefined, words: string[] = []) {
  const search = stepSearch();
  const workflows = db.workflows();
  const names = new Map<string, string>(workflows.map((workflow: any) => [workflow.id, workflow.name || workflow.id]));
  const stagesOf = new Map<string, any[]>(workflows.map((workflow: any) => [workflow.id, db.stages(workflow.id)]));
  const stepsOf = new Map<string, Step[]>(workflows.map((workflow: any) => [workflow.id, db.steps(workflow.id) as Step[]]));
  const aiSites = wiring?.ai || [];
  const offers = wiring?.offers || [];
  const links = (wiring?.links || []).filter(link => link.kind !== 'import' && link.from.part);
  // Calls from one part into another in plain words (link-words.ts): the map's words for what they reach.
  const stepWhat = new Map<string, string>();
  for (const steps of stepsOf.values()) for (const step of steps as any[]) if (step.what && !stepWhat.has(step.file + '#' + step.symbol)) stepWhat.set(step.file + '#' + step.symbol, step.what);
  const sayOf = (calls: WireLink[], from: string, to: string): string | undefined => {
    const kinds = [...new Set(calls.map(call => call.kind))];
    return linkWords({ from, to, kinds }, calls, { stepWords: (file, symbol) => stepWhat.get(file + '#' + symbol), ...(wiring?.logic ? { logic: wiring.logic } : {}), offers })?.say;
  };

  // Which step a place in the code belongs to: by name, then by its lines, in one part.
  const stepAt = (part: string, site: Site | undefined): Step | undefined => {
    if (!site) return undefined;
    const steps = stepsOf.get(part) || [];
    return steps.find(step => step.file === site.file && step.symbol === site.symbol) ||
      steps.find(step => step.file === site.file && step.line_start && site.line >= step.line_start && site.line <= (step.line_end || step.line_start));
  };
  const aiOf = (part: string, step: Step) => aiSites.filter(item => item.site.part === part && stepAt(part, item.site) === step);
  // A stage's AI calls, as the map says them (the step's AI note) and as wiring found them.
  const aiFor = (part: string, stage: string): FlowAi[] => {
    const steps = (stepsOf.get(part) || []).filter(step => step.stage_id === stage);
    const out: FlowAi[] = [];
    for (const step of steps) {
      const notes = (step.details || []).filter(item => item.kind === 'ai').map(item => item.text);
      const sites = aiOf(part, step);
      if (!notes.length && !sites.length) continue;
      const site: AiSite | undefined = sites[0];
      out.push({
        step: step.what || step.symbol, file: step.file, line: step.line_start || site?.site.line || 1, symbol: step.symbol,
        ...(notes[0] ? { note: notes[0] } : {}),
        output: sites.some(item => item.output === 'image') ? 'image' : 'text',
        models: sites.flatMap(item => item.models).map(model => ({ value: model.value, key: model.key, file: model.site.file, line: model.site.line, source: model.source })).filter((model, index, all) => all.findIndex(other => other.value === model.value && other.key === model.key) === index),
        ...(sites.length && sites.every(item => item.modelsBy === 'name') ? { likely: true } : {}),
        prompts: [...new Set(sites.flatMap(item => item.prompts))],
        ...(() => { const inputs = [...new Set(sites.flatMap(item => (item.inputs || []).filter(file => file.includes('/'))))]; return inputs.length ? { inputs } : {}; })(),
      });
    }
    return out;
  };
  // The files a stage reads and writes, from wiring's assets.
  const filesFor = (part: string, stage: string) => {
    const steps = new Set((stepsOf.get(part) || []).filter(step => step.stage_id === stage));
    const inStage = (site: Site) => site.part === part && steps.has(stepAt(part, site) as Step);
    const name = (asset: any) => asset.path || asset.pattern;
    const assets = wiring?.assets || [];
    return {
      reads: [...new Set(assets.filter(asset => [...asset.readers, ...asset.users].some(inStage)).map(name))].slice(0, 12),
      writes: [...new Set(assets.filter(asset => asset.writers.some(inStage)).map(name))].slice(0, 12),
    };
  };
  const stageOfSite = (part: string, site: Site | undefined) => stepAt(part, site)?.stage_id;
  const hop = (part: string, stage: string | undefined, role: FlowHop['role'], via?: WireLink, matched: string[] = []): FlowHop => {
    const stageRow = stage ? (stagesOf.get(part) || []).find(item => item.id === stage) : undefined;
    return {
      part, partName: names.get(part) || part, ...(stage ? { stage, stageName: stageRow?.name || stage } : {}), role,
      ...(via ? { via: { kind: via.kind, label: labelOf(via), ...((said => (said ? { say: said } : {}))(sayOf([via], via.from.part as string, part))), names: [via.name], from: via.from, to: via.to } } : {}),
      matched,
      // The AI calls that fit the query first (a picture judge before a script judge).
      ai: stage ? aiFor(part, stage).map((item, order) => ({ item, order, fit: search.matches([item.step, item.symbol, item.note, ...item.prompts, ...item.models.map(model => model.key)].join(' '), words) ? 1 : 0 })).sort((a, b) => b.fit - a.fit || a.order - b.order).map(entry => entry.item) : [],
      ...(stage ? filesFor(part, stage) : { reads: [], writes: [] }),
    };
  };
  // Who sets a path off: the calls into its first stop, then into the part before it, up to
  // four parts, best evidence first. Into the first stop only calls landing in its stage
  // count (any of its part's with `anyLanding`: a stop a model picked); further up, any. The caller's stage is the one whose calls land most
  // in the next stop; `fit` (a name's fit to a search) and `bonus` (a stage's own fit) break ties.
  const upstream = (
    hops: FlowHop[],
    inPath: Set<string>,
    make: (part: string, stage: string | undefined) => FlowHop,
    {
      fit = () => 0,
      bonus = () => 0,
      fallback = () => undefined,
      anyLanding = false,
    }: { fit?: (name: string) => number; bonus?: (part: string, stage: string) => number; fallback?: (part: string) => string | undefined; anyLanding?: boolean } = {},
  ) => {
    for (let depth = 0; depth < 4; depth++) {
      const target = hops[0];
      if (!target) return;
      const stepsHere = new Set((stepsOf.get(target.part) || []).filter(step => step.stage_id === target.stage));
      const lands = (link: WireLink) => stepsHere.has(stepAt(target.part, link.to) as Step);
      const incoming = links.filter(link => (link.to.part === target.part || link.candidates?.includes(target.part)) && !inPath.has(link.from.part as string) && (depth > 0 || anyLanding || lands(link)));
      if (!incoming.length) return;
      const score = (link: WireLink) => (lands(link) ? 6 : 0) + (link.confidence === 'exact' ? 1 : 0) + (WEIGHT[link.kind] || 0) + fit(link.name) + (stageOfSite(link.from.part as string, link.from) ? 1 : 0);
      const best = incoming.sort((a, b) => score(b) - score(a))[0] as WireLink;
      const from = best.from.part as string;
      const sameCaller = incoming.filter(link => link.from.part === from);
      const perStage = new Map<string, number>();
      for (const link of sameCaller) {
        const stage = stageOfSite(from, link.from);
        if (stage) perStage.set(stage, (perStage.get(stage) || 0) + 1 + (lands(link) ? 3 : 0) + fit(link.name));
      }
      for (const [stage, value] of perStage) perStage.set(stage, value + bonus(from, stage));
      const before = make(from, [...perStage].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback(from));
      const said = sayOf([best], from, target.part);
      target.via = { kind: best.kind, label: labelOf(best), ...(said ? { say: said } : {}), names: [...new Set(sameCaller.filter(link => link.kind === best.kind).map(link => link.name))].slice(0, 4), from: best.from, to: best.to };
      hops.unshift(before);
      inPath.add(from);
    }
  };
  return { search, workflows, names, stagesOf, stepsOf, aiSites, offers, links, stepAt, aiOf, aiFor, filesFor, stageOfSite, hop, upstream, sayOf };
}

function labelOf(link: WireLink): string {
  const verb: Record<string, string> = { tool: 'calls tool', route: 'requests', command: 'runs', topic: 'sends to', file: 'hands over', import: 'uses code from' };
  return `${verb[link.kind] || link.kind} ${link.name}`;
}
