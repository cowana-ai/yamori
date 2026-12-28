// What a step does, from its code alone, in ordinary words: the first sentence of the comment its
// author wrote on it, when that says so without code names. For a changed step no model has worded
// (yet): worktree-changes.ts. A name in the code is never read out in its place: that says nothing to
// someone who does not read code. Nothing here names a project.
import { codey } from './behaviour-words.ts';

export interface StepDef {
  name: string;
  kind?: string;
  line: number;
  start?: number;
  end?: number;
}

const MOST_WORDS = 18;
const VERBS = new Set(
  `accept add adjust allow announce answer append apply approve arrange ask assert assign attach balance begin bind block bring build cache calculate call cancel capture carry cast change charge check choose claim classify clean clear clip clone close collapse collect combine compare compile compose compress compute configure confirm connect consume continue convert copy correct count crawl create crop cut debounce decide declare decode decrypt dedupe define delay delete deliver deny deploy derive describe destroy detect disable disconnect dismiss dispatch display dispose divide download draft drain draw drop emit empty enable encode encrypt end enforce enqueue ensure enter escape estimate evaluate exclude execute exit expand expire explain export extend extract fail fetch fill filter find finish fit fix flag flatten flush fold follow forget format forward free freeze gather generate get give go grant group guard guess handle hash hide highlight hold hydrate ignore import include increase index infer inform init initialise initialize inject insert inspect install interrupt invalidate invite invoke issue join jump keep kill know label launch lay lead leave let limit link list listen load locate lock log look lower make map mark match measure merge migrate mount move mute name navigate normalise normalize note notify offer omit open order pack paint parse pass pause persist pick ping place plan play poll pop post predict prepare prepend present press prevent print process produce prompt propose protect provide prune publish pull purge push put query queue quit quote raise rank rate reach read rebuild receive recheck reclaim record recover redact redeem redirect reduce redraw refit refresh refund refuse register reject release reload remember remind remove rename render reopen reorder repair repeat replace reply report request require rerun reserve reset resize resolve respond restart restore resume retry return reveal reverse revert review revoke rewrite roll rotate round route run sample sanitise sanitize save say scale scan schedule score scroll seal search see seed select send separate serialise serialize serve set settle setup share shorten show shrink shut sign simulate skip sleep slice snooze solve sort speak split spread stamp start stop store stream strip submit subscribe suggest sum summarise summarize suspend swap switch sync take tell test throttle throw tidy toggle touch trace track train transform translate trim try turn undo unfold uninstall unlock unmount unregister unsubscribe unwrap update upgrade upload use validate verify wait wake walk warn watch withdraw word work wrap write yield`.split(
    ' ',
  ),
);
// Verbs whose noun is as common in a name ("orderTotal", "listRow"): only their "-s" form or the
// start of a comment is read as doing something.
const NOUNS = new Set('cache call order list lock label state score plan rank group log index note map  query queue report request sample stream test work word use limit link process record review route schedule set sum trace track'.split(' '));
const IRREGULAR: Record<string, string> = {
  do: 'does',
  go: 'goes',
  init: 'sets up',
  listen: 'listens to',
  look: 'looks at',
  reply: 'replies with',
  respond: 'responds with',
  setup: 'sets up',
  wait: 'waits for',
};
const does = (verb: string) =>
  IRREGULAR[verb] ??
  (/(s|x|z|ch|sh)$/.test(verb) ? `${verb}es` : /[^aeiou]y$/.test(verb) ? `${verb.slice(0, -1)}ies` : `${verb}s`);
const DOES = new Set([...VERBS].map((verb) => does(verb).split(' ')[0] ?? verb));
// "Sends" → "send", for saying what a step is asked to do.
const BARE = new Map([...VERBS].filter((verb) => !/^(?:init|setup)$/.test(verb)).map((verb) => [does(verb).split(' ')[0] ?? verb, verb]));
/** What a step does, said two ways: "sends a letter" and "send a letter". Undefined when the sentence
 * does not say what it does, or not in a few words. `sure`: it was written as one that does. */
