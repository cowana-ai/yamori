// Two jobs git cannot join, told once to the manager that runs them both (agentwatch/orca-manager.ts),
// and the plan it brings back, for the map. A clash is the two checkouts and the very lines git could not
// join: seen again, by another look, another page or another Yamori, it is not told again; other lines are
// another clash. It is told when those lines have stood still for a moment, so an agent at work does not
// wake the manager with each save.
//
// Nothing here joins anything, writes a file of the project or starts an agent. With no manager there,
// nobody is told and the person has the choice. The manager's words come from its own chat, from between
// two marks it was asked to put around them; they are shown as text, and no file is named in them.
// What was told is kept in Yamori's own folder (clashes/), a file each.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../agentwatch/redact.ts';
import type { Managers } from '../agentwatch/orca-manager.ts';
import { homeDir } from '../paths.ts';
import { POKE } from '../project/transport.ts';
import type { ClashHow } from '../project/worktree-merge.ts';

export interface SeenClash {
  names: [string, string];
  paths: [string, string];
  // The map's names for the parts that hold it; off: some of it has no place there.
  parts: string[];
  off?: boolean;
  // mark: the lines git could not join, as one short id.
  files: { file: string; how: ClashHow; gone?: string; mark: string }[];
}
export interface Plan {
  changed?: string;
  keeps?: string;
  decide?: string;
  // Not in the three parts it was asked for: as it was written.
  text?: string;
}
// telling: the manager is there and is about to be told; planning: it was; plan: it answered; none: it
// brought none (why: in its words); you: no manager there, so the person chooses.
export interface Next {
  state: 'telling' | 'planning' | 'plan' | 'none' | 'you';
  plan?: Plan;
  why?: string;
}
interface Told {
  id: string;
  at: number;
  state: 'sending' | 'unsure' | 'told' | 'failed';
  manager: string;
  text: string;
  request?: string;
  plan?: Plan;
  why?: string;
  over?: true;
}

const SETTLE_MS = 20_000;
// The lines of two jobs changed after it was told: not told of that sooner than this, since agents at
// work can change them many times. A refused message is tried again after as long.
const APART_MS = 10 * 60_000;
const LOOK_MS = 15_000;
const REST_MS = 60_000;
const STALE_MS = 2 * 60_000;
// Where Orca cannot say whether the manager is still at it.
const GIVE_UP_MS = 30 * 60_000;
const FILES = 30;
const PART = 700;

const sha = (value: unknown) => crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex');
const pairOf = (clash: SeenClash) => sha([...clash.paths].sort()).slice(0, 10);
export const clashId = (clash: SeenClash) => `clash-${sha([[...clash.paths].sort(), clash.files.map(({ file, mark }) => [file, mark]).sort()]).slice(0, 10)}`;

const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''));
/** What git cannot join, a line for each file: for an agent, which has to read both sides. */
export function cannotJoin(clash: SeenClash): string {
  const [one, other] = clash.names;
  const did = (file: SeenClash['files'][number]) => {
    if (file.how === 'lines') return 'both changed the same lines';
    if (file.how === 'other') return 'both changed it, and it has no lines git can join';
    return file.gone ? `${file.gone} removed it, ${file.gone === one ? other : one} changed it` : 'one removed it, the other changed it';
  };
  const rest = clash.files.length - FILES;
  return `${clash.files.slice(0, FILES).map((file) => `- ${file.file}: ${did(file)}`).join('\n')}${rest > 0 ? `\n- and ${rest} more` : ''}`;
}
/** What the manager is told. It may name files: it has to read both sides. */
export function pokeOf(clash: SeenClash, id: string): string {
  const [one, other] = clash.names;
  const same = clash.files.some((file) => file.how === 'lines');
  const where = clash.parts.length ? ` On the map that is in ${list(clash.parts)}${clash.off ? ', and in places the map cannot show' : ''}.` : ' The map cannot show where.';
  return `${POKE}, not the person. A clash is told to you once; this one is ${id}.

Two jobs you manage clash: ${one} and ${other}. ${same ? 'Both changed the same lines, and git cannot join those lines by itself.' : 'Both changed the same thing, and git cannot join that by itself.'}${where} This clash alone does not mean a result is wrong.

${one} is in ${clash.paths[0]}
${other} is in ${clash.paths[1]}
What git cannot join:
${cannotJoin(clash)}

Read both sides, plan how they go together, and talk to the person about it. The person decides and does not read code, so write the plan in ordinary words, with no name of a file, a function or a command in it.

Nothing is to be joined until the person agrees. For this plan do not join the jobs, change a file or start another agent.

The person is looking at the map, and it shows them your plan. Write it in this chat between these two lines, with two or three short sentences after each heading. Write it again the same way if it changes.

PLAN ${id}
What each job changed: ...
What the plan keeps: ...
What you need to decide: ...
END ${id}

If you cannot plan it, write why in one plain sentence instead:

PLAN ${id}
CANNOT PLAN: ...
END ${id}`;
}

