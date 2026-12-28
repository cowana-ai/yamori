// Where two features meet, though they changed different files and git can merge them, and whether that
// meeting is bad. Two features meet when they change the same step, file or part of the map, or when one
// changed a step and the new or changed code of the other calls it, reads a value it writes, or reaches
// it through a caller. Only a change in what a step does counts: a tidy is none, and neither is one that
// has landed. Whether it is bad is read from the two put together (project/worktree-combined.ts): can
// the step still be called the way the other calls it, and is what it gives back still what the other
// expects (step-fit.ts). What that cannot tell is not known, and is said so: never bad, never safe. The
// tests of a meeting can tell more (project/worktree-tests.ts), when the caller runs them.
//
// All from the code and git, with no model. Only the features' changed steps and the callers and
// readers of those are read, each file once for as long as its text is the same.
import crypto from 'node:crypto';
import { Bench, type Merged } from '../project/worktree-combined.ts';
import { runTests, scratch, TEST_LIMITS, type TestCopy } from '../project/worktree-tests.ts';
import type { ClashHow, Tree } from '../project/worktree-merge.ts';
import type { WorktreeFile } from '../project/worktrees.ts';
import { canon, type Code, type Parsers, parsersFor, langOf, localsOf, type Step, takes, walk } from './step-code.ts';
import { callFits, heldFits, resultFits, ruleFits, rulesChanged, type Verdict, type Why } from './step-fit.ts';
import { type Names, namesOf, said as plainName } from './step-names.ts';
import { commentOn, stepSays } from './step-says.ts';
import { actsOn, changeOf, gives, isNew } from './step-touch.ts';
import { compareRuns, type Example, sameAnswer, stepExample, useExample } from './step-run.ts';
import { type Held, readsOf, refsTo, sameStep, target, Version, writesOf } from './step-use.ts';
import { turn } from './turns.ts';

export const MEETS_LIMITS = { features: 10, files: 80, holders: 60, callers: 40, tests: 12 };

export type Feature = Tree & { branch?: string };
export interface Place {
  part: string;
  stage: string;
  // Its own step on the map.
  symbol?: string;
}
export interface MeetsInput {
  root: string;
  indexer: unknown;
  // As the map reads a file (a notebook as its code).
  view?: (file: string, text: string) => string;
  // Where a step is on the map; and a file, when all its steps are in one place.
  stepAt: (file: string, names: string[]) => Place | undefined;
  homeOf: (file: string) => Place | undefined;
  // What the map says exactly this step does.
  whatOf?: (file: string, key: string, name?: string) => string | undefined;
  // The default branch: what is committed there has landed.
  landed?: string;
}
export type MeetState = 'bad' | 'fine' | 'unknown';
// What the two of a meeting do in it, for saying it to a person (meets-words.ts). Only of the very steps
// that meet: what else is changing in them, or beside them, is not in here.
export interface Touch {
  // What the step does that is used, or that both change; `sure`: the map's own sentence.
  does?: string;
  sure?: true;
  // What the step that uses it does, and what it does with what it gets.
  user?: string;
  userSure?: true;
  acts?: string;
  // It has it done, and takes no answer back.
  nothing?: true;
  // It reads a value the other writes, instead of asking for it; the value in a plain word.
  reads?: true;
  // One file of the project that is not code: a page someone wrote, or another.
  file?: 'page' | 'other';
  value?: string;
  // What each changes there: the values it went by, and whether what is said of the whole change is said
  // of what the two share.
  change: Record<string, { values: { was: string; now: string }[]; whole: boolean; more?: string; less?: string; does?: string; sure?: true; others?: true }>;
}
// A changed step of one of the two.
export interface MeetStep {
  file: string;
  symbol: string;
  // The values it changes, when the code shows which was which.
  values?: { was: string; now: string }[];
}
export interface Meet {
  // use: one uses what the other changed; step, file, part: both changed the same one.
  // git: nothing else of the two meets, and git cannot combine them.
  how: 'use' | 'step' | 'file' | 'part' | 'git';
  state: MeetState;
  why?: Why | 'tests';
  was?: string;
  now?: string;
  times?: number;
  // For `use`: whose change it is, and who uses it (through another step).
  by?: string;
  user?: string;
  through?: true;
  // What it now asks for, or no longer gives, in a plain word.
  name?: string;
  // How it goes wrong, on one small example.
  example?: Example;
  // What each of the two steps is about, by whose it is.
  about?: Record<string, Names>;
  touch?: Touch;
  // Where it is on the map: the changed step's place, else the other's.
  at?: Place & { file: string };
  // Where each one's side of it is, when the map has that.
  ends?: Record<string, Place & { file: string }>;
  // What each has changed there.
  steps: Record<string, MeetStep[]>;
}
export interface PairMeets {
  names: [string, string];
  // Whether git can merge the two; absent when it gave no answer.
  clean?: boolean;
  // The files git could not combine: why, what each was called before, and who removed it.
  // mark: the very lines, as a short id: other lines are another clash.
  clashes: { file: string; from?: string; how: ClashHow; gone?: string; mark: string }[];
  // The steps each changed that do what they did before.
  tidy: Record<string, MeetStep[]>;
  meets: Meet[];
  // The meetings whose tests can say more, each with its steps: run on the two put together (tested).
  // shown: it is one of the meetings as it is. Kept here, not for the page.
  cover: { meet: Meet; steps: Pick<Step, 'file' | 'key' | 'name' | 'owner'>[]; shown: boolean }[];
}

interface Change {
  file: string;
  key: string;
  name: string;
  before?: Step;
  after?: Step;
  // It does the same as before: it counts only when the other can no longer reach it.
  tidy: boolean;
  // The step it became, when it is there under another name or in another file.
  to?: Step;
  // The same step where the two still share it, under its old file name.
  from: string;
}
// How a step uses the other's, where it does.
interface Used {
  acts?: string | undefined;
  nothing?: true;
  reads?: string;
}
interface Side {
  tree: Feature;
  commit: string;
  base: string;
  own: Version;
  was: Version;
  changes: Change[];
  // Files that are no code, with other text than before.
  others: Set<string>;
}

