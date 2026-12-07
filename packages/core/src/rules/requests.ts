// The rules view's requests (DESIGN v8 U4), shared by every host: read the rules, preview the
// exact diff a rule would make, and the writes you click (Add to rules, an edit in place,
// Delete, Move, a pin) through the U2 writer (files.ts), each with an Undo. Nothing is written
// without a click; the first rule in a project needs the sheet's yes (`confirm`). In
// Restricted Mode, or to a read-only file, the writer refuses and the answer says why.
import path from 'node:path';
import { AGENT_NAMES } from '../agentwatch/detect/view.ts';
import { ProblemMemory } from '../problems/memory.ts';
import type { Scope } from './block.ts';
import { AgentRules, type RulesResult, type Undo } from './files.ts';

export interface ViewRule {
  id: string;
  text: string;
  scope: Scope;
  pinned: boolean;
  created?: number;
  // From a message you sent an agent (the river's moment), or written by you.
  source?: { sessionId?: string; agent?: string; agentName?: string; ts?: number };
  by: 'message' | 'you';
}
export interface PartInfo {
  name: string;
  // The folder "this part" means for a rule (where its files are), and every folder it has.
  folder?: string;
  dirs: string[];
}
export interface RulesView {
  ok: boolean;
  error?: string;
  trusted: boolean;
  // You said yes to rules in this project's AGENTS.md (the first sheet).
  confirmed: boolean;
  // CLAUDE.md: has the import, would get it, or there is none (Claude Code then does not read AGENTS.md).
  claude: 'none' | 'add' | 'offer';
  rules: ViewRule[];
  parts: Record<string, PartInfo>;
}
export interface RulesAnswer {
  ok: boolean;
  type: string;
  notice?: string;
  // An Undo for the change just written (a token the host keeps).
  undo?: string;
  diff?: string;
  claude?: 'none' | 'add' | 'offer';
  // The first rule in a project: the sheet must say yes first.
  needsConfirm?: boolean;
  view: RulesView;
}
export interface RulesHost {
  root: string;
  home?: string;
  trusted: () => boolean;
  map?: { files?(): string[]; partsOf(file: string): string[]; partName(part: string): string };
  now?: () => number;
}

const TYPES = new Set([
  'agentView/rules',
  'agentView/rulePreview',
  'agentView/ruleAdd',
  'agentView/ruleEdit',
  'agentView/ruleDelete',
  'agentView/ruleMove',
  'agentView/rulePin',
  'agentView/ruleUndo',
  'agentView/suggestionDismiss',
]);
const undos = new Map<string, Map<string, Undo>>();
let seq = 0;

const dirOf = (file: string) => {
  const dir = path.posix.dirname(file);
  return dir === '.' ? '' : `${dir}/`;
};
/** Each part's folders on the map, and the one folder "this part" means (their common one). */
export function partFolders(map: RulesHost['map']): Record<string, PartInfo> {
  const out: Record<string, PartInfo> = {};
  if (!map?.files) return out;
  const byPart = new Map<string, string[]>();
  for (const file of map.files())
    for (const part of map.partsOf(file)) byPart.set(part, [...(byPart.get(part) ?? []), dirOf(file)]);
  const unique = new Map([...byPart].map(([part, dirs]) => [part, [...new Set(dirs)].sort()]));
  for (const [part, dirs] of byPart) {
    const own = unique.get(part) ?? [];
    const split = own.map((dir) => dir.split('/').filter(Boolean));
    const common: string[] = [];
    for (let i = 0; split.every((parts) => parts[i] !== undefined && parts[i] === split[0]?.[i]); i++)
      common.push(split[0]?.[i] as string);
    const shared = common.length ? `${common.join('/')}/` : '';
    // Their common folder, unless other parts live in it too (then it is not this part's):
    // the folder most of its files are in. A part at the root has none.
    const others = [...unique].some(
      ([other, list]) => other !== part && list.some((dir) => dir.startsWith(shared) && !own.includes(dir)),
    );
    const most = [...own].sort(
      (a, b) => dirs.filter((dir) => dir === b).length - dirs.filter((dir) => dir === a).length,
    )[0];
    const folder = shared && !others ? shared : most || undefined;
    out[part] = { name: map.partName(part), ...(folder ? { folder } : {}), dirs: own };
  }
  return out;
}