// The name of a file is not for the person: said as what it is.
const EXT = 'tsx?|jsx?|[cm][jt]s|py|go|rs|rb|java|kt|swift|cs|cpp|[ch]|php|vue|svelte|html?|s?css|md|mdx|json|ya?ml|toml|txt|sql|sh|lock|png|svg|jpe?g';
const FILE = new RegExp(`(?:[\\w@.~-]*[\\\\/])+[\\w@.-]+\\.(?:${EXT})\\b|(?<![\\w.])[\\w-][\\w.-]*\\.(?:${EXT})\\b|(?<![\\w/])(?:[\\w@.~-]*/){2,}[\\w@.-]*`, 'g');
const TOOLS = /^(?:node|next|vue|nuxt|d3|three|express)\.js$/i;
export const plain = (raw: string, most = PART) => {
  const said = redact(raw)
    .text.replace(/[`*]+|(?<!\w)[_#]+(?=\S)|(?<=\S)_+(?!\w)/g, '')
    .replace(FILE, (name) => (TOOLS.test(name) ? name : 'a file'))
    .replace(/^[\s>-]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return said.length > most ? `${said.slice(0, most - 1).trimEnd()}…` : said;
};
const HEADS: [keyof Plan, RegExp][] = [
  ['changed', /what each job changed(?:[^:\n]{0,30}:)?\W*/i],
  ['keeps', /what the plan (?:keeps|would keep)(?:[^:\n]{0,30}:)?\W*/i],
  ['decide', /what (?:you|the person) needs? to decide(?:[^:\n]{0,30}:)?\W*/i],
];
/** The plan a manager wrote for this clash, the latest; undefined when it wrote none. */
export function planIn(said: string[], id: string): { plan?: Plan; why?: string } | undefined {
  const block = new RegExp(`PLAN ${id}\\b[^\\n]*\\n([\\s\\S]*?)\\n[^\\n\\w]*END ${id}\\b`, 'g');
  for (const text of [...said].reverse())
    for (const [, body = ''] of [...text.matchAll(block)].reverse()) {
      const cannot = /^\W*CANNOT PLAN\W*([\s\S]*)$/i.exec(body);
      if (cannot) { const why = plain(cannot[1] ?? '', 300); if (/\w/.test(why)) return { why }; continue; }
      const at = HEADS.flatMap(([key, head]) => { const found = head.exec(body); return found ? [{ key, from: found.index, to: found.index + found[0].length }] : []; }).sort((a, b) => a.from - b.from);
      const plan: Plan = {};
      for (const [index, one] of at.entries()) { const part = plain(body.slice(one.to, at[index + 1]?.from)); if (/\w/.test(part)) plan[one.key] = part; }
      if (at.length < HEADS.length) { const whole = plain(body, PART * 2); if (/\w/.test(whole)) return { plan: { text: whole } }; continue; }
      if (Object.keys(plan).length) return { plan };
    }
  return undefined;
}

export class ClashDesk {
  private readonly host: { managers: Managers; trusted: () => boolean; changed: () => void; settleMs?: number; lookMs?: number; now?: () => number };
  private readonly folder: string;
  private seen = new Map<string, { clash: SeenClash; since: number }>();
  private readonly known = new Map<string, Next>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private working = false;
  private more = false;
  private closed = false;
  /** `repo`: what all checkouts of the project share (git's common folder). */
  constructor(repo: string, host: ClashDesk['host']) {
    this.host = host;
    this.folder = path.join(homeDir(), 'clashes', sha(repo).slice(0, 12));
  }
  private now() {
    return this.host.now?.() ?? Date.now();
  }
  /** What happens with this clash now; undefined until that is known. */
  next(clash: SeenClash): Next | undefined {
    return this.known.get(clashId(clash));
  }
  /** The clashes there are now: one that is gone is told of no more. */
  see(clashes: SeenClash[]): void {
    const now = this.now(), before = this.seen;
    this.seen = new Map(clashes.map((clash) => { const id = clashId(clash); return [id, { clash, since: before.get(id)?.since ?? now }]; }));
    for (const id of this.known.keys()) if (!this.seen.has(id)) this.known.delete(id);
    if ([...this.seen.keys()].some((id) => !before.has(id))) this.later(0);
  }
  dispose(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private later(ms: number): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.round(), ms);
    this.timer.unref?.();
  }
  private async round(): Promise<void> {
    if (this.closed) return;
    // One round at a time; what came meanwhile is in the next.
    if (this.working) { this.more = true; return; }
    this.working = true;
    const before = JSON.stringify([...this.known]);
    let wait = REST_MS;
    try {
      for (const [id, { clash, since }] of [...this.seen]) {
        if (this.closed) return;
        const { next, wait: own } = await this.step(id, clash, since).catch(() => ({ next: this.known.get(id), wait: REST_MS }));
        wait = Math.min(wait, own);
        if (next && this.seen.has(id)) this.known.set(id, next);
      }
    } finally {
      this.working = false;
    }
    if (this.closed) return;
    if (JSON.stringify([...this.known]) !== before) this.host.changed();
    if (this.seen.size) this.later(this.more ? 0 : wait);
    this.more = false;
  }
  private async step(id: string, clash: SeenClash, since: number): Promise<{ next: Next; wait: number }> {
    const settle = this.host.settleMs ?? SETTLE_MS, look = this.host.lookMs ?? LOOK_MS, you: Next = { state: 'you' };
    const file = path.join(this.folder, `${pairOf(clash)}-${id}.json`), told = this.read(file);
    if (told?.state === 'told') return this.hear(id, file, told, look);
    if (!this.host.trusted()) return { next: you, wait: REST_MS };
    if (told?.state === 'unsure') return this.send(id, file, told, look);
    // Another Yamori is telling it. One that stopped halfway may have told it: it is not told again.
    if (told?.state === 'sending') return this.now() - told.at < STALE_MS ? { next: { state: 'telling' }, wait: 2000 } : this.hear(id, file, told, look);
    if (told && this.now() - told.at < APART_MS) return { next: you, wait: REST_MS };
    const manager = await this.host.managers.of(clash.paths);
    if (!manager) return { next: you, wait: REST_MS };
    const still = Math.max(since + settle, this.lastOf(clash, id) + APART_MS) - this.now();
    if (still > 0) return { next: { state: 'telling' }, wait: Math.min(still, REST_MS) };
    const one: Told = { id, at: this.now(), state: 'sending', manager: manager.id, text: pokeOf(clash, id) };
    // Refused before: whoever makes the file of that refusal tries again, alone.
    if (told ? !this.claim(`${file}.${told.at}`, one) : !this.claim(file, one)) return { next: { state: 'telling' }, wait: 2000 };
    if (told) this.write(file, one);
    return this.send(id, file, one, look);
  }
  private async send(id: string, file: string, told: Told, look: number): Promise<{ next: Next; wait: number }> {
    const sent = await this.host.managers.tell(told.manager, told.text, told.request);
    if (sent.told) {
      const now: Told = { ...told, state: 'told', ...(sent.request ? { request: sent.request } : {}) };
      this.write(file, now);
      return { next: { state: 'planning' }, wait: look };
    }
    // Not known whether it was taken: the same send is asked after again, which never sends twice.
    if (sent.told === false && sent.lost) {
      const ask = sent.unsure && this.now() - told.at < STALE_MS;
      this.write(file, { ...told, state: ask ? 'unsure' : 'sending', ...(sent.unsure ? { request: sent.unsure } : {}) });
      return { next: { state: 'telling' }, wait: look };
    }
    this.write(file, { ...told, state: 'failed' });
    return { next: { state: 'you' }, wait: REST_MS };
  }
  private async hear(id: string, file: string, told: Told, look: number): Promise<{ next: Next; wait: number }> {
    // Asked first, so that what it said last is in what is read after.
    const over = told.over || (told.request ? await this.host.managers.over(told.request) : undefined) || (this.now() - told.at > (told.state === 'sending' ? STALE_MS : GIVE_UP_MS));
    const said = await this.host.managers.heard(told.manager), found = said && planIn(said, id);
    const { plan, why, ...rest } = told;
    const now: Told = { ...rest, ...(found ?? { ...(plan ? { plan } : {}), ...(why ? { why } : {}) }), ...(over ? { over: true as const } : {}) };
    if (JSON.stringify(now) !== JSON.stringify(told)) this.write(file, now);
    if (now.plan) return { next: { state: 'plan', plan: now.plan }, wait: Math.max(look, Math.min(REST_MS, look * 4)) };
    if (now.why !== undefined || over) return { next: { state: 'none', ...(now.why ? { why: now.why } : {}) }, wait: Math.max(look, Math.min(REST_MS, look * 4)) };
    return { next: { state: 'planning' }, wait: look };
  }

  // --- what was told ---------------------------------------------------------------------------------
  // When another clash of the same two was told last.
  private lastOf(clash: SeenClash, id: string): number {
    let last = 0;
    try {
      for (const name of fs.readdirSync(this.folder)) if (name.startsWith(`${pairOf(clash)}-`) && !name.includes(id)) { const one = this.read(path.join(this.folder, name)); if (one && one.state !== 'failed') last = Math.max(last, one.at); }
    } catch {
      /* Nothing told yet. */
    }
    return last;
  }
  private read(file: string): Told | undefined {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
    try {
      return JSON.parse(text) as Told;
    } catch {
      // Being written by another Yamori, or cut short: it was claimed, and is not told again.
      return { id: '', at: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? this.now(), state: 'sending', manager: '', text: '' };
    }
  }
  // Only one Yamori gets to make the file.
  private claim(file: string, told: Told): boolean {
    try {
      fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify(told), { flag: 'wx', mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }
  private write(file: string, told: Told): void {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(told), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
}