const isTest = (file: string) => /(^|\/)(tests?|__tests__|specs?|e2e)\/|[._-](test|spec)\.[^/.]+$|(^|\/)(test_[^/]*|conftest)\.py$/i.test(file);
const LOCKS = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/;
const id = (step: { file: string; key: string }) => `${step.file}#${step.key}`;
// A caller in Python can name what it gives.
const nameless = (step: Step) => !/\.py$/.test(step.file);

export class Meets {
  private readonly bench: Bench;
  private readonly input: MeetsInput;
  private readonly versions = new Map<string, Promise<Version>>();
  private readonly sides = new Map<string, Promise<Side | undefined>>();
  private constructor(bench: Bench, input: MeetsInput) {
    this.bench = bench;
    this.input = input;
  }
  /** The meetings of each two of these features, in the order given. */
  static async of(input: MeetsInput, features: Feature[], known: (one: Feature, other: Feature) => PairMeets | undefined = () => undefined, onPair?: (one: Feature, other: Feature, pair: PairMeets) => void): Promise<PairMeets[]> {
    const list = features.slice(0, MEETS_LIMITS.features), out: PairMeets[] = [];
    let work: Meets | undefined;
    try {
      for (const [at, one] of list.entries())
        for (const other of list.slice(at + 1)) {
          const before = known(one, other);
          if (before) { out.push(before); continue; }
          if (!work) { const bench = Bench.open(input.root); if (!bench) return out; work = new Meets(bench, input); }
          const made = await work.pair(one, other);
          if (made) { out.push(made); onPair?.(one, other, made); }
          await turn();
        }
    } finally {
      work?.bench.close();
    }
    return out;
  }

  /** What the tests of two features' meetings say, on the two put together: the same answer, with those
   * whose tests fail there, though they pass in each alone, called bad. This runs the project's code. */
  static async tested(input: MeetsInput, one: Feature, other: Feature, pair: PairMeets, signal?: AbortSignal): Promise<PairMeets> {
    if (!pair.clean || !pair.cover.length) return pair;
    const bench = Bench.open(input.root);
    if (!bench) return pair;
    const work = new Meets(bench, input), copies = new Map<string, TestCopy>();
    try {
      const [a, b] = [await bench.commitOf(one), await bench.commitOf(other)], merged = a && b && (await bench.merge(a, b));
      if (!a || !b || !merged || !merged.clean) return pair;
      const covers: { meet: Meet; shown: boolean; files: string[] }[] = [];
      for (const { meet, steps, shown: seen } of pair.cover) covers.push({ meet, shown: seen, files: await work.testsOf(merged.tree, steps) });
      const run = async (of: string, files: string[]) => {
        let copy = copies.get(of);
        if (!copy) { copy = scratch(); copies.set(of, copy); if (!(await bench.writeOut(of, copy.dir))) return 'none' as const; }
        return signal?.aborted ? ('none' as const) : runTests(copy.dir, files, [one.path, other.path, input.root], signal);
      };
      const all = [...new Set(covers.flatMap((cover) => cover.files))];
      // Together first: when they pass, nothing more is run.
      if (!all.length || (all.length <= TEST_LIMITS.files && (await run(merged.tree, all)) !== 'failed')) return pair;
      const bad = new Set<Meet>();
      const told = new Map<string, boolean>();
      for (const { meet, files } of covers.slice(0, MEETS_LIMITS.tests)) {
        const mine = files.slice(0, TEST_LIMITS.files), key = mine.join('\n');
        // It fails together, twice, and in neither alone.
        if (mine.length && !told.has(key)) told.set(key, (await run(merged.tree, mine)) === 'failed' && (await run(a, mine)) !== 'failed' && (await run(b, mine)) !== 'failed' && (await run(merged.tree, mine)) === 'failed');
        if (told.get(key)) bad.add(meet);
      }
      if (!bad.size) return pair;
      const change = (meet: Meet): Meet => (bad.has(meet) ? { ...meet, state: 'bad', why: 'tests' } : meet);
      const meets = [...pair.meets, ...pair.cover.filter((cover) => !cover.shown && bad.has(cover.meet)).map((cover) => cover.meet)].map(change);
      return { ...pair, meets: meets.sort((x, y) => Number(x.state !== 'bad') - Number(y.state !== 'bad')), cover: [] };
    } finally {
      for (const copy of copies.values()) copy.close();
      bench.close();
    }
  }
  // The test files that use one of these steps.
  private async testsOf(of: string, steps: Pick<Step, 'file' | 'key' | 'name' | 'owner'>[]): Promise<string[]> {
    const version = await this.version(of), names = [...new Set(steps.flatMap((step) => (/^(?:constructor|__init__)$/.test(step.name) ? (step.owner ?? []) : step.name)))];
    const files = (await this.bench.holding(of, names)).filter((file) => version.files.has(file) && langOf(file) && isTest(file)).slice(0, MEETS_LIMITS.holders);
    await this.ready(of, [...files, ...steps.map((step) => step.file)]);
    const wanted = steps.flatMap((step) => version.step(step) ?? []), own = new Set(steps.map((step) => step.file)), out: string[] = [];
    for (const file of files) {
      await turn();
      const list = version.code(file)?.steps ?? [];
      if (own.has(file) || list.some((step) => refsTo(version, step, wanted).length)) out.push(file);
    }
    return out;
  }

