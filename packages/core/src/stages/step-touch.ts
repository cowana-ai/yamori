// What a meeting of two features is about, from the code alone: whether the place where one uses the
// other's step is in code it wrote or changed (a use that was there before is nobody's news), what it
// does with what it gets there, and whether the other's change reaches what is handed over. With these a
// meeting is told by the touch itself, never by some other change in the same step. No model, no
// project's names.
import { type Code, type Step, walk } from './step-code.ts';
import { rulesChanged, type Use, usesOf } from './step-fit.ts';
import { said } from './step-names.ts';

// What holds lines of code: a block, and each case of a choice between many.
const holds = (node: Code) => /^(?:block|case|switch)$/.test(node.k);
const holdsBlock = (node: Code) => node.c.some(holds);
/** The line of code a piece is in: a statement, or the question a choice or a loop asks. */
function lineOf(node: Code): Code {
  let at = node;
  while (at.up && !holds(at.up) && !holdsBlock(at.up)) at = at.up;
  return at;
}
const spelled = (node: Code): string => (holds(node) ? '…' : `${node.k}.${node.v ?? ''}${node.opt ? '?' : ''}[${node.c.map(spelled).join()}]`);
const linesOf = (step: Step): Map<Code, string> => {
  const out = new Map<Code, string>();
  for (const root of [step.body, ...step.marks]) for (const node of walk(root)) if (!holds(node)) { const line = lineOf(node); if (!out.has(line)) out.set(line, spelled(line)); }
  return out;
};
const LINES = new WeakMap<Step, Map<Code, string>>();
const lines = (step: Step) => { const known = LINES.get(step) ?? linesOf(step); LINES.set(step, known); return known; };
const textsOf = (step: Step) => new Set(lines(step).values());
const targetsOf = (line: Code): string[] => (/^(?:let|assign|for|cfor)$/.test(line.k) && line.c[0] ? walk(line.c[0]).filter((one) => /^(?:id|pkey)$/.test(one.k) && one.v).map((one) => (one.k === 'pkey' && one.c[0]?.v) || (one.v as string)) : []);
const names = (line: Code, name: string) => walk(line).some((one) => one.k === 'id' && one.v === name);

/** Whether a use of something in a step is in code that is new there, or what it gives is used by some. */
export function isNew(before: Step | undefined, after: Step, node: Code): boolean {
  if (!before) return true;
  const old = textsOf(before), line = lineOf(node), list = lines(after);
  if (!old.has(spelled(line))) return true;
  const held = targetsOf(line);
  return held.length > 0 && [...list].some(([one, text]) => one !== line && !old.has(text) && held.some((name) => names(one, name)));
}

// --- does a change reach what is handed over ---------------------------------------------------------
/** Whether a step hands something back. */
export const gives = (step: Step) => walk(step.body).some((one) => one.k === 'ret' && one.c.length > 0);
function reaches(step: Step, line: Code, seen: Set<Code>): boolean {
  if (seen.has(line) || seen.size > 200) return false;
  seen.add(line);
  if (/^(?:ret|throw)$/.test(line.k)) return true;
  // The question of a choice or a loop: what is done there because of it.
  const asks = line.up && (line.up.k === 'block' ? false : line.up.k === 'case' ? line.up.c[0] === line && line.up.c.length > 1 : holdsBlock(line.up));
  if (asks && line.up && walk(line.up).some((one) => one !== line && one !== line.up && !holds(one) && lineOf(one) === one && reaches(step, one, seen))) return true;
  const base = (node: Code | undefined): string | undefined => (node?.k === 'id' ? node.v : /^(?:mem|idx)$/.test(node?.k ?? '') ? base(node?.c[0]) : undefined);
  const into = new Set(targetsOf(line));
  if (line.k === 'assign') { const name = base(line.c[0]); if (name) into.add(name); }
  // Something put in a list or a thing that is given back later.
  for (const one of walk(line)) if (one.k === 'call') { const on = one.c[0]?.k === 'mem' ? base(one.c[0].c[0]) : undefined; if (on) into.add(on); for (const given of one.c.slice(1)) if (given.k === 'id' && given.v) into.add(given.v); }
  return [...into].some((name) => [...lines(step).keys()].some((one) => one !== line && names(one, name) && reaches(step, one, seen)));
}
export interface Changed {
  // All of the change reaches what is handed over: what is said of the change is said of that.
  whole: boolean;
  // The values it went by and goes by, where they reach it.
  values: { was: string; now: string }[];
  // What it hands over by name: that it gives now and did not, and the other way round.
  more?: string;
  less?: string;
}
const partsOf = (step: Step) => new Set(walk(step.body).filter((one) => one.k === 'ret' && one.c[0]?.k === 'obj').flatMap((one) => (one.c[0] as Code).c.filter((part) => part.k === 'pair').map((part) => said(part.v))).filter((one): one is string => !!one));
/** How a step's change bears on what it hands over. One that hands nothing back is used for what it does. */
export function changeOf(before: Step | undefined, after: Step | undefined): Changed {
  if (!before || !after) return { whole: false, values: [] };
  const rules = rulesChanged(before, after).map(({ was, now }) => ({ was, now }));
  if (after.kind !== 'function' || !gives(after)) return { whole: true, values: rules };
  const [old, now] = [textsOf(before), textsOf(after)];
  const moved = [...[...lines(after)].filter(([, text]) => !old.has(text)).map(([line]) => [after, line] as const), ...[...lines(before)].filter(([, text]) => !now.has(text)).map(([line]) => [before, line] as const)];
  const told = moved.map(([step, line]) => ({ step, line, hit: reaches(step, line, new Set()) }));
  const has = (step: Step, value: string) => told.some((one) => one.step === step && one.hit && walk(one.line).some((node) => /^(?:num|str)$/.test(node.k) && node.v === value));
  const [had, has_] = [partsOf(before), partsOf(after)], more = [...has_].find((one) => !had.has(one)), less = [...had].find((one) => !has_.has(one));
  return { ...(had.size && more ? { more } : {}), ...(has_.size && less ? { less } : {}), whole: told.length > 0 && told.every((one) => one.hit), values: rules.filter((rule) => has(after, rule.now) && has(before, rule.was)) };
}

