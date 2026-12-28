// The map's meetings of open features (worktree-meets.ts), kept until something they are read from
// changes: the features' files, their commits, the branch they left, or the map. It watches the folders
// of the features' changed files and git's own record of commits and merges, and says when to ask
// again. The tests of a meeting (worktree-tests.ts) run a while after the last change, one pair at a
// time, and only in a trusted folder; what they say comes later.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WatcherFactory } from '../host/types.ts';
import { type ClashHow, mainHow, run, stampOf } from '../project/worktree-merge.ts';
import { defaultBase, gitFolders, worktreesNamed } from '../project/worktrees.ts';
import type { Managers } from '../agentwatch/orca-manager.ts';
import { ClashDesk, type Next, type SeenClash } from './clash-desk.ts';
import { codey } from './behaviour-words.ts';
import type { About } from './send-desk.ts';
import { type Tale, taleOf } from './meets-words.ts';
import { type Feature, type Meet, Meets, MEETS_LIMITS, type MeetsInput, type PairMeets, type Place } from './worktree-meets.ts';

const FOLDERS = 160;
const QUIET_MS = 6000;
// biome-ignore lint/suspicious/noExplicitAny: the map's store, untyped as in the rest of stages/.
type Db = any;
type Disposable = { dispose(): void };
export interface DeskHost {
  root: string;
  indexer: () => unknown;
  view: (file: string, text: string) => string;
  watcher: WatcherFactory;
  trusted: () => boolean;
  // Who can plan how two jobs go together (agentwatch/orca-manager.ts). None given: nobody is told.
  managers?: Managers;
  // Something changed: whoever shows the meetings should ask again.
  changed: () => void;
}
export interface Told {
  tag: string;
  pairs: { names: [string, string]; clean?: boolean; clash?: Clash; tidy?: PairMeets['tidy']; meets: (Meet & { what?: string; tale: Tale })[] }[];
}
// What git could not combine, by where it is on the map; off: some of it has no place there.
export interface Clash {
  how: ClashHow;
  at: { part: string; stage: string; how: ClashHow; gone?: string }[];
  off?: true;
  // Whether the manager of the two is planning it, or the choice is the person's (clash-desk.ts).
  next?: Next;
}
type Kept = { stamp: string; pair: PairMeets; one: Feature; other: Feature; tested?: boolean };

export class MeetsDesk {
  private readonly host: DeskHost;
  private readonly kept = new Map<string, Kept>();
  private readonly watched = new Map<string, Disposable>();
  private places: { rev: string; names: Map<string, string>; steps: Map<string, (Place & { symbol: string; what?: string })[]> } | undefined;
  private running: Promise<unknown> = Promise.resolve();
  private testing: AbortController | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private news: ReturnType<typeof setTimeout> | undefined;
  private told = 0;
  private closed = false;
  private readonly clashes: ClashDesk | undefined;
  // Where the features of the last look are, by name.
  private paths = new Map<string, string>();
  constructor(host: DeskHost) {
    this.host = host;
    const common = gitFolders(host.root)?.common;
    if (host.managers && common) this.clashes = new ClashDesk(common, { managers: host.managers, trusted: host.trusted, changed: () => { if (!this.closed) host.changed(); } });
  }

