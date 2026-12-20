// What one part does with another, in plain words for a person who does not read the code: the
// map's own words for the function a call reaches ("asks it to write a brief for each chosen
// topic"), never the tool's, route's or function's name. The names stay beside it, for a hover.
// No model: the words are the map's (a step's text), else the function's docstring, else its name
// in words. Nothing here names a project.
import { wrappedOf } from './logic-index.ts';
import type { FnLogic } from './logic.ts';
import type { Offer, PartLink, WireKind, WireLink } from './wiring.ts';

export const LINK_WORDS = { chars: 90, more: 2 };

const firstSentence = (text?: string) => text?.split(/(?<=[.!?])\s|\n/)[0]?.trim() || undefined;
const inWords = (name: string) =>
  name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
const STARTS_WITH_NOUN = /^(the|a|an|this|that|it|its|each|every|one|all|any|some|no|when|if|for|on|in)\b/i;

/** "Writes a brief for each topic." → "write a brief for each topic" (a step's words as a task). */
export function asTask(said: string): string | undefined {
  const text = said.trim().replace(/[.\s]+$/, '');
  if (!text || STARTS_WITH_NOUN.test(text)) return undefined;
  const words = text.split(/\s+/);
  const plain = (word: string) => {
    const lower = word.toLowerCase();
    return /[^aeiou]ies$/.test(lower)
      ? `${lower.slice(0, -3)}y`
      : /(ches|shes|sses|xes|zes)$/.test(lower)
        ? lower.slice(0, -2)
        : /[^su]s$/.test(lower) && !/(ss|is|us)$/.test(lower)
          ? lower.slice(0, -1)
          : lower;
  };
  const third = /s$/i.test(words[0] || '');
  // "Reads the text and trims it" → "read the text and trim it": a second verb after "and" too.
  return words.map((word, index) => (index === 0 || (third && words[index - 1] === 'and' && /[a-z]s$/.test(word) && index < 12) ? plain(word) : word)).join(' ');
}

// What a call asks the other part for, by kind: the start of the plain label.
const ASK: Record<WireKind, string> = {
  tool: 'asks it to',
  route: 'asks it to',
  command: 'runs it to',
  topic: 'sends it work to',
  file: 'hands over',
  import: 'uses its code to',
};
// …and when the words name a thing rather than a task ("The audience profile's text").
const FOR: Record<WireKind, string> = {
  tool: 'asks it for',
  route: 'asks it for',
  command: 'runs it for',
  topic: 'sends it work for',
  file: 'hands over',
  import: 'uses its code for',
};
const ORDER: WireKind[] = ['tool', 'command', 'route', 'topic', 'file', 'import'];
/** "The audience profile's text, stripped." → "the audience profile's text". */
const asThing = (words: string) => {
  if (!/^(the|a|an)\s/i.test(words.trim())) return undefined;
  const text = words.trim().split(/[,.;:]/)[0]?.trim() || '';
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : undefined;
};
// A long task, cut where a second clause starts.
const brief = (task: string) => {
  if (task.length <= 56) return task;
  const at = task.slice(14).search(/,\s| and | then | while | so that /);
  return at >= 0 ? task.slice(0, at + 14) : task;
};

export type LinkWords = { say: string; names: string[] };