  private version(of: string): Promise<Version> {
    const known = this.versions.get(of) ?? this.open(of);
    this.versions.set(of, known);
    return known;
  }
  private async open(of: string, instead?: (file: string) => string | undefined): Promise<Version> {
    const list = await this.bench.list(of), files = new Set([...list.keys()].filter((file) => !/(^|\/)node_modules\//.test(file)));
    const parsers: Parsers = await parsersFor(this.input.indexer, files);
    return new Version(parsers, files, (file) => {
      const other = instead?.(file), text = other ?? this.bench.text(list.get(file) ?? '');
      return text === undefined ? undefined : (this.input.view?.(file, text) ?? text);
    });
  }
  // These files of a commit, read in one go.
  private async ready(of: string, files: Iterable<string>): Promise<void> {
    const list = await this.bench.list(of);
    await this.bench.fetch([...files].flatMap((file) => list.get(file) ?? []));
  }
  // And what these bring in: read in one go too, not one by one as each is asked for.
  private async around(of: string, files: string[]): Promise<void> {
    await this.ready(of, files);
    const version = await this.version(of), near = new Set<string>();
    for (const file of files) { await turn(); for (const binding of version.code(file)?.imports.values() ?? []) for (const found of version.resolve(file, binding).slice(0, 4)) near.add(found); }
    await this.ready(of, near);
  }

  // --- what a feature changed -------------------------------------------------------------------------
  private side(tree: Feature): Promise<Side | undefined> {
    const known = this.sides.get(tree.name) ?? this.read(tree);
    this.sides.set(tree.name, known);
    return known;
  }
  private async read(tree: Feature): Promise<Side | undefined> {
    const commit = await this.bench.commitOf(tree);
    // What is committed on the default branch itself has landed: only what is not committed is its own.
    const home = !!tree.branch && !!this.input.landed && tree.branch === this.input.landed.replace(/^origin\//, '');
    const base = home ? tree.head : (tree.mergeBase ?? tree.head);
    if (!commit || !base) return undefined;
    const files = (home ? tree.files.filter((file) => file.uncommitted) : [...tree.files]).sort((x, y) => Number(isTest(x.path)) - Number(isTest(y.path))).slice(0, MEETS_LIMITS.files);
    const code = files.filter((file) => langOf(file.path));
    await Promise.all([this.around(commit, code.map((file) => file.path)), this.around(base, code.map((file) => file.from ?? file.path))]);
    const [own, was] = await Promise.all([this.version(commit), this.version(base)]);
    let changes = await this.compare(was, own, code);
    const others = new Set<string>(), [now, old] = [await this.bench.list(commit), await this.bench.list(base)];
    for (const file of files) if (!langOf(file.path) && !LOCKS.test(file.path) && now.get(file.path) !== old.get(file.from ?? file.path)) others.add(file.path);
    // In the branch it left already: it has landed.
    const tip = tree.base && !home ? await this.bench.idOf(tree.base) : undefined;
    if (tip && tip !== base) {
      const there = await this.version(tip), list = await this.bench.list(tip);
      await this.ready(tip, code.map((file) => file.path));
      changes = changes.filter((change) => !same(there.step({ file: change.file, key: change.key }), change.after));
      for (const file of others) if (list.get(file) === now.get(file)) others.delete(file);
    }
    return { tree, commit, base, own, was, changes, others };
  }
  private async compare(was: Version, own: Version, files: WorktreeFile[]): Promise<Change[]> {
    const out: Change[] = [];
    const added: Change[] = [], gone: Change[] = [];
    for (const { path: file, from = file } of files) {
      const [old, now] = [was.code(from)?.steps ?? [], own.code(file)?.steps ?? []];
      const fresh = new Map(now.filter((one) => !one.owner && !old.some((other) => other.key === one.key)).map((one) => [one.name, one]));
      const left = new Map(old.filter((one) => !one.owner && !now.some((other) => other.key === one.key)).map((one) => [one.name, one]));
      const seen = new Set<string>();
      for (const after of now) {
        await turn();
        if (seen.has(after.key)) continue;
        seen.add(after.key);
        const before = old.find((one) => one.key === after.key);
        const change: Change = { file, from, key: after.key, name: after.name, after, tidy: false, ...(before ? { before } : {}) };
        if (!before) { added.push(change); continue; }
        // The same text again: not changed at all.
        const plain = canon(before) === canon(after) || canon(bodied(before)) === canon(bodied(after)), named = nameless(after) || takes(before) === takes(after);
        if (plain && named) continue;
        change.tidy = named && (canon(before, left) === canon(after, fresh) || sameAnswer(before, was, after, own));
        out.push(change);
      }
      for (const before of old) if (!now.some((one) => one.key === before.key)) gone.push({ file, from, key: before.key, name: before.name, before, tidy: false });
      // A whole file that moved: what others reach it by is gone, though it does the same.
      if (from !== file) for (const after of now) { const before = old.find((one) => one.key === after.key); if (before && !out.some((one) => one.after === after)) gone.push({ file: from, from, key: before.key, name: before.name, before, to: after, tidy: true }); }
    }
    // Moved or named anew: the same step somewhere else.
    for (const one of gone) {
      if (one.to || !one.before || one.before.kind === 'top') continue;
      const bare = canon(one.before), to = added.find((two) => two.after && !two.tidy && canon(two.after) === bare && (two.name === one.name || bare.length > 24)) ?? added.find((two) => two.name === one.name && two.after?.kind === one.before?.kind && two.file !== one.file);
      if (!to?.after) continue;
      one.to = to.after;
      if (canon(to.after) === bare) { one.tidy = true; to.tidy = true; }
    }
    // A helper taken out of a step that was only tidied is part of that tidy.
    const real = [...out, ...added].filter((one) => !one.tidy);
    for (const one of added) if (!one.tidy && out.some((two) => two.tidy && two.after?.names.has(one.name)) && !real.some((two) => two !== one && two.after?.names.has(one.name))) one.tidy = true;
    // And one put back into it.
    for (const one of gone) if (!one.tidy && out.some((two) => two.tidy && two.before?.names.has(one.name))) one.tidy = true;
    return [...out, ...added, ...gone];
  }

  // --- two of them ----------------------------------------------------------------------------------------
  private async pair(one: Feature, other: Feature): Promise<PairMeets | undefined> {
    const [a, b] = await Promise.all([this.side(one), this.side(other)]);
    if (!a || !b) return undefined;
    const merged = await this.bench.merge(a.commit, b.commit);
    const out: PairMeets = { names: [one.name, other.name], clashes: merged ? await this.clashes(a, b, merged) : [], tidy: {}, meets: [], cover: [], ...(merged ? { clean: merged.clean } : {}) };
    const shared = await this.bench.common(one.head, other.head);
    const [mine, theirs] = [await this.apart(a, b, shared), await this.apart(b, a, shared)];
    out.tidy = { [one.name]: mine.filter((change) => change.tidy).map(said), [other.name]: theirs.filter((change) => change.tidy).map(said) };
    const found: { meet: Meet; cover: Step[]; quiet: boolean }[] = [];
    // The same step in both.
    const both = new Set<string>();
    for (const x of mine) {
      const y = theirs.find((two) => two.file === x.file && two.key === x.key);
      if (!y || x.tidy || y.tidy) continue;
      both.add(id(x));
      if (x.after?.kind === 'top' && !x.after.body.c.length) continue;
      found.push({ meet: this.at({ how: 'step', state: x.after && y.after && canon(x.after) === canon(y.after) ? 'fine' : 'unknown', steps: { [one.name]: [said(x)], [other.name]: [said(y)] }, touch: this.both([[a, [x]], [b, [y]]]) }, [x, y]), cover: [x.after ?? x.before].filter((step): step is Step => !!step), quiet: isTest(x.file) });
    }
    if (merged) {
      found.push(...(await this.uses(a, mine, b, theirs, merged)));
      await turn();
      found.push(...(await this.uses(b, theirs, a, mine, merged)));
    }
    // The same file, and nothing in it that says more.
    const real = (list: Change[]) => list.filter((change) => !change.tidy && !isTest(change.file));
    const told = (file: string) => found.some(({ meet, quiet }) => !quiet && Object.values(meet.steps).every((steps) => steps.some((step) => step.file === file)));
    const files = new Set(real(mine).map((change) => change.file).filter((file) => real(theirs).some((change) => change.file === file)));
    for (const file of files) {
      if (told(file)) continue;
      const [x, y] = [real(mine), real(theirs)].map((list) => list.filter((change) => change.file === file)) as [Change[], Change[]];
      if (x.every((change) => both.has(id(change))) && y.every((change) => both.has(id(change)))) continue;
      found.push({ meet: this.at({ how: 'file', state: 'unknown', steps: { [one.name]: x.map(said), [other.name]: y.map(said) }, touch: this.both([[a, x], [b, y]]) }, [...x, ...y]), cover: [], quiet: false });
    }
    for (const file of a.others) {
      if (!b.others.has(file)) continue;
      const [x, y] = [(await this.bench.list(a.commit)).get(file), (await this.bench.list(b.commit)).get(file)];
      const home = this.input.homeOf(file);
      found.push({ meet: { how: 'file', state: x === y ? 'fine' : 'unknown', touch: { file: /(?:\.(?:md|mdx|txt|rst|adoc)|(?:^|\/)[A-Z]+)$/.test(file) ? 'page' : 'other', change: {} }, ...(home ? { at: { ...home, file }, ends: { [one.name]: { ...home, file }, [other.name]: { ...home, file } } } : {}), steps: { [one.name]: [{ file, symbol: '' }], [other.name]: [{ file, symbol: '' }] } }, cover: [], quiet: false });
    }
    // The same part, and nothing in it that says more.
    const parts = (list: Change[]) => { const at = new Map<string, Change[]>(); for (const change of real(list)) { const place = this.place(change); if (place) at.set(place.part, [...(at.get(place.part) ?? []), change]); } return at; };
    const [x, y] = [parts(mine), parts(theirs)];
    for (const [part, own] of x) {
      const others = y.get(part);
      if (!others || found.some(({ meet, quiet }) => !quiet && meet.at?.part === part)) continue;
      found.push({ meet: this.at({ how: 'part', state: 'unknown', steps: { [one.name]: own.map(said), [other.name]: others.map(said) }, touch: this.both([[a, own], [b, others]]) }, [...own, ...others]), cover: [], quiet: false });
    }
    const worth = { bad: 0, unknown: 1, fine: 2 }, kind = { use: 0, step: 1, file: 2, part: 3, git: 4 };
    found.sort((p, q) => worth[p.meet.state] - worth[q.meet.state] || kind[p.meet.how] - kind[q.meet.how] || Number(!p.meet.at) - Number(!q.meet.at));
    for (const { meet, cover, quiet } of found) {
      // A test or a type that uses it says something only when it no longer fits.
      const hidden = quiet && meet.state !== 'bad';
      if (meet.state !== 'bad' && cover.length) out.cover.push({ meet, steps: cover.map(({ file, key, name, owner }) => ({ file, key, name, ...(owner ? { owner } : {}) })), shown: !hidden });
      if (!hidden) out.meets.push(meet);
    }
    if (merged && !merged.clean && !out.meets.length) out.meets.push({ how: 'git', state: 'unknown', steps: { [one.name]: [], [other.name]: [] } });
    return out;
  }
  private async clashes(a: Side, b: Side, merged: Merged): Promise<PairMeets['clashes']> {
    if (merged.clean) return [];
    const [mine, theirs, together] = await Promise.all([a.commit, b.commit, merged.tree].map((of) => this.bench.list(of)));
    if (!mine || !theirs || !together) return [];
    // Between git's marks is what each side has there; what else changes in the file does not count.
    const apart = (file: string) => this.bench.text(together.get(file) ?? '')?.match(/^<{7} [^\n]*\n[\s\S]*?^>{7} /gm)?.map((part) => part.replace(/^(?:<{7}|\|{7}|>{7}) .*$/gm, '')).join('\n');
    const markOf = (file: string, how: ClashHow) => crypto.createHash('sha1').update((how === 'lines' ? apart(file) : undefined) ?? [mine.get(file), theirs.get(file)].sort().join(' ')).digest('hex').slice(0, 12);
    return merged.clashes.map(({ file, how }) => {
      const from = [...a.tree.files, ...b.tree.files].find((one) => one.path === file && one.from)?.from;
      const gone = how !== 'gone' || mine.has(file) === theirs.has(file) ? undefined : mine.has(file) ? b.tree.name : a.tree.name;
      return { file, how, mark: markOf(file, how), ...(from ? { from } : {}), ...(gone ? { gone } : {}) };
    });
  }
  // What is one's own of the two: not what both have from before they parted.
  private async apart(one: Side, other: Side, shared: string | undefined): Promise<Change[]> {
    let list = one.changes;
    if (shared && shared !== one.base) {
      await this.ready(shared, list.map((change) => change.from));
      const then = await this.version(shared);
      list = list.filter((change) => !same(then.step({ file: change.file, key: change.key }), change.after));
    }
    // The other left after this had landed.
    await this.ready(other.commit, list.map((change) => change.file));
    return list.filter((change) => {
      if (other.changes.some((two) => two.file === change.file && two.key === change.key)) return true;
      const there = other.own.step({ file: change.file, key: change.key });
      return change.after ? !there || !same(there, change.after) : !!there;
    });
  }
  private place(change: Pick<Change, 'file' | 'from' | 'key' | 'name'>): (Place & { file: string }) | undefined {
    const names = [change.key, change.name];
    for (const file of new Set([change.file, change.from])) { const at = this.input.stepAt(file, names) ?? this.input.homeOf(file); if (at) return { ...at, file }; }
    return undefined;
  }
  private at(meet: Meet, steps: Change[]): Meet {
    const places = steps.map((step) => this.place(step)).filter((one) => !!one);
    const at = places.find((one) => one.symbol) ?? places[0];
    return at ? { ...meet, at, ends: Object.fromEntries(Object.keys(meet.steps).map((name) => [name, at])) } : meet;
  }

  // What one changed, and what the other's changed code does with it.
  private async uses(changer: Side, changes: Change[], user: Side, theirs: Change[], merged: Merged): Promise<{ meet: Meet; cover: Step[]; quiet: boolean }[]> {
    const wanted = changes.filter((change) => change.before && change.before.kind !== 'top' && change.before.kind !== 'test');
    const callers = theirs.filter((change) => change.after && !change.tidy);
    if (!wanted.length || !callers.length) return [];
    const own = user.own;
    // The step as the user has it, and whether it changed that one too.
    const there = new Map<Step, Change>();
    for (const change of wanted) { const step = own.step({ file: change.from, key: change.key }) ?? own.step(change); if (step) there.set(step, change); }
    if (!there.size) return [];
    // Where git cannot combine a file, the step that uses it is read as its own feature has it.
    const together = await this.together(changer, user, merged), apart = merged.clean ? together : await this.together(user, changer, merged);
    const out = new Map<string, { change: Change; states: { verdict?: Verdict; caller: Change; through: boolean; use?: Used }[] }>();
    const note = (change: Change, caller: Change, through: boolean, verdict?: Verdict, use?: Used) => {
      const key = id(change), known = out.get(key) ?? { change, states: [] };
      known.states.push({ caller, through, ...(verdict ? { verdict } : {}), ...(use ? { use } : {}) });
      out.set(key, known);
    };
    const methods = await this.namesakes(user.commit, own, [...there.keys()]);
    const direct = new Set<string>();
    for (const caller of callers) {
      await turn();
      const step = caller.after as Step;
      for (const ref of refsTo(own, step, [...there.keys()], methods)) {
        const change = there.get([...there.keys()].find((one) => sameStep(one, ref.to)) as Step);
        // It was there before this feature: the feature did not make the two meet.
        if (ref.node ? !isNew(caller.before, step, ref.node) : caller.before?.types.has(ref.to.name)) continue;
        // One that is inside the other, or the same one, is not a use of it.
        if (!change || (caller.file === change.file && (caller.key === change.key || change.key.startsWith(`${caller.key}>`)))) continue;
        const verdict = this.judge(own, merged.files.includes(step.file) ? apart : together, step, ref, change, merged);
        if (change.tidy && verdict?.state !== 'bad') continue;
        direct.add(`${id(caller)} ${id(change)}`);
        note(change, caller, false, verdict, ref.node && actsOn(step, ref.node));
      }
    }
    await turn();
    await this.through(user, own, together, there, callers, methods, direct, note);
    // A value one writes and the other reads.
    for (const change of wanted) {
      if (change.tidy || !change.after || !change.before) continue;
      const [old, now] = [writesOf(changer.was, change.before), writesOf(changer.own, change.after)];
      if (!old.length && !now.length) continue;
      await turn();
      for (const caller of callers) {
        if (direct.has(`${id(caller)} ${id(change)}`) || (caller.file === change.file && caller.key === change.key)) continue;
        for (const read of readsOf(own, caller.after as Step)) {
          const [was, is] = [old, now].map((list) => list.filter((one) => alike(one.of, read.of) && one.key === read.key)) as [Held[], Held[]];
          if (!was.length && !is.length) continue;
          if (read.node && !isNew(caller.before, caller.after as Step, read.node)) continue;
          // Two things called the same are the same only when nothing else could be meant.
          if (![...was, ...is].some((one) => one.of === read.of && /^class |#/.test(one.of)) && !(await this.sole(user.commit, own, read, change, caller))) continue;
          const moved = was.length !== is.length || was.some((one, at) => writing(change.before as Step, one) !== writing(change.after as Step, is[at] as Held));
          // Things only alike by name: the value itself has to have changed.
          if (!moved && read.of.startsWith('a ') && ![...was, ...is].some((one) => one.of.startsWith('class '))) continue;
          direct.add(`${id(caller)} ${id(change)}`);
          note(change, caller, false, moved ? await this.heldFits(changer, user, own, together, merged, caller.after as Step, read, change, was[0], is[0]) : undefined, { reads: read.key || change.name, acts: actsOn(caller.after as Step, read.node).acts });
          break;
        }
      }
    }
    return [...out.values()].map(({ change, states }) => {
      const of = (state: 'bad' | 'fits') => states.find((one) => one.verdict?.state === state);
      const bad = of('bad'), fits = states.every((one) => one.verdict?.state === 'fits') ? of('fits') : undefined, told = bad ?? fits ?? states.find((one) => !one.through) ?? (states[0] as (typeof states)[number]);
      const quiet = !states.some((one) => !isTest(one.caller.file)) || change.before?.kind === 'type' || isTest(change.file);
      const { state: _state, why, name, ...values } = told.verdict ?? { state: 'fits' as const, why: undefined }, word = plainName(name);
      const ordered = [told, ...states.filter((one) => one !== told)].map((one) => one.caller);
      const meet: Meet = {
        how: 'use', state: bad ? 'bad' : fits ? 'fine' : 'unknown', ...(bad && why ? { why, ...values, ...(word ? { name: word } : {}) } : {}),
        by: changer.tree.name, user: user.tree.name, ...(told.through ? { through: true as const } : {}),
        steps: { [changer.tree.name]: [said(change)], [user.tree.name]: [...new Set(ordered)].slice(0, 6).map(said) },
      };
      const mine = change.after ?? change.before, theirs = told.caller.after;
      const use = told.use, does = this.does(change, changer), other = this.does(told.caller, user);
      const value = use?.reads ? plainName(use.reads) : undefined;
      meet.touch = {
        ...(does ? { does: does.text, ...(does.sure ? { sure: true as const } : {}) } : {}), ...(other ? { user: other.text, ...(other.sure ? { userSure: true as const } : {}) } : {}),
        ...(use?.acts ? { acts: use.acts } : use?.nothing ? { nothing: true as const } : {}), ...(use?.reads ? { reads: true as const, ...(value ? { value } : {}) } : {}),
        change: { [changer.tree.name]: changeOf(change.before, change.after) },
      };
      meet.about = { ...(mine ? { [changer.tree.name]: namesOf(change.before ?? mine) } : {}), ...(theirs ? { [user.tree.name]: namesOf(theirs) } : {}) };
      // What goes wrong is where that step is, never at another one that uses it too.
      const from = this.place(change), to = bad ? this.place(told.caller) : ordered.map((one) => this.place(one)).find(Boolean);
      const at = from ?? to ?? ordered.map((one) => this.place(one)).find(Boolean);
      if (from || to) meet.ends = { ...(from ? { [changer.tree.name]: from } : {}), ...(to ? { [user.tree.name]: to } : {}) };
      return { meet: at ? { ...meet, at } : meet, cover: [change.after ?? change.to, ...ordered.map((one) => one.after)].filter((one): one is Step => !!one), quiet };
    });
  }
  // What a step does: in the map's words for exactly this one, else as its author wrote on it.
  private does(change: Change, side: Side): { text: string; sure?: true } | undefined {
    // By its short name only where the file has no other step called that.
    const only = [side.was, side.own].every((version) => (version.code(change.file)?.steps ?? []).filter((one) => one.name === change.name).length < 2) ? change.name : undefined;
    const known = this.input.whatOf?.(change.file, change.key, only) ?? this.input.whatOf?.(change.from, change.key, only);
    if (known) return { text: known, sure: true };
    for (const [version, step] of [[side.was, change.before], [side.own, change.after]] as [Version, Step | undefined][]) {
      const text = step && step.kind !== 'top' ? version.read(step.file) : undefined;
      if (!step || text === undefined) continue;
      const seen = this.input.view?.(step.file, text) ?? text, at = { name: step.name, kind: step.kind, line: step.line, start: step.line, end: step.end };
      const says = stepSays(seen, at).says;
      // "Every open folder", written on a step: it works that out, when it hands something back. "A save"
      // on one that does not is when it is run, not what it does.
      if (says?.startsWith('Works out ') && !/^works? out/i.test(commentOn(seen.split('\n'), at)) && (!gives(step) || /^Works out (?:an?|one|the \S+['’]s) /.test(says))) continue;
      if (says) return { text: says };
    }
    return undefined;
  }
  // Whether nothing else in the project writes a value of this name to a thing called the same.
  private async sole(of: string, version: Version, read: Held, change: Change, caller: Change): Promise<boolean> {
    if (!read.key) return true;
    if (read.of === 'kept' && !/^[a-z]+$/.test(read.key)) return true;
    const files = (await this.bench.holding(of, [read.key])).filter((file) => version.files.has(file) && langOf(file) && !isTest(file));
    if (files.length > MEETS_LIMITS.holders) return false;
    await this.ready(of, files);
    const owner = change.before?.owner ?? change.after?.owner;
    for (const file of files) {
      await turn();
      for (const step of version.code(file)?.steps ?? []) {
        if ((step.file === change.from && step.key === change.key) || (step.file === caller.file && step.key === caller.key)) continue;
        // A kind of thing by that name, with that in it, is what is meant there.
        if (/^(?:type|class)$/.test(step.kind) && step.name !== owner && alike(`class ${step.name}`, read.of) && step.body.c.some((one) => one.k === 'pair' && one.v === read.key)) return false;
        if (step.owner && step.owner === owner && step.file === change.from) continue;
        if (writesOf(version, step).some((one) => one.key === read.key && alike(one.of, read.of))) return false;
      }
    }
    return true;
  }
  // What each of two changes in a step, a file or a part both change.
  private both(list: [Side, Change[]][]): Touch {
    const change: Touch['change'] = {};
    for (const [side, changes] of list) {
      const one = changes.find((each) => this.does(each, side)) ?? changes[0], does = one && this.does(one, side);
      change[side.tree.name] = { ...(one && changes.length === 1 ? { whole: !walk((one.after ?? one.before as Step).body).some((node) => node.k === 'step'), values: one.before && one.after ? rulesChanged(one.before, one.after).map(({ was, now }) => ({ was, now })) : [] } : { whole: false, values: [] }), ...(does ? { does: does.text, ...(does.sure ? { sure: true as const } : {}) } : {}), ...(changes.length > 1 ? { others: true as const } : {}) };
    }
    return { change };
  }
  // Both sides' files as git put them together; one it could not combine is read as the changer has it.
  private together(changer: Side, user: Side, merged: Merged): Promise<Version> {
    if (merged.clean) return this.version(merged.tree);
    const key = `${merged.tree} ${changer.tree.name}`;
    const open = async () => {
      const clash = new Set(merged.files), list = await this.bench.list(changer.commit), theirs = await this.bench.list(user.commit);
      return this.open(merged.tree, (file) => (clash.has(file) ? this.bench.text(list.get(file) ?? theirs.get(file) ?? '') : undefined));
    };
    const known = this.versions.get(key) ?? open();
    this.versions.set(key, known);
    return known;
  }
  // A method's name that only these steps have, in all of the project's code.
  private async namesakes(of: string, version: Version, steps: Step[]): Promise<(name: string) => boolean> {
    const names = [...new Set(steps.filter((one) => one.owner).map((one) => one.name))].filter((name) => name.length >= 7);
    const only = new Map<string, boolean>();
    for (const name of names.slice(0, 20)) {
      const files = (await this.bench.holding(of, [name])).filter((file) => version.files.has(file) && langOf(file));
      if (files.length > MEETS_LIMITS.holders) { only.set(name, false); continue; }
      await this.ready(of, files);
      only.set(name, files.reduce((sum, file) => sum + (version.code(file)?.steps.filter((one) => one.name === name).length ?? 0), 0) === 1);
    }
    return (name) => only.get(name) === true;
  }
  private judge(own: Version, together: Version, caller: Step, ref: ReturnType<typeof refsTo>[number], change: Change, merged: Merged): Verdict | undefined {
    const clash = merged.files.includes(caller.file), here = together.step(caller);
    // Both in one file git cannot combine: git says it already.
    if (clash && [change.file, change.from].some((file) => merged.files.includes(file))) return undefined;
    const known = target(own, caller, ref.node);
    const node = ref.node && (here ? twin(caller, here, ref.node) : ref.node);
    // It is not called there any more, once the two are together.
    if (ref.node && here && !node) return undefined;
    let after = node && known ? target(together, here ?? caller, node) : (together.step(ref.to) ?? (change.after && together.step(change.after)));
    if (after?.kind === 'class' && ref.to.kind !== 'class') after = together.maker(after) ?? after;
    // Something else of the same name (a file's own copy) is that one's business.
    const renamed = !after && !!change.to;
    if (!ref.node) return after || change.to?.name === ref.to.name ? undefined : { state: 'bad', why: 'gone' };
    const called = callFits(own, ref.to, caller, ref, together, here ?? caller, after, renamed && change.to?.name !== change.name);
    if (called?.state === 'bad' || !after || change.tidy) return called;
    if (same(ref.to, after) && !called) return { state: 'fits', why: 'rule' };
    const step = here ?? caller;
    const link = { node: whole(node as Code), before: ref.to, after, changed: { before: ref.to, after } };
    const result = resultFits(own, together, step, link), rule = ruleFits(step, ref.to, after);
    const bad = [result, rule].find((one) => one?.state === 'bad');
    if (!bad) return result ?? rule ?? called;
    const example = useExample(own, caller, whole(ref.node), together, step, link.node, [ref.to, after]);
    return shown(bad, bad.why === 'rule' ? (stepExample(ref.to, own, after, together) ?? example) : (example ?? stepExample(ref.to, own, after, together)));
  }
  // What reaches it through one or two steps that are as they were.
  private async through(user: Side, own: Version, together: Version, there: Map<Step, Change>, callers: Change[], methods: (name: string) => boolean, direct: Set<string>, note: (change: Change, caller: Change, through: boolean, verdict?: Verdict, use?: Used) => void): Promise<void> {
    const changed = new Set(user.changes.map(id));
    let level = new Map<Step, Change>([...there].filter(([, change]) => !change.tidy && change.after));
    for (let hop = 0; hop < 2 && level.size; hop++) {
      const names = [...new Set([...level.keys()].flatMap((one) => (/^(?:constructor|__init__)$/.test(one.name) ? (one.owner ?? []) : one.name)))].filter((name) => name.length > 2).slice(0, 60);
      const files = (await this.bench.holding(user.commit, names)).filter((file) => own.files.has(file) && langOf(file) && !isTest(file)).slice(0, MEETS_LIMITS.holders);
      await this.ready(user.commit, files);
      const next = new Map<Step, Change>();
      for (const file of files) {
        for (const step of own.code(file)?.steps ?? []) {
          await turn();
          if (next.size >= MEETS_LIMITS.callers || step.kind === 'test' || step.kind === 'top' || changed.has(id(step)) || level.has(step)) continue;
          const ref = refsTo(own, step, [...level.keys()], methods)[0];
          if (ref) next.set(step, level.get([...level.keys()].find((one) => sameStep(one, ref.to)) as Step) as Change);
        }
        await turn();
      }
      for (const caller of callers) {
        const step = caller.after as Step;
        for (const ref of refsTo(own, step, [...next.keys()])) {
          const change = next.get([...next.keys()].find((one) => sameStep(one, ref.to)) as Step);
          if (!change?.before || !change.after || !ref.node || !isNew(caller.before, step, ref.node) || direct.has(`${id(caller)} ${id(change)}`)) continue;
          direct.add(`${id(caller)} ${id(change)}`);
          const [here, after] = [together.step(caller) ?? step, together.step(ref.to)], node = twin(step, here, ref.node);
          const verdict = after && node ? resultFits(own, together, here, { node: whole(node), before: ref.to, after, changed: { before: change.before, after: change.after } }) : undefined;
          note(change, caller, true, verdict?.state === 'bad' && after && node ? shown(verdict, useExample(own, step, whole(ref.node), together, here, whole(node), [change.before, change.after])) : verdict, actsOn(step, ref.node));
        }
      }
      level = next;
    }
  }
  private async heldFits(changer: Side, user: Side, own: Version, together: Version, merged: Merged, caller: Step, read: Held, change: Change, was: Held | undefined, is: Held | undefined): Promise<Verdict | undefined> {
    const [before, after] = [change.before as Step, change.after as Step];
    if (was && !is && read.key) {
      // It is not written there any more: nor anywhere else?
      const files = (await this.bench.holding(merged.tree, [read.key])).filter((file) => together.files.has(file) && langOf(file) && !isTest(file)).slice(0, MEETS_LIMITS.holders);
      await this.ready(merged.tree, files);
      const written = files.some((file) => (together.code(file)?.steps ?? []).some((step) => writesOf(together, step).some((one) => one.key === read.key) || (step.kind === 'class' && step.body.c.some((one) => one.k === 'pair' && one.v === read.key))));
      void user;
      return written ? undefined : { state: 'bad', why: 'part', name: read.key };
    }
    if (!was?.value || !is?.value) return undefined;
    const fit = heldFits(own, together, caller, read.node, { step: before, value: was.value }, { step: after, value: is.value });
    const [x, y] = [ending(before, was.value), ending(after, is.value)], example = () => stepExample(x, changer.was, y, changer.own);
    if (fit) return fit.state === 'bad' ? shown(fit, example()) : fit;
    const now = compareRuns(x, changer.was, y, changer.own)?.now;
    const by = typeof now === 'object' ? now.times : undefined;
    const used = read.node.up && /^(?:bin|cat|call|let|assign)$/.test(read.node.up.k);
    if (by !== undefined && used && [100, 1000, 60, 3600].some((one) => Math.abs(by / one - 1) < 1e-6 || Math.abs(by * one - 1) < 1e-6)) {
      const back = by >= 1 ? by : 1 / by, turned = read.node.up?.k === 'bin' && read.node.up.c.some((one) => one.k === 'num' && Math.abs(Number(one.v) / back - 1) < 1e-6);
      return turned ? { state: 'fits', why: 'times' } : shown({ state: 'bad', why: 'times', times: by }, example());
    }
    if (now === 'opposite' || now === 'rest') return shown({ state: 'bad', why: now === 'opposite' ? 'opposite' : 'meaning' }, example());
    return undefined;
  }
}

// A step without the steps defined inside it: each of those is a step of its own.
const bodied = (step: Step): Step => {
  if (!walk(step.body).some((one) => one.k === 'step')) return step;
  const strip = (node: Code): Code => ({ ...node, c: node.c.filter((one) => one.k !== 'step').map(strip) });
  return { ...step, body: strip(step.body) };
};
const shown = (verdict: Verdict, example: Example | undefined): Verdict => (example ? { ...verdict, example } : verdict);
const said = (change: Change): MeetStep => {
  const values = change.before && change.after && !change.tidy ? rulesChanged(change.before, change.after).map(({ was, now }) => ({ was, now })) : [];
  return { file: change.file, symbol: change.key, ...(values.length ? { values } : {}) };
};
/** Whether two readings of a step do the same (neither there: the same too). */
function same(one: Step | undefined, other: Step | undefined): boolean {
  if (!one || !other) return !one && !other;
  return canon(one) === canon(other) && (nameless(one) || takes(one) === takes(other));
}
// The same place in another reading of a step.
function twin(from: Step, to: Step, node: Code): Code | undefined {
  if (from === to) return node;
  const list = (step: Step) => [step.body, ...step.marks].flatMap((one) => [...walk(one)]).filter((one) => one.k === node.k && one.v === node.v);
  const [old, now] = [list(from), list(to)], at = old.indexOf(node);
  return old.length === now.length ? now[at] : (now[Math.min(at, now.length - 1)] ?? undefined);
}
// The call, when it is called: what comes of that is what is used.
const whole = (node: Code): Code => (node.up?.k === 'call' && node.up.c[0] === node ? node.up : node);
const bareThing = (text: string) => text.replace(/^\w+ /, '').replace(/@.*$/, '').toLowerCase();
// The same thing by its class and by what it is called: an Order, and `order`.
const alike = (one: string, other: string) => one === other || (/^(?:a|class) /.test(one) && /^(?:a|class) /.test(other) && one !== other && !(one.startsWith('class ') && other.startsWith('class ') && one.includes('@') && other.includes('@')) && bareThing(one) === bareThing(other));
// What is written, with the variables it comes from.
function writing(step: Step, held: Held, depth = 0): string {
  const say = (node: Code | undefined, deep: number): string => {
    if (!node) return '';
    if (node.k === 'id' && node.v && deep < 3 && localsOf(step).has(node.v)) { const from = [...walk(step.body)].filter((one) => /^(?:let|assign)$/.test(one.k) && one.c[0]?.k === 'id' && one.c[0].v === node.v && one.c[1]); return from.length ? `(${from.map((one) => `${one.v ?? ''}${say(one.c[1], deep + 1)}`).join()})` : node.v; }
    return `${node.k}.${node.v ?? ''}[${node.c.map((one) => say(one, deep)).join()}]`;
  };
  return held.value ? say(held.value, depth) : say(held.node, depth);
}
// The step, giving back what it writes.
const ending = (step: Step, value: Code): Step => ({ ...step, kind: 'function', params: step.params ?? [], body: { k: 'block', l: step.line, c: [...step.body.c.filter((one) => one.k !== 'ret'), { k: 'ret', l: step.line, c: [value] }] } });