  private stepsOf(db: Db) {
    const rev = String(db.rev());
    if (this.places?.rev === rev) return this.places;
    const steps = new Map<string, (Place & { symbol: string; what?: string })[]>();
    const names = new Map<string, string>();
    for (const workflow of db.workflows()) {
      names.set(workflow.id, String(workflow.name || workflow.id));
      for (const stage of db.stages(workflow.id)) names.set(`${workflow.id}/${stage.id}`, String(stage.name || stage.id));
      for (const step of db.steps(workflow.id)) steps.set(step.file, [...(steps.get(step.file) ?? []), { part: workflow.id, stage: step.stage_id, symbol: String(step.symbol), ...(step.what && !codey(step.what) ? { what: step.what } : {}) }]);
    }
    this.places = { rev, names, steps };
    return this.places;
  }
  private stepOf(db: Db, file: string, names: string[]) {
    const rows = this.stepsOf(db).steps.get(file) ?? [];
    // An inner step is its outer one's; a method's class stands for it when it has no step of its own.
    const outer = names.flatMap((name) => [name, name.split('>')[0] as string]);
    for (const name of outer) {
      const own = rows.find((row) => row.symbol === name) ?? (rows.filter((row) => row.symbol.endsWith(`.${name}`)).length === 1 ? rows.find((row) => row.symbol.endsWith(`.${name}`)) : undefined);
      if (own) return own;
    }
    const holder = names[0]?.includes('.') ? rows.find((row) => row.symbol === names[0]?.split('.')[0]) : undefined;
    return holder;
  }
  private input(db: Db, landed: string | undefined): MeetsInput {
    return {
      root: this.host.root,
      indexer: this.host.indexer(),
      view: this.host.view,
      stepAt: (file, names) => {
        const at = this.stepOf(db, file, names);
        return at && { part: at.part, stage: at.stage, symbol: at.symbol };
      },
      // Only what the map says of this very step: what it says of the one around it is about other things.
      whatOf: (file, key, name) => {
        const rows = this.stepsOf(db).steps.get(file) ?? [];
        return (rows.find((row) => row.symbol === key) ?? (name ? rows.find((row) => row.symbol === name) : undefined))?.what;
      },
      homeOf: (file) => {
        const rows = this.stepsOf(db).steps.get(file) ?? [];
        return new Set(rows.map((row) => `${row.part}/${row.stage}`)).size === 1 && rows[0] ? { part: rows[0].part, stage: rows[0].stage } : undefined;
      },
      ...(landed ? { landed } : {}),
    };
  }