// --- what is done with it ------------------------------------------------------------------------------
const plain = (text: string | undefined) => (text && /^(?:\d+(?:\.\d+)?|[A-Za-z][A-Za-z ]{0,23})$/.test(text) && !/[a-z][A-Z]/.test(text) ? text : undefined);
const OVER: Record<string, string> = { '>=': 'at least', '>': 'more than', '<=': 'at most', '<': 'less than' };
const TURNED: Record<string, string> = { '>=': '<=', '>': '<', '<=': '>=', '<': '>' };
// Said of a use, the most telling first.
const SAYS: ((use: Use) => string | undefined)[] = [
  (use) => {
    if (use.how !== 'compare') return undefined;
    const value = /^(?:num|str)$/.test(use.other?.k ?? '') ? plain(use.other?.v) : undefined, first = use.node.up?.c[0] === use.node, op = first ? (use.op ?? '') : (TURNED[use.op ?? ''] ?? use.op ?? '');
    if (value && use.other?.k === 'num' && OVER[op]) return `checks whether it is ${OVER[op]} ${value}`;
    if (value && /^[=!]=$/.test(op)) return use.other?.k === 'num' ? `checks whether it is ${value}` : `checks whether it says “${value}”`;
    return use.other?.k === 'lit' ? undefined : 'compares it with something';
  },
  (use) => (use.how === 'count' && !(use.op === '+' && /^(?:str|cat)$/.test(use.other?.k ?? '')) ? 'works out a number with it' : undefined),
  (use) => (use.how === 'text' || use.how === 'count' ? 'puts it in what it writes' : undefined),
  (use) => { const part = use.how === 'part' ? said(use.name) : undefined; return part ? `reads the ${part} in it` : undefined; },
  (use) => (use.how === 'each' ? 'goes through all it gets' : undefined),
  (use) => (/^(?:part|place|apart|method)$/.test(use.how) ? 'reads what it needs from it' : undefined),
  (use) => (use.how === 'test' || use.how === 'compare' ? 'goes on by what the answer is' : undefined),
  (use) => (use.how === 'given' || use.how === 'back' ? 'hands the answer on' : undefined),
];
/** What a step does with what it gets at this place, as a person would say it: "puts it in what it
 * writes". `nothing`: it is asked for its work alone. */
export function actsOn(step: Step, node: Code): { acts?: string; nothing?: true } {
  const called = node.up?.k === 'call' && node.up.c[0] === node;
  let at = called ? (node.up as Code) : node;
  // What it does when that fails is not what it does with the answer.
  while (at.up?.k === 'mem' && /^(?:catch|finally)$/.test(at.up.v ?? '') && at.up.up?.k === 'call' && at.up.up.c[0] === at.up) at = at.up.up;
  const uses = usesOf(step, at);
  for (const say of SAYS) for (const use of uses) { const acts = say(use); if (acts) return { acts }; }
  const done = at.up?.k === 'await' ? at.up : at;
  return called && done.up && holds(done.up) ? { nothing: true } : {};
}