/** The plain label of one line between two parts, and the names behind it (for a hover). */
export function linkWords(
  pair: Pick<PartLink, 'from' | 'to' | 'kinds'>,
  links: WireLink[],
  {
    stepWords,
    logic,
    offers,
    others,
  }: {
    stepWords: (file: string, symbol: string) => string | undefined;
    logic?: FnLogic[];
    offers?: Offer[];
    // Names this part calls in other parts too: a name only this line has says more about it.
    others?: Set<string>;
  },
): LinkWords | undefined {
  const kind = ORDER.find((item) => pair.kinds.includes(item));
  if (!kind) return undefined;
  const mine = links.filter(
    (link) => link.kind === kind && link.from.part === pair.from && (link.to.part === pair.to || link.candidates?.includes(pair.to)),
  );
  if (!mine.length) return undefined;
  const fns = new Map((logic || []).map((fn) => [fn.key, fn]));
  const callers = new Map<string, number>();
  for (const fn of fns.values()) for (const call of fn.calls || []) callers.set(call.key, (callers.get(call.key) || 0) + 1);
  const fnAt = (file: string, symbol?: string) =>
    symbol ? [...fns.values()].find((one) => one.file === file && one.symbol === symbol) : undefined;
  // Where a call lands in this part: its own site, or (a name several parts offer) this part's offer.
  const target = (link: WireLink) =>
    link.to.part === pair.to
      ? link.to
      : (offers || []).find((offer) => offer.kind === link.kind && offer.name === link.name && offer.site.part === pair.to)?.site;
  // The map's words for what a call reaches. A function that only hands its work to another (a
  // tool around the function that does it) speaks for that one.
  const wordsFor = (file: string, symbol?: string): string | undefined => {
    const fn = fnAt(file, symbol);
    const worker = fn ? wrappedOf(fn, fns) : undefined;
    const handed = fn?.returns?.length === 1 ? (fn.calls || []).map((call) => fns.get(call.key)).find((one) => one?.symbol === fn.returns?.[0]) : undefined;
    for (const one of [worker, fn, handed]) {
      // A runner many functions hand their work to says nothing about this call.
      if (!one || (one === handed && (callers.get(one.key) || 0) >= 3)) continue;
      const words = stepWords(one.file, one.symbol) || firstSentence(one.doc);
      if (words && (asTask(words) || asThing(words))) return words;
    }
    return undefined;
  };
  const names = [...new Set(mine.map((link) => link.name))];
  if (kind === 'file') {
    const files = names.map((name) => name.split('/').pop() || name);
    return { say: `hands over ${files.slice(0, 2).join(', ')}${files.length > 2 ? ` and ${files.length - 2} more` : ''}`, names };
  }
  // A name only this line has first, then calls known for sure.
  const ranked = [...mine].sort(
    (a, b) => Number(!!others?.has(a.name)) - Number(!!others?.has(b.name)) || Number(b.confidence === 'exact') - Number(a.confidence === 'exact'),
  );
  const tasks: string[] = [];
  let unnamed = 0;
  for (const link of ranked) {
    const at = target(link);
    // Shared code: each function it uses (an import names several), not its classes or constants.
    const symbols = kind === 'import' ? link.name.split(/,\s*/).filter((name) => at && fnAt(at.file, name)) : [at?.symbol];
    if (kind === 'import' && !symbols.length) continue;
    for (const symbol of symbols) {
      const words = at ? wordsFor(at.file, symbol) : undefined;
      const task = words ? asTask(words) : undefined;
      const thing = words && !task ? asThing(words) : undefined;
      // A tool or command named for what it does says it best when nothing else does.
      const plainName = /^[a-z][a-z0-9]*([_-][a-z0-9]+)*$/i.test(link.name);
      // A route with no words: what its path names ("GET /api/settings" → its settings).
      const segment = kind === 'route' ? link.name.split(/[\s/]+/).filter((part) => part && !/^(get|post|put|patch|delete|api|v\d+)$/i.test(part) && !/^[:{<]/.test(part)).pop() : undefined;
      const named = !words && kind === 'tool' && plainName ? `${ASK.tool} ${inWords(link.name)}` : !words && kind === 'command' && plainName ? `starts it with its “${link.name}” command` : !words && segment ? `asks it for its ${inWords(segment)}` : undefined;
      const said = task ? `${ASK[kind]} ${brief(task)}` : thing ? `${FOR[kind]} ${thing}` : named;
      if (said) {
        if (!tasks.includes(said)) tasks.push(said);
      } else unnamed++;
    }
  }
  let say: string;
  if (tasks.length) {
    const more = tasks.length - 1 + unnamed;
    say = `${tasks[0]}${more ? ` (and ${more} more)` : ''}`;
  } else if (kind === 'command') {
    // A command with no words of its own: the name a person types, or a script it starts.
    const name = names[0] || '';
    say = /[./\\]/.test(name) ? 'starts it' : `starts it with its “${name}” command`;
  } else if (kind === 'import') say = 'uses its code';
  else say = `${ASK[kind].replace(/ to$/, '')} for ${names.length === 1 ? 'one thing' : `${names.length} things`}`;
  if (say.length > LINK_WORDS.chars) say = `${say.slice(0, LINK_WORDS.chars - 1).trimEnd()}…`;
  return { say, names };
}