  /** The meetings of these features as they are now. `part`: told as each pair is read. */
  look(db: Db, names: string[], part?: (told: Told) => void): Promise<Told> {
    // One look at a time: the next finds what this one kept.
    const mine = this.running.then(() => this.read(db, names, part));
    this.running = mine.catch(() => undefined);
    return mine;
  }
  private async read(db: Db, names: string[], part?: (told: Told) => void): Promise<Told> {
    const { root } = this.host;
    const features: Feature[] = await worktreesNamed(root, [...new Set(names)].slice(0, MEETS_LIMITS.features));
    this.paths = new Map(features.map((one) => [one.name, one.path]));
    const landed = await defaultBase(root), tips = new Map<string, string>();
    for (const base of new Set([landed, ...features.map((one) => one.base)])) if (base) tips.set(base, (await run(root, ['rev-parse', '--verify', '-q', `${base}^{commit}`], {})).out.trim());
    this.watch(features);
    const map = crypto.createHash('sha1').update(JSON.stringify([this.stepsOf(db).rev, landed])).digest('hex');
    const stamp = (one: Feature) => `${stampOf(one)} ${one.base ? tips.get(one.base) : ''}`;
    const id = (one: Feature, other: Feature) => `${one.name}\0${other.name}`;
    let anew = false;
    const made: PairMeets[] = [], input = this.input(db, landed);
    for (const [at, one] of features.entries())
      for (const other of features.slice(at + 1)) {
        const key = id(one, other), now = `${map}\n${stamp(one)}\n${stamp(other)}`, before = this.kept.get(key);
        if (before?.stamp === now) { made.push(before.pair); continue; }
        // Read together below; the ones that stand are told of at once.
      }
    if (made.length && made.length < (features.length * (features.length - 1)) / 2) part?.(this.tell(db, made));
    const fresh = await Meets.of(input, features, (one, other) => {
      const before = this.kept.get(id(one, other));
      return before?.stamp === `${map}\n${stamp(one)}\n${stamp(other)}` ? before.pair : undefined;
    }, (one, other, pair) => {
      this.kept.set(id(one, other), { stamp: `${map}\n${stamp(one)}\n${stamp(other)}`, pair, one, other });
      anew = true;
      if (!made.includes(pair)) { made.push(pair); part?.(this.tell(db, made)); }
    });
    // A feature that is gone is not kept.
    const there = new Set(features.flatMap((one, at) => features.slice(at + 1).map((other) => id(one, other))));
    for (const key of this.kept.keys()) if (!there.has(key)) this.kept.delete(key);
    this.clashes?.see(fresh.flatMap((pair) => { const seen = this.seenOf(db, pair); return seen ? [seen] : []; }));
    if (anew || (!this.timer && !this.testing)) this.testLater(input);
    return this.tell(db, fresh);
  }
  // Each place of the map that holds a file git could not combine, and why.
  private clashOf(db: Db, { clashes }: PairMeets): Clash {
    const { steps } = this.stepsOf(db), at = new Map<string, Clash['at'][number]>();
    let off = false;
    for (const how of ['lines', 'gone', 'other'] as const)
      for (const one of clashes.filter((clash) => clash.how === how)) {
        const rows = steps.get(one.file) ?? (one.from ? steps.get(one.from) : undefined) ?? [];
        if (!rows.length) off = true;
        for (const { part, stage } of rows) if (!at.has(`${part}/${stage}`)) at.set(`${part}/${stage}`, { part, stage, how, ...(one.gone ? { gone: one.gone } : {}) });
      }
    return { how: mainHow(clashes), at: [...at.values()], ...(off ? { off: true as const } : {}) };
  }
  private seenOf(db: Db, pair: PairMeets): SeenClash | undefined {
    const [one, other] = pair.names.map((name) => this.paths.get(name));
    if (pair.clean !== false || !pair.clashes.length || !one || !other) return undefined;
    const { at, off } = this.clashOf(db, pair), { names } = this.stepsOf(db);
    return { names: pair.names, paths: [one, other], parts: [...new Set(at.map(({ part }) => names.get(part) ?? part))], ...(off ? { off } : {}), files: pair.clashes.map(({ file, how, gone, mark }) => ({ file, how, mark, ...(gone ? { gone } : {}) })) };
  }
  private nextOf(db: Db, pair: PairMeets): { next?: Next } {
    const seen = this.clashes && this.seenOf(db, pair), next = seen && this.clashes?.next(seen);
    return next ? { next } : {};
  }
  /** Where to look for what was said of these two in the last look, by its first words: for an agent the person
   * sends it to.
   * Undefined: it is not so any more. A feature can use several steps of another: all that was said so. */
  about(db: Db, names: string[], first: string): About | undefined {
    const pair = [...this.kept.values()].find((one) => names.length === 2 && one.pair.names.every((name) => names.includes(name)))?.pair;
    const [one, other] = pair?.names.map((name) => this.paths.get(name)) ?? [];
    const meets = pair ? (this.tell(db, [pair]).pairs[0]?.meets ?? []).filter((meet) => meet.tale.first === first) : [];
    const clash = pair && this.seenOf(db, pair);
    if (!pair || !one || !other || !meets.length) return undefined;
    const features = [{ name: pair.names[0], path: one }, { name: pair.names[1], path: other }];
    return {
      // The one it is sent from first.
      features: features.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name)),
      steps: meets.flatMap((meet) => Object.entries(meet.steps).flatMap(([name, steps]) => steps.map(({ file, symbol }) => ({ name, file, symbol })))),
      ...(clash ? { clash } : {}),
    };
  }
  private tell(db: Db, pairs: PairMeets[]): Told {
    const told = pairs.map((pair) => { const { names, clean, meets, tidy } = pair; return {
      names,
      ...(clean === undefined ? {} : { clean }),
      ...(clean === false ? { clash: { ...this.clashOf(db, pair), ...this.nextOf(db, pair) } } : {}),
      ...(Object.values(tidy).some((list) => list.length) ? { tidy } : {}),
      meets: meets.map((meet) => {
        const what = meet.touch?.does;
        const said = { ...meet, ...(what ? { what } : {}) }, { names: map } = this.stepsOf(db), ends = Object.values(meet.ends ?? {});
        // Inside one part they are told apart by its stages.
        const inside = ends.length > 1 && ends.every((one) => one.part === ends[0]?.part), apart = inside && new Set(ends.map((one) => one.stage)).size > 1;
        const place = (name: string) => { const end = meet.ends?.[name], stage = end && apart ? map.get(`${end.part}/${end.stage}`) : undefined; return stage ? `“${stage}”` : end && map.get(end.part); };
        return { ...said, tale: taleOf(said, { place, clash: clean === false }) };
      }),
    }; });
    return { tag: crypto.createHash('sha1').update(JSON.stringify(told)).digest('hex').slice(0, 12), pairs: told };
  }

  // --- the tests ---------------------------------------------------------------------------------------
  private testLater(input: MeetsInput): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.testing?.abort();
    this.testing = undefined;
    const waiting = () => [...this.kept.values()].find((one) => !one.tested && one.pair.clean && one.pair.cover.length);
    if (this.closed || !this.host.trusted() || !waiting()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const stop = new AbortController();
      this.testing = stop;
      void (async () => {
        for (let one = waiting(); one && !stop.signal.aborted; one = waiting()) {
          const pair = await Meets.tested(input, one.one, one.other, one.pair, stop.signal).catch(() => one?.pair as PairMeets);
          if (stop.signal.aborted) return;
          one.tested = true;
          if (pair !== one.pair) { one.pair = pair; this.host.changed(); }
        }
        if (this.testing === stop) this.testing = undefined;
      })();
    }, QUIET_MS);
    this.timer.unref?.();
  }

  // --- what tells it to look again ---------------------------------------------------------------------
  private watch(features: Feature[]): void {
    if (this.closed) return;
    const wanted = new Set<string>(), common = gitFolders(this.host.root)?.common;
    // Git writes a line here for each commit, merge and fetch.
    if (common) for (const folder of ['logs', 'logs/refs/heads', 'logs/refs/remotes/origin']) wanted.add(path.join(common, folder));
    for (const one of features) {
      const git = gitFolders(one.path);
      if (git) { wanted.add(path.join(git.gitDir, 'logs')); if (one.branch?.includes('/')) wanted.add(path.join(git.common, 'logs/refs/heads', path.dirname(one.branch))); }
      for (const file of one.files) if (wanted.size < FOLDERS) wanted.add(path.dirname(path.join(one.path, file.path)));
    }
    for (const [folder, watch] of this.watched) if (!wanted.has(folder)) { watch.dispose(); this.watched.delete(folder); }
    for (const folder of wanted) {
      if (this.watched.has(folder) || !fs.existsSync(folder)) continue;
      try {
        this.watched.set(folder, this.host.watcher.watch(folder, { ignore: /\.(?:lock|swp|tmp)$|~$|[\\/]\.(?:git|yamori)$/ }, () => this.again()));
      } catch {
        /* Asked for again from time to time by the page. */
      }
    }
  }
  private again(): void {
    clearTimeout(this.news);
    // Soon, and never more often than every two seconds however many files an agent writes.
    const wait = Math.max(300, this.told + 2000 - Date.now());
    this.news = setTimeout(() => { this.told = Date.now(); if (!this.closed) this.host.changed(); }, wait);
    this.news.unref?.();
  }
  dispose(): void {
    this.closed = true;
    this.clashes?.dispose();
    clearTimeout(this.timer);
    clearTimeout(this.news);
    this.testing?.abort();
    for (const watch of this.watched.values()) watch.dispose();
    this.watched.clear();
  }
}