const agentRules = (host: RulesHost) =>
  new AgentRules(host.root, {
    ...(host.home ? { home: host.home } : {}),
    trusted: host.trusted,
    ...(host.now ? { now: host.now } : {}),
  });

/** The rules as AGENTS.md has them now (your hand edits included), with where each came from. */
export function rulesView(host: RulesHost, rules = agentRules(host)): RulesView {
  const read = rules.read();
  const side = rules.side();
  return {
    ok: read.ok,
    ...(read.error ? { error: read.error } : {}),
    trusted: host.trusted(),
    confirmed: !!side.confirmed,
    claude: read.claude.action,
    rules: read.rules.map((rule) => {
      const info = side.rules[rule.id];
      const source = info?.source?.sessionId
        ? {
            sessionId: info.source.sessionId,
            ...(info.source.agent
              ? {
                  agent: info.source.agent,
                  agentName: AGENT_NAMES[info.source.agent as keyof typeof AGENT_NAMES] ?? 'your agent',
                }
              : {}),
            ...(info.source.ts ? { ts: info.source.ts } : {}),
          }
        : undefined;
      return {
        id: rule.id,
        text: rule.text,
        scope: rule.scope,
        pinned: !!info?.pinned,
        ...(info?.created ? { created: info.created } : {}),
        ...(source ? { source } : {}),
        by: source ? 'message' : 'you',
      };
    }),
    parts: partFolders(host.map),
  };
}

// A scope from the page: the whole repo, or a folder inside it.
function scopeOf(value: unknown): Scope | undefined {
  if (value === 'repo') return 'repo';
  const folder = (value as { folder?: unknown } | undefined)?.folder;
  if (typeof folder !== 'string') return undefined;
  const clean = folder.replace(/\\/g, '/').replace(/^\.?\/+/, '');
  if (!clean || path.posix.isAbsolute(clean) || clean.split('/').includes('..')) return undefined;
  return { folder: clean };
}
const wordsOf = (value: unknown) =>
  typeof value === 'string' && value.trim() && value.length <= 400 ? value.replace(/\s+/g, ' ').trim() : undefined;
const where = (scope: Scope) => (scope === 'repo' ? 'the whole repo' : scope.folder);