export function doing(sentence: string | undefined, sure = false): { does: string; todo: string } | undefined {
  // "How many seats are left": it works that out.
  if (sure && /^(?:how|what|which|whether|where|who) /i.test(sentence ?? '')) return doing(`Works out ${(sentence as string).charAt(0).toLowerCase()}${(sentence as string).slice(1)}`);
  let text = (sentence ?? '').trim().replace(/[.!]+$/, '').split(/[;:(]| [–—-] |\.\s/)[0]?.trim() ?? '';
  // One thing it does, not all of them: "reads the files and returns them".
  const words = () => text.split(/\s+/).filter(Boolean);
  // Only a thing it does after it: "stages" of a list is none.
  const next = [...text.matchAll(/(?:,| and|, and| then|, then) ([a-z]+)\b/g)].find((one) => DOES.has(one[1] ?? ''));
  if (next) text = text.slice(0, next.index).trim();
  // How and when it does so, when it is long: never a piece of a list.
  if (words().length > 12) text = text.replace(/, (?:so|which|where|when|with|without|plus|for|as|if|then|[a-z]+ing)\b.*$/, '');
  const [first = '', ...rest] = words(), said = first.toLowerCase();
  const bare = BARE.get(said) ?? (sure && /^[a-z]{3,}[^s]s$/.test(said) && !/^(?:is|are)$/.test(rest[0] ?? '') ? said.replace(/ies$/, 'y').replace(/(sh|ch|x|z)es$/, '$1').replace(/s$/, '') : undefined);
  if (!bare || !rest.length || rest.length > 18 || codey(text)) return undefined;
  return { does: [said, ...rest].join(' '), todo: [bare, ...rest].join(' ') };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const count = (text: string) => text.split(/\s+/).filter(Boolean).length;
const ended = (text: string) => {
  // Cut inside a bracket: as far as before it.
  const open = text.lastIndexOf('(') > text.lastIndexOf(')') ? text.slice(0, text.lastIndexOf('(')) : text;
  return `${open.replace(/(?:[\s,;:.…–—-]|\s(?:and|or|but|each|the|a|an))+$/, '')}.`;
};

// --- the comment on it ---------------------------------------------------------------------------
const OPENS = /^\s*(?:\/\/+!?|\/\*+!?|\*(?!\/)|#+!?|--(?!-))\s?/;
const CLOSES = /\s*\*+\/\s*$/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#(?!\[|include|define|if|endif|pragma)|--\s)/;
// For a tool, or a line that parts a file in sections.
const ASIDE = /^\s*(?:biome-|eslint|prettier|tslint|@ts-|noqa|type:|pylint|mypy|istanbul|c8 |v8 |todo|fixme|-{3,}|={3,}|\*{3,})/i;

/** The comment right above a definition, or the docstring that starts it. */
export function commentOn(lines: string[], def: StepDef): string {
  const start = (def.start ?? def.line) - 1;
  const body = lines.slice(start, Math.min(def.end ?? start + 1, start + 12)).join('\n');
  const doc =
    /^(?:\s*@.*\n)*\s*(?:async\s+)?(?:def|class)\b(?:[^()]|\((?:[^()]|\([^()]*\))*\))*?:\s*\n\s*[rRbBuU]?("""|''')([\s\S]*?)(?:\1|$)/.exec(
      body,
    );
  if (doc?.[2]?.trim()) return doc[2].replace(/\s+/g, ' ').trim();
  const above: string[] = [];
  for (let at = start - 1; at >= 0 && start - at < 30; at--) {
    const line = lines[at] ?? '';
    if (/^\s*@\w/.test(line) && !above.length) continue;
    if (!COMMENT.test(line)) break;
    above.unshift(line.replace(CLOSES, '').replace(OPENS, '').trim());
  }
  const last = above.findLastIndex((line) => ASIDE.test(line));
  const tag = above.findIndex((line) => /^@\w/.test(line));
  return above
    .slice(last + 1, tag > last ? tag : undefined)
    .join('\n')
    .split(/\n\s*\n/)[0]!
    .replace(/\s+/g, ' ')
    .trim();
}

// A thing with words after it that say which one ("The files an edit changed"), not a whole clause.
const THING =
  /^(?:(?:the|a|an|every|each|all|any|another) |[a-z]+s (?=(?:of|that|whose|a|an|the|still|from|with) ))/i;
// Words of the language, not of a person.
const VALUES = /''|""|\b(?:undefined|null|none|true|false|void|regex|async)\b/i;
const FINITE = /\b(?:is|are|was|were|has|have|had|can|cannot|may|must|will|would|should|fails|does|do|keeps?|gets?|takes?|goes|wins?|means?|counts?|comes?|saw)\b/i;
const WHICH = /^(?:what|whether|which|how|where|who|whom|whose|when) /i;
/** A comment as a sentence that says what the step does; undefined when it says something else. */
export function fromComment(comment: string, kind?: string): string | undefined {
  // "in `folder`" is a name of the code: the sentence holds without it.
  const said = comment.replace(/ (?:at|in|of|by|for|from|since|to|with|on|around|below|under|within) `[^`]*`/g, '');
  const [sentence = ''] = said.split(/(?<=[.!?])\s+(?=["'(A-Z])/);
  // As far as it reads without code names, and no longer than a line or two.
  const clauses = sentence.split(/(?<=[^\s])(?=[;:] | [–—] | \()|(?=, )/);
  let text = '';
  for (const clause of clauses) {
    if (codey(text + clause) || VALUES.test(clause) || (text && count(text + clause) > MOST_WORDS)) break;
    text += clause;
  }
  if (count(text) < 3 || count(text) > MOST_WORDS + 6 || (text.match(/"/g)?.length ?? 0) % 2) return undefined;
  const [first = '', ...rest] = text.split(' ');
  const verb = first.toLowerCase();
  // "Logs whose edits are …" are logs, and a class is a thing: "Notes a founder can read" are notes.
  const thing = NOUNS.has(verb.replace(/s$/, '')) && (kind === 'class' || /^(?:whose|still|of|from|with|where)$/.test(rest[0] ?? ''));
  if (DOES.has(verb) && !thing) return ended(capital(text));
  // "Free delivery from 50" is a rule, not freeing something: it reads as it stands.
  if (verb === 'free' && !/^(?:the|a|an|its|their|this|that|these|those|all|any|every|each|one|up)$/.test(rest[0] ?? '')) return ended(capital(text));
  if (VERBS.has(verb) && /^[A-Z]/.test(first)) return ended(capital([does(verb), ...rest].join(' ')));
  const [head = ''] = text.split(/[,;:]/);
  if (thing || WHICH.test(text) || (THING.test(text) && !FINITE.test(head) && !/^\w+ \w+ \w+ed$/.test(head)))
    return ended(`${kind === 'class' ? 'Looks after' : 'Works out'} ${first.toLowerCase()} ${rest.join(' ')}`);
  return undefined;
}

/** Whether a definition does something when it runs: not a type, nor a value set once. */
export function runs(kind: string | undefined, code: string): boolean {
  if (kind === 'type' || kind === 'interface' || kind === 'enum') return false;
  if (kind !== 'constant' && kind !== 'variable') return true;
  return /^[^=]*=\s*(?:async\s+)?(?:function\b|lambda\b|(?:<[^>]*>\s*)?\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*(?::[^=]{1,120}?)?=>|[\w$]+\s*=>)/.test(
    code,
  );
}

// Code this short, with no comment on it and for its own file only, is a detail of the step that uses it.
const DETAIL = 4;
/** What its author wrote that a definition does, in one sentence, if anything; `detail` when it is no
 * step of its own: a type, a value, or a few lines nobody explained. */
export function stepSays(text: string, def: StepDef): { says?: string; detail?: true } {
  const lines = text.split('\n');
  const code = lines.slice((def.start ?? def.line) - 1, def.end ?? def.line);
  const works = runs(def.kind, code.join('\n'));
  const hidden = /^export\b/m.test(text) ? !/^\s*export\b/.test(code[0] ?? '') : def.name.startsWith('_');
  const says = fromComment(commentOn(lines, def), def.kind);
  return { ...(says ? { says } : {}), ...(works && (says || code.length > DETAIL || !hidden) ? {} : { detail: true }) };
}
