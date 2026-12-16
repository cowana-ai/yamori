// What happens for something you type into the map's search ("images", "billing emails"),
// as a path across the project's parts, without a model: the stage whose steps match it
// best, the parts that set it off (following the calls into it, wiring.ts), the parts it
// hands on to, and at every stop where AI is asked (the step, the model and where it is set,
// the prompt) and which files it reads and writes. M4 adds a model's plain-words story.
import path from 'node:path';
import { stepSearch } from '../shared/text.ts';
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
};
export type FlowHop = {
  part: string;
  partName: string;
  stage?: string;
  stageName?: string;
  role: 'start' | 'on the way' | 'here' | 'then' | 'related';
  // related: the files it shares with the stop in focus.
  shares?: string[];
  via?: { kind: string; label: string; names: string[]; from: Site; to: Site };
  matched: string[];
  ai: FlowAi[];
  reads: string[];
  writes: string[];
};
// alternatives: the next best stages, for "not this one?".
export type Flow = { q: string; words: string[]; hops: FlowHop[]; score: number; ai: number; alternatives: { part: string; partName: string; stage: string; stageName: string; score: number }[] };

// Words that ask how, not what: never searched for.
const FILLER = new Set('how where what which who when does do did the a an of for to in on is are be process processes flow pipeline path work works working happen happens step steps part parts made make'.split(' '));
const WEIGHT: Record<string, number> = { tool: 4, command: 4, route: 3, topic: 3, file: 2 };

type Step = { workflow_id: string; stage_id: string; file: string; symbol: string; what?: string; line_start?: number; line_end?: number; details?: { kind: string; text: string }[] };

// focus: a stage chosen instead of the best match (from "Not this? Also matches…").
export function flowFor(q: string, { db, wiring, focus: chosen }: { db: any; wiring?: Wiring; focus?: { part: string; stage: string } }): Flow | undefined {
  const search = stepSearch();
  const words = search.queryWords(q).filter((word: string) => !FILLER.has(word));
  if (!words.length) return undefined;
  const workflows = db.workflows();
  const names = new Map<string, string>(workflows.map((workflow: any) => [workflow.id, workflow.name || workflow.id]));
  const stagesOf = new Map<string, any[]>(workflows.map((workflow: any) => [workflow.id, db.stages(workflow.id)]));
  const stepsOf = new Map<string, Step[]>(workflows.map((workflow: any) => [workflow.id, db.steps(workflow.id) as Step[]]));
  const aiSites = wiring?.ai || [];
  const offers = wiring?.offers || [];

  // Which step a place in the code belongs to: by name, then by its lines, in one part.
  const stepAt = (part: string, site: Site | undefined): Step | undefined => {
    if (!site) return undefined;
    const steps = stepsOf.get(part) || [];
    return steps.find(step => step.file === site.file && step.symbol === site.symbol) ||
      steps.find(step => step.file === site.file && step.line_start && site.line >= step.line_start && site.line <= (step.line_end || step.line_start));
  };
  const aiOf = (part: string, step: Step) => aiSites.filter(item => item.site.part === part && stepAt(part, item.site) === step);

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
  const links = (wiring?.links || []).filter(link => link.kind !== 'import' && link.from.part);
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
  const hop = (part: string, stage: string | undefined, role: FlowHop['role'], via?: WireLink): FlowHop => {
    const stageRow = stage ? (stagesOf.get(part) || []).find(item => item.id === stage) : undefined;
    return {
      part, partName: names.get(part) || part, ...(stage ? { stage, stageName: stageRow?.name || stage } : {}), role,
      ...(via ? { via: { kind: via.kind, label: labelOf(via), names: [via.name], from: via.from, to: via.to } } : {}),
      matched: stage ? matchedIn(part, stage) : [],
      // The AI calls that fit the query first (a picture judge before a script judge).
      ai: stage ? aiFor(part, stage).map((item, order) => ({ item, order, fit: search.matches([item.step, item.symbol, item.note, ...item.prompts, ...item.models.map(model => model.key)].join(' '), words) ? 1 : 0 })).sort((a, b) => b.fit - a.fit || a.order - b.order).map(entry => entry.item) : [],
      ...(stage ? filesFor(part, stage) : { reads: [], writes: [] }),
    };
  };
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
  let current = hops[0] as FlowHop;
  for (let depth = 0; depth < 4; depth++) {
    const target: FlowHop = current;
    const stepsHere = new Set((stepsOf.get(target.part) || []).filter(step => step.stage_id === target.stage));
    // Into the stop in focus only the calls that land in its stage; further up, any of the part's.
    const incoming = links.filter(link => (link.to.part === target.part || link.candidates?.includes(target.part)) && !inPath.has(link.from.part as string) && (depth > 0 || stepsHere.has(stepAt(target.part, link.to) as Step)));
    if (!incoming.length) break;
    const score = (link: WireLink) =>
      (stepsHere.has(stepAt(target.part, link.to) as Step) ? 6 : 0) + (link.confidence === 'exact' ? 1 : 0) + (WEIGHT[link.kind] || 0) + wordsIn(link.name) + (stageOfSite(link.from.part as string, link.from) ? 1 : 0);
    const best = incoming.sort((a, b) => score(b) - score(a))[0] as WireLink;
    const from = best.from.part as string;
    const sameCaller = incoming.filter(link => link.from.part === from);
    // The caller's stage that calls into this stop most (its tool or command runs from there).
    const perStage = new Map<string, number>();
    // Calls landing in this stop's stage count most; the query's words only break ties.
    for (const link of sameCaller) {
      const stage = stageOfSite(from, link.from);
      if (stage) perStage.set(stage, (perStage.get(stage) || 0) + 1 + (stepsHere.has(stepAt(target.part, link.to) as Step) ? 3 : 0) + wordsIn(link.name));
    }
    for (const entry of byStage.values()) if (entry.part === from && entry.stage && perStage.has(entry.stage.id)) perStage.set(entry.stage.id, (perStage.get(entry.stage.id) || 0) + entry.score / 60);
    const callerStage = [...perStage].sort((a, b) => b[1] - a[1])[0]?.[0] ?? landing(from, best.from, sameCaller);
    const before = hop(from, callerStage, 'on the way');
    target.via = { kind: best.kind, label: labelOf(best), names: [...new Set(sameCaller.filter(link => link.kind === best.kind).map(link => link.name))].slice(0, 4), from: best.from, to: best.to };
    hops.unshift(before);
    inPath.add(from);
    current = before;
  }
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

function labelOf(link: WireLink): string {
  const verb: Record<string, string> = { tool: 'calls tool', route: 'requests', command: 'runs', topic: 'sends to', file: 'hands over', import: 'uses code from' };
  return `${verb[link.kind] || link.kind} ${link.name}`;
}