/** One rules request; anything else is not this module's. */
export async function rulesRequest(
  value: { type?: string; [key: string]: unknown } | undefined,
  host: RulesHost,
): Promise<RulesAnswer | undefined> {
  if (!value?.type || !TYPES.has(value.type)) return undefined;
  const type = value.type;
  let rules: AgentRules;
  try {
    rules = agentRules(host);
  } catch (error) {
    const view: RulesView = {
      ok: false,
      error: (error as Error).message,
      trusted: host.trusted(),
      confirmed: false,
      claude: 'none',
      rules: [],
      parts: {},
    };
    return { ok: false, type, notice: 'This folder cannot be read.', view };
  }
  const mine = undos.get(rules.root) ?? new Map<string, Undo>();
  undos.set(rules.root, mine);
  const keep = (undo: Undo | undefined) => {
    if (!undo) return undefined;
    const token = `u${++seq}`;
    mine.set(token, undo);
    while (mine.size > 20) mine.delete(mine.keys().next().value as string);
    return token;
  };
  const answer = (result: RulesResult, notice: string): RulesAnswer => {
    const token = result.ok ? keep(result.undo) : undefined;
    return {
      ok: result.ok,
      type,
      notice: result.ok ? notice : (result.message ?? 'Nothing was written.'),
      ...(token ? { undo: token } : {}),
      ...(result.diff ? { diff: result.diff } : {}),
      view: rulesView(host, rules),
    };
  };
  const text = wordsOf(value.text);
  const scope = scopeOf(value.scope);
  const id = typeof value.id === 'string' ? value.id : undefined;
  const fail = (notice: string): RulesAnswer => ({ ok: false, type, notice, view: rulesView(host, rules) });

  if (type === 'agentView/rules') return { ok: true, type, view: rulesView(host, rules) };
  if (type === 'agentView/suggestionDismiss') {
    if (text) new ProblemMemory(host.root, { ...(host.home ? { home: host.home } : {}) }).dismissSuggestion(text);
    return { ok: true, type, view: rulesView(host, rules) };
  }
  if (type === 'agentView/rulePreview') {
    if (!text || !scope) return fail('A rule needs words and a place.');
    const preview = rules.preview(text, scope);
    return {
      ok: preview.ok,
      type,
      ...(preview.ok ? {} : { notice: preview.message ?? 'That rule cannot be added.' }),
      ...(preview.diff ? { diff: preview.diff } : {}),
      claude: preview.claude?.action ?? 'none',
      ...(preview.existing ? { notice: 'That rule is in AGENTS.md already.' } : {}),
      view: rulesView(host, rules),
    };
  }
  if (type === 'agentView/ruleAdd') {
    if (!text || !scope) return fail('A rule needs words and a place.');
    // The first rule in a project: only after the sheet's yes.
    if (!rules.confirmed() && value.confirm !== true)
      return { ...fail('Yamori asks once before it writes rules to this project.'), needsConfirm: true };
    // From the sheet: exactly the diff it showed, or nothing (the file changed since).
    if (typeof value.expect === 'string') {
      const now = rules.preview(text, scope);
      if ((now.diff ?? '') !== value.expect)
        return {
          ...fail('AGENTS.md changed since that diff was shown. Here is what it would change now.'),
          ...(now.diff ? { diff: now.diff } : {}),
          claude: now.claude?.action ?? 'none',
          needsConfirm: !rules.confirmed(),
        };
    }
    const source = value.source as
      | { sessionId?: unknown; agent?: unknown; ts?: unknown; message?: unknown }
      | undefined;
    const result = rules.add(text, scope, {
      source: 'click',
      confirm: value.confirm === true,
      ...(typeof source?.sessionId === 'string' ? { sessionId: source.sessionId } : {}),
      ...(typeof source?.agent === 'string' ? { agent: source.agent } : {}),
      ...(typeof source?.ts === 'number' ? { ts: source.ts } : {}),
      ...(typeof source?.message === 'string' ? { message: source.message } : {}),
    });
    if (result.ok && result.existing) return { ...answer(result, ''), notice: 'That rule is in AGENTS.md already.' };
    return answer(
      result,
      result.claude?.action === 'add' ? 'Added to AGENTS.md, and @AGENTS.md to CLAUDE.md.' : 'Added to AGENTS.md.',
    );
  }
  if (type === 'agentView/ruleUndo') {
    const undo = typeof value.undo === 'string' ? mine.get(value.undo) : undefined;
    if (!undo) return fail('That change cannot be undone any more.');
    const result = rules.undo(undo);
    if (result.ok) mine.delete(value.undo as string);
    return { ...answer({ ...result, undo: undefined }, 'Put back as it was.'), view: rulesView(host, rules) };
  }
  if (!id) return fail('Which rule?');
  if (type === 'agentView/ruleEdit')
    return text ? answer(rules.edit(id, text), 'Changed in AGENTS.md.') : fail('A rule needs words.');
  if (type === 'agentView/ruleDelete') return answer(rules.delete(id), 'Deleted from AGENTS.md.');
  if (type === 'agentView/ruleMove')
    return scope ? answer(rules.move(id, scope), `Moved to ${where(scope)}.`) : fail('Move it where?');
  if (type === 'agentView/rulePin') {
    if (!host.trusted()) return fail('This folder is in Restricted Mode: nothing changes here.');
    rules.pin(id, value.on === true);
    return { ok: true, type, view: rulesView(host, rules) };
  }
  return undefined;
}
