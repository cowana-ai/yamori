// What a meeting of two features means, for someone who does not read code: first the result a person
// would get, then why (what each side now does), what each part says of itself, and what one hands the
// other. Made from what the check found in the code (worktree-meets.ts) and from one small example worked
// through it (step-run.ts), so nothing is said that the code does not show. Not known to be bad: it says
// what the one changes and that the other uses it, what each does there, and that no wrong result was
// found and none was ruled out. All of it is about the step the two share (`touch`), never about what
// else is changing beside it. No model, no names from the code, no files,
// and nothing about any one project: the words for the parts and the steps are the map's own.
import type { Names } from './step-names.ts';
import { doing } from './step-says.ts';
import type { Meet } from './worktree-meets.ts';

export interface Side {
  now: string;
  was?: string;
  // What a person gets wrong shows here.
  wrong?: true;
}
export interface Tale {
  first: string;
  why?: string;
  // The same, a sentence or two at a time. `of`: what this side changes there is not in the code's own
  // words; whoever has the words for exactly that step's change can say them in place of it.
  lines?: { text: string; of?: string; lead?: string }[];
  // What a person can take from it.
  take?: string;
  // By whose side it is.
  sides?: Record<string, Side>;
  // What is handed over, from whom to whom.
  link?: { from: string; to: string; value?: string; words: string };
}
export interface TaleInput {
  // The place of each side on the map: its part's name, or its stage's inside one part. None: not on the map.
  place: (name: string) => string | undefined;
  // Git cannot combine the two: someone has something to choose, whatever else is known of the meeting.
  clash?: boolean;
}

// What a person can hold or read, that can be wrong: said only when the code calls it that.
// What a step can be said to give, by its name alone.
const COUNTS = /(?:^| )(?:amount|average|balance|budget|cost|count|delivery|discount|estimate|fee|forecast|grade|limit|payment|price|quote|rate|salary|score|shipping|size|subtotal|tax|total|weight)s?$/;
const GIVES = /(?:^| )(?:account|amount|answer|average|balance|bill|budget|cost|count|deadline|delivery|discount|estimate|fee|forecast|grade|hint|invoice|label|limit|message|name|notice|order|payment|price|quote|rate|receipt|reminder|report|result|salary|schedule|score|shipping|size|statement|subtotal|summary|tax|title|total|warning|weight)s?$/;
const READ = /^(?:account|answer|balance|banner|bill|board|budget|card|certificate|chart|count|deadline|delivery|discount|email|estimate|fee|forecast|grade|headline|hint|invoice|label|letter|list|mail|menu|message|notice|notification|page|payment|payslip|price|quote|rate|receipt|reminder|report|result|salary|schedule|score|shipping|sign|statement|summary|table|tax|ticket|title|total|warning)$/;
const MONEY: Record<string, string> = { $: 'dollars', '€': 'euros', '£': 'pounds', '¥': 'yen', dollar: '$', dollars: '$', usd: '$', euro: '€', euros: '€', eur: '€', pounds: '£', gbp: '£', yen: '¥' };
const HUNDREDTH: Record<string, string> = { $: 'cents', '€': 'cents', '£': 'pence' };
// What a number counts, by how many of the next smaller one it holds.
const UNITS: Record<string, string> = { day: 'days', days: 'days', h: 'hours', hour: 'hours', hours: 'hours', min: 'minutes', mins: 'minutes', minute: 'minutes', minutes: 'minutes', s: 'seconds', sec: 'seconds', secs: 'seconds', second: 'seconds', seconds: 'seconds', ms: 'milliseconds', milliseconds: 'milliseconds', week: 'weeks', weeks: 'weeks', km: 'kilometres', m: 'metres', metres: 'metres', meters: 'metres', cm: 'centimetres', kg: 'kilos', kilos: 'kilos', g: 'grams', grams: 'grams', gb: 'gigabytes', mb: 'megabytes', kb: 'kilobytes', '%': 'percent', percent: 'percent' };
const HOLDS: [string, number, string][] = [['weeks', 7, 'days'], ['days', 24, 'hours'], ['hours', 60, 'minutes'], ['hours', 3600, 'seconds'], ['minutes', 60, 'seconds'], ['seconds', 1000, 'milliseconds'], ['kilometres', 1000, 'metres'], ['metres', 100, 'centimetres'], ['kilos', 1000, 'grams'], ['gigabytes', 1000, 'megabytes'], ['gigabytes', 1024, 'megabytes'], ['megabytes', 1000, 'kilobytes'], ['megabytes', 1024, 'kilobytes']];

const plainNumber = (value: number, cents = false) => value.toLocaleString('en-US', cents && !Number.isInteger(value) ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
const value = (one: unknown) => (typeof one === 'number' ? plainNumber(one) : typeof one === 'boolean' ? (one ? 'yes' : 'no') : `“${String(one)}”`);
// A word or a number a person can read: never a name from the code, a path or an address.
export const readable = (text: unknown): text is string => typeof text === 'string' && /^(?:-?\d+(?:\.\d+)?|[A-Za-z][A-Za-z ]{0,23})$/.test(text) && !/[a-z][A-Z]/.test(text);
const quoted = (text: string) => (/^-?\d/.test(text) ? plainNumber(Number(text)) : `“${text}”`);
const an = (text: string) => (/^\W?(?:8|1[18](?!\d{3}))|^[aeiou]/i.test(text) ? 'An ' : 'A ');
const lower = (text: string) => (/^[A-Z][a-z]/.test(text) ? (text[0] as string).toLowerCase() + text.slice(1) : text);
const bare = (text: string) => text.trim().replace(/[.!]+$/, '');

// The number as it is said, and what it counts.
interface Amount { say: (value: number) => string; money: boolean; counts?: string; mark?: string }
function amountOf(read: { before?: string; after?: string } | undefined): Amount {
  const after = read?.after?.toLowerCase(), mark = read?.before && MONEY[read.before] ? read.before : after && MONEY[after]?.length === 1 ? MONEY[after] : undefined;
  if (mark) return { say: (one) => `${one < 0 ? '-' : ''}${mark}${plainNumber(Math.abs(one), true)}`, money: true, mark, ...(MONEY[mark] ? { counts: MONEY[mark] } : {}) };
  const unit = after ? UNITS[after] : undefined;
  if (unit) return { say: (one) => (unit === 'percent' ? `${plainNumber(one)}%` : `${plainNumber(one)} ${one === 1 ? unit.replace(/s$/, '') : unit}`), money: false, counts: unit };
  return { say: (one) => plainNumber(one), money: false };
}
// What the changed step counts now, when what it gives is so many times as much of what it was.
function nowCounts(amount: Amount, times: number): string | undefined {
  if (amount.mark && Math.abs(times - 100) < 1e-6) return HUNDREDTH[amount.mark];
  for (const [big, by, small] of HOLDS) {
    if (amount.counts === big && Math.abs(times / by - 1) < 1e-6) return small;
    if (amount.counts === small && Math.abs(times * by - 1) < 1e-6) return big;
  }
  return undefined;
}
const timesWords = (times: number) => (times >= 1 ? `${plainNumber(Math.round(times))} times as much` : `a ${plainNumber(Math.round(1 / times))}th of it`);

const top = (text: string) => text.replace(/^[a-z]|(?<=[.:] )the other\b/g, (one) => (one[0] as string).toUpperCase() + one.slice(1));
const AS_NOW = 'This would happen if the two jobs were put together as they are now.';
const OPEN_YET = 'Yamori has not found a wrong result here, and it has not found that the two are safe together.';
const OPEN = `${OPEN_YET} There is nothing here to approve or reject.`;
const SORTED = 'There is nothing to sort out here.';
const ASK = 'Yamori cannot tell whether that would make a result wrong.';
const NOWHERE = 'The map cannot show where.';

/** The words for one meeting. */
export function taleOf(meet: Meet, input: TaleInput): Tale {
  if (meet.how === 'git') return { first: 'Git cannot join the work of two jobs. Yamori found no other place where the two meet.', why: 'Yamori looked for a step that one job changes and the other uses, and found none.', take: 'It has not found a wrong result here, and it has not found that the two are safe together.' };
  const tale = told(meet, input);
  return !input.clash ? tale : { ...tale, ...(tale.take === OPEN ? { take: OPEN_YET } : tale.take === SORTED ? { take: 'What the two do fits. Only joining their code is left.' } : {}) };
}
function told(meet: Meet, { place }: TaleInput): Tale {
  const by = meet.by ?? (Object.keys(meet.steps)[0] as string), user = meet.user ?? (Object.keys(meet.steps)[1] as string);
  const [from, to] = [place(by), place(user)], away = !from && !to;
  // Both in one place: the one that uses it is the other job there.
  const same = !!from && from === to;
  if (meet.state !== 'bad') return meet.how === 'use' ? using(meet, { by, user, from, to, same }) : sharing(meet, { by, user, from });
  // In the words of the map; a side it has no place for is only the other job.
  const C = from ?? 'the other job', U = same ? `the other job in ${from}` : to ?? (from ? 'the other job' : 'one of them');
  const what = meet.touch?.does;
  const wrong = bad(meet, { C, U, by, user, top, ...(what ? { what } : {}), about: { by: meet.about?.[by] ?? {}, user: meet.about?.[user] ?? {} } });
  const { link, ...rest } = wrong;
  return { ...rest, take: AS_NOW, first: rest.first + (away ? ` ${NOWHERE}` : ''), ...(from && to && !same && link ? { link } : {}) };
}

interface Sides { by: string; user: string; from: string | undefined; to: string | undefined; same: boolean }
const pairs = (values: { was: string; now: string }[]) => values.filter((one) => readable(one.was) && readable(one.now)).slice(0, 2);
// "50 before, 80 now", when the change is one of values.
const moved = (values: { was: string; now: string }[]) => pairs(values).map(({ was, now }) => `It used to go by ${quoted(was)}, and now goes by ${quoted(now)}`)[0];

// One uses what the other changes, and it is not known to go wrong, or known to fit.
function using(meet: Meet, { by, user, from, to, same }: Sides): Tale {
  const touch = meet.touch, fine = meet.state === 'fine', change = touch?.change[by];
  const does = doing(touch?.does, touch?.sure)?.does, when = doing(touch?.user, touch?.userSure)?.does;
  const makes = meet.about?.[by]?.makes, noun = makes && GIVES.test(makes) ? `the ${makes}` : undefined;
  const value = touch?.reads && touch.value ? `the ${touch.value}` : undefined;
  // What the changed step does, as the map tells it, else by what it gives.
  const how = touch?.reads ? `sets ${value ?? 'a value'}` : (does ?? (noun ? `${COUNTS.test(makes as string) ? 'works out' : 'gives'} ${noun}` : undefined));
  const changed = from ? (how ? `how ${from} ${how}` : `a step of ${from}`) : how ? `a step that ${how}` : 'a step';
  const verb = touch?.reads ? 'reads' : 'uses', it = touch?.reads ? 'that value' : how && from ? 'that' : 'that step', way = meet.through ? ', by way of another step' : '';
  const uses = to && !same ? `In another job, ${to} ${verb} ${it}${way}.` : `Another job ${verb} ${it}${same ? ` in ${from} too` : ''}${way}.`;
  const half = !from && !to ? ` ${NOWHERE}` : !from ? ' The map cannot show where the change is.' : !to ? ' The map cannot show where it is used.' : '';
  const C = same || !from ? 'this step' : from, U = same || !to ? 'the other job' : to;
  // What is different in what is handed over, as far as the code tells it.
  const values = change && moved(change.values), part = change?.less ? `It no longer gives the ${change.less}` : change?.more ? `It now gives the ${change.more} too` : undefined;
  const known = values ?? part, open = !known && !fine;
  const step = how ? `${top(C)} ${how}.${known ? ` ${known}.` : open ? ' Yamori cannot say in plain words what is different there now.' : ''}`
    : `Yamori cannot say in plain words what this step ${same || !from ? '' : `of ${from} `}does${open ? ', or what is different there now' : ''}.${known ? ` ${known}.` : ''}`;
  const acts = touch?.acts, gets = touch?.reads ? 'reads this value' : from && !same ? `asks ${from} for this` : 'asks for this';
  const mine = touch?.nothing ? `${U} has ${from && !same ? `${from} do this` : 'this done'}${when ? ` when it ${when}` : ''}. It takes no answer back.` : when ? `${U} ${gets} when it ${when}${acts ? `, and ${acts}` : ''}.` : acts ? `${U} ${gets}, and ${acts}.` : `${U} ${gets}. Yamori cannot say in plain words what for.`;
  const settled = fine ? ` ${top(U)} already goes by the new way.` : '';
  const lines = [{ text: step, ...(open && change?.whole ? { of: by, lead: `${how ? `${top(C)} ${how}. ` : ''}With this change:` } : {}) }, { text: top(mine) + settled }];
  const sides: Record<string, Side> = {
    [by]: { now: how ? `${fine ? 'Changed' : 'Being changed'}: how it ${how}` : `A step here ${fine ? 'changed' : 'is being changed'}`, ...(known ? { was: known } : fine ? {} : { was: 'What is different is not known' }) },
    [user]: { now: `${same ? 'Used by the other job' : `${touch?.reads ? `Reads ${value ?? 'a value'}${from ? ` from ${from}` : ''}` : `Uses ${from ?? 'the step that is changing'}`}`}${when ? ` when it ${when}` : ''}`, ...(fine ? { was: 'It already goes by the new way' } : { was: touch?.nothing ? 'It takes no answer back' : acts ? `It ${acts}` : 'What it does with it is not known' }) },
  };
  const link = from && to && !same ? { link: { from: by, to: user, words: `used by ${to}` } } : {};
  if (fine) return {
    first: `Two jobs fit together. One job changed ${changed}, and ${to && !same ? `${to} already goes by the new way, in another job` : 'the other job already goes by the new way'}.${half}`,
    why: lines.map((one) => one.text).join(' '), lines, take: SORTED, sides, ...link,
  };
  return { first: `One job is changing ${changed}. ${uses} ${ASK}${half}`, why: lines.map((one) => one.text).join(' '), lines, take: OPEN, sides, ...link };
}

// Both change the same step, lines right beside each other, or steps of one part.
function sharing(meet: Meet, { by, user, from }: Pick<Sides, 'by' | 'user' | 'from'>): Tale {
  const fine = meet.state === 'fine', change = meet.touch?.change ?? {}, half = from ? '' : ` ${NOWHERE}`;
  const said = (name: string) => { const one = change[name]; return one && doing(one.does, one.sure)?.does; };
  if (meet.how === 'step') {
    const does = said(by) ?? said(user), what = from ? (does ? `how ${from} ${does}` : `the same step of ${from}`) : does ? `the same step, one that ${does}` : 'the same step';
    if (fine) return { first: `Two jobs fit together. Both made the same change to ${what}.${half}`, take: SORTED };
    const lines = [by, user].map((name, at) => {
      const one = change[name], values = one && moved(one.values), who = at ? 'the other job' : 'one job';
      return values ? { text: `With ${who}, it${values.slice(2)}.` } : { text: `Yamori cannot say in plain words what ${who} changes there.`, ...(one?.whole ? { of: name, lead: `With ${who}:` } : {}) };
    });
    return {
      first: `Two jobs are both changing ${what}. ${ASK}${half}`, why: lines.every((one) => one.text.startsWith('Yamori')) ? 'Yamori cannot say in plain words what either job changes there.' : lines.map((one) => one.text).join(' '), lines,
      take: OPEN, sides: { [by]: { now: does ? `Two jobs are changing how it ${does}` : 'Two jobs are changing the same step here' } },
    };
  }
  if (fine) return { first: `Two jobs fit together. Both made the same change${from ? ` in ${from}` : ''}.${half}`, take: SORTED };
  const beside = meet.how === 'file', file = meet.touch?.file;
  const tell = (name: string, at: number) => { const does = said(name), who = at ? 'The other job' : 'One job'; return does ? `${who} is changing how ${from ?? 'a step'} ${does}${change[name]?.others ? ', among other things' : ''}.` : `Yamori cannot say in plain words what ${who.toLowerCase()} changes there.`; };
  const [x, y] = [said(by), said(user)];
  return {
    first: file ? `Two jobs are changing the same ${file === 'page' ? 'written page' : 'file'} of the project${from ? `, in ${from}` : ''}. ${file === 'page' ? 'Yamori cannot tell whether what they write still agrees.' : ASK}${from ? '' : ' The map does not show it.'}`
      : beside ? `Two jobs are changing steps that are kept together${from ? ` in ${from}` : ''}. Yamori found no place where one uses the other. It cannot tell whether the two together would make a result wrong.${half}`
        : `Two jobs are changing different steps of ${from ?? 'the same part'}. Yamori found no place where one uses the other. It cannot tell whether the two together would make a result wrong.${half}`,
    why: x || y ? `${tell(by, 0)} ${tell(user, 1)}` : 'Yamori cannot say in plain words what either job changes there.',
    take: OPEN,
    sides: { [by]: { now: beside ? file ? `Two jobs are changing the same ${file === 'page' ? 'written page' : 'file'} here` : 'Two jobs are changing steps kept together here' : 'Two jobs are changing different steps here', ...(x && y ? { was: `How it ${x}, and how it ${y}` } : {}) } },
  };
}

interface Of { C: string; U: string; by: string; user: string; what?: string; about: { by: Names; user: Names }; top: (text: string) => string }
function bad(meet: Meet, { C, U, by, user, what, about, top }: Of): Tale {
  const { example, was, now, name } = meet;
  const tale = (first: string, why: string, mine: Omit<Side, 'wrong'>, theirs: Omit<Side, 'wrong'>, handed: string, over: { back?: true; used?: true } = {}): Tale => ({
    first: top(first), why: top(why), sides: { [by]: mine, [user]: { ...theirs, wrong: true } },
    link: over.back ? { from: user, to: by, value: handed, words: `handed to ${C}` } : { from: by, to: user, value: handed, words: `${over.used ? 'used by' : 'handed to'} ${U}` },
  });
  // The step in the map's words: the step that sends a letter to a customer.
  const does = what && /^[A-Z][a-z]+s (?!are\b|is\b)/.test(what) && !/[,;:(]/.test(bare(what)) ? `the step that ${lower(bare(what))}` : undefined;
  const step = does ? `${does}` : `a step of ${C}`;
  const thing = name ? `the ${name}` : undefined;
  // What the other makes of it, when that is a thing a person reads.
  const noun = about.user.makes?.split(' ').at(-1), made = noun && READ.test(noun) ? `the ${about.user.makes}` : undefined;
  const wrong = made ? `${top(made)} is wrong.` : `What ${U} works out is wrong.`;
  const amount = amountOf(example?.read), number = typeof example?.was === 'number' && typeof example.now === 'number' ? { was: example.was, now: example.now } : undefined;
  // What a person reads there, or what it works out: then and now.
  const seen = example?.read ? { was: amount.say(example.read.was), now: amount.say(example.read.now) } : example?.out ? { was: plainNumber(example.out.was), now: plainNumber(example.out.now) } : undefined;

  const yes = example?.was === false ? ['no', 'yes'] : ['yes', 'no'];

  switch (meet.why) {
    case 'gone':
    case 'renamed':
      return tale(`${U} can no longer use ${step}. Its work would stop there.`,
        `${C} ${meet.why === 'gone' ? 'took that step away' : 'gave that step another name'}. ${U} still asks for it${meet.why === 'gone' ? '' : ' by the old one'}, and nothing answers.`,
        { now: meet.why === 'gone' ? 'This step is gone' : 'This step now goes by another name', ...(does ? { was: `It used to be ${does}` } : { was: `It used to be here for ${U}` }) },
        { now: 'Its work would stop here', was: `It used to get an answer from ${C}` }, 'Nothing');
    case 'needs':
      return tale(`${U} can no longer use ${step} the way it does. Its work would go wrong there.`,
        `${C} now needs ${thing ?? 'one more thing'} to do this. ${U} does not hand it over.`,
        { now: `Now needs ${thing ?? 'one more thing'}`, was: 'It used to do without' },
        { now: 'Its work would go wrong here', was: `What it hands over used to be enough` }, name ? `No ${name}` : 'Too little', { back: true });
    case 'extra':
      return tale(`${U} can no longer use ${step} the way it does. Its work would stop there.`,
        `${C} no longer takes one of the things ${U} hands it.`,
        { now: 'Now takes less than it is handed', was: 'It used to take all of it' }, { now: 'Its work would stop here', was: 'What it hands over used to be right' }, 'Too much', { back: true });
    case 'order':
      return tale(`${U} would get things mixed up: it hands them to ${C} in the old order.`,
        `${C} now takes them in another order. ${U} still hands them over in the old one, so one is taken for the other.`,
        { now: 'Now takes things in another order', was: `It used to take them in the order ${U} has` }, { now: 'One thing would be taken for another', was: 'Its order used to be right' }, 'Mixed up', { back: true });
    case 'later':
      return tale(`${U} would go on without the answer.`, `${C} now answers later. ${U} does not wait for that.`,
        { now: 'Now answers later', was: 'It used to answer at once' }, { now: 'It would go on without the answer', was: 'The answer used to be there at once' }, 'No answer yet');
    case 'sooner':
      return tale(`${U} would stop where it waits for ${C}.`, `${C} now answers at once. ${U} still waits for an answer that comes later.`,
        { now: 'Now answers at once', was: 'It used to answer later' }, { now: 'It would stop here, waiting', was: 'Waiting used to be right' }, 'Already answered');
    case 'part':
      return tale(name ? `${U} would have no ${name}.` : `${U} would miss something it needs.`, `${C} no longer gives ${thing ?? 'it'}. ${U} still counts on it.`,
        { now: `No longer gives ${thing ?? 'one thing'}`, was: 'It used to give it' }, { now: name ? `It would have no ${name}` : 'Something it needs would be missing', was: name ? `It used to get ${thing}` : 'It used to get it' }, name ? `No ${name}` : 'One thing less');
    case 'kind':
      return tale(`${U} would get something it cannot use.`, `${C} now gives another kind of answer. ${U} still expects the old kind.`,
        { now: 'Now gives another kind of answer', was: `It used to give what ${U} expects` }, { now: 'It would get something it cannot use', was: 'It used to get what it expects' }, 'Another kind of answer');
    case 'pieces':
      return tale(`${U} would get the wrong number of things, and its work would stop there.`, `${C} now hands over another number of things. ${U} still expects the old number.`,
        { now: 'Now hands over another number of things', was: `It used to hand over what ${U} expects` }, { now: 'Its work would stop here', was: 'The number used to be right' }, 'Another number of things');
    case 'word': {
      const [old, fresh] = [readable(was) ? quoted(was) : 'an answer', readable(now) ? quoted(now) : 'something else'];
      return tale(`${U} would miss what it looks for.`, `${C} ${readable(was) ? `used to say ${old} and now says ${fresh}` : 'no longer gives one of its answers'}. ${U} still looks for ${readable(was) ? old : 'it'}, and it never comes.`,
        { now: `Now says ${fresh}`, was: `It used to say ${readable(was) ? old : 'something else'}` }, { now: `Looks for ${old} that never comes`, was: `${top(readable(was) ? old : 'the answer')} used to come` }, top(fresh));
    }
    case 'nothing':
      return tale(`${U} would go wrong when there is nothing to hand over.`, `${C} can now come back empty. ${U} does not expect that.`,
        { now: 'Now can come back empty', was: 'It used to always have an answer' }, { now: 'It would go wrong with no answer', was: 'It could count on an answer' }, 'Sometimes nothing');
    case 'stops':
      return tale(`${U} would stop when nothing is found, instead of going on.`, `${C} now stops everything when it finds nothing. ${U} still expects an empty answer, and that never comes.`,
        { now: 'Now stops when it finds nothing', was: 'It used to come back empty' }, { now: 'It would stop here', was: 'It used to go on without one' }, 'A stop');
    case 'opposite':
      return tale(`${U} would do the opposite of what it should.`, `${C} now says yes where it said no, and no where it said yes. ${U} still goes by the old answer.`,
        { now: `Now says ${yes[1]} where it said ${yes[0]}`, was: `It used to say ${yes[0]} there` }, { now: 'It would do the opposite', was: 'Its answer used to be right' }, top(`${yes[1]}, not ${yes[0]}`));
    case 'twice':
      return tale(seen ? `${wrong} What should come to ${seen.was} would come to ${seen.now}.` : `${U} would do the same thing twice.`, `${C} now does this itself. ${U} still does it too, so it is done twice.`,
        { now: 'Now does it itself', was: `It used to leave it to ${U}` }, { now: seen ? `Comes to ${seen.now}` : 'Does it a second time', was: seen ? `It should come to ${seen.was}` : 'It used to be the only one' }, number ? plainNumber(number.now) : 'Done already');
    case 'shape':
      return tale(`${U} would read the answer wrong.`, `${C} now writes its answer another way${typeof example?.was === 'string' && typeof example.now === 'string' ? `: ${value(example.now)}, not ${value(example.was)}` : ''}. ${U} still reads it the old way.`,
        { now: typeof example?.now === 'string' ? `Now writes ${value(example.now)}` : 'Now writes its answer another way', was: typeof example?.was === 'string' ? `It used to write ${value(example.was)}` : `It used to write it the way ${U} reads it` }, { now: 'It would read it wrong', was: 'It used to read it right' }, typeof example?.now === 'string' ? value(example.now) : 'Another way of writing');
    case 'turned':
      return tale(`${U} would take the wrong one.`, `${C} now hands things over in another order. ${U} still picks by the old order.`,
        { now: 'Now hands things over in another order', was: `It used to use the order ${U} goes by` }, { now: 'It would take the wrong one', was: 'It used to take the right one' }, 'Another order');
    case 'rule': {
      const plain = readable(was) && readable(now), [old, fresh] = plain ? [quoted(was), quoted(now)] : ['the old one', 'a new one'];
      // Where the two rules part: what a person gets there now, and what the other still counts on.
      const gives = about.by.makes ? `the ${about.by.makes}` : 'the answer', there = number && example?.given !== undefined ? plainNumber(example.given) : undefined;
      return tale(there && number ? `${U} would get it wrong at ${there}: ${gives} is now ${plainNumber(number.now)} there, not ${plainNumber(number.was)}.` : `${U} still goes by ${old}${plain ? `, and that is now ${fresh}` : ''}.`,
        `${C} changed ${plain ? `${old} to ${fresh}` : 'a rule'}. ${U} still goes by ${old}${there && number ? `, so it counts on ${plainNumber(number.was)}` : ''}.`,
        { now: plain ? `Now goes by ${fresh}` : 'Now goes by a new rule', was: `It used to go by ${old}` }, { now: `Still goes by ${old}`, ...(plain ? { was: `That is now ${fresh}` } : {}) }, plain ? `${fresh}, not ${old}` : 'A new rule', { used: true });
    }
    case 'times':
    case 'meaning': {
      const times = meet.times, counts = times === undefined ? undefined : nowCounts(amount, times), thingOf = about.user.thing ?? about.by.thing;
      if (!number) return tale(times === undefined ? `${wrong} It counts on something that now means something else.` : `${wrong} It would count with ${timesWords(times)}.`,
        `${C} now comes to ${times === undefined ? 'a number that means something else' : timesWords(times)}. ${U} still counts with the old one.`,
        { now: times === undefined ? 'What it gives now means something else' : `Now comes to ${timesWords(times)}`, was: `It used to give what ${U} counts on` }, { now: 'Counts with the wrong amount', was: 'It used to be right' }, times === undefined ? 'Another meaning' : top(timesWords(times)));
      const [old, fresh] = [amount.say(number.was), plainNumber(number.now)], read = seen && example?.read ? seen : undefined;
      const shows = about.user.prints ? 'print' : 'show';
      const first = read ? (amount.money && thingOf ? `${made ? wrong : `What ${U} shows is wrong.`} ${an(read.was)}${read.was} ${thingOf} would ${shows} as ${read.now}.` : `${made ? wrong : `What ${U} shows is wrong.`} It would say ${read.now} where it should say ${read.was}.`)
        : seen ? `${wrong} What should come to ${seen.was} would come to ${seen.now}.` : `${wrong} It counts on ${old} and would get ${fresh}.`;
      const becomes = `${old} becomes ${fresh}`;
      const why = counts ? `${C} now counts ${counts}, so ${becomes}. ${U} still ${shows}s that number as ${amount.counts}, so ${made ?? 'it'} says ${read?.now}.`
        : `${C} now comes to ${times === undefined ? 'a number that means something else' : timesWords(times)}, so ${becomes}. ${U} still takes that number for the old one${read ? `, so ${made ?? 'it'} says ${read.now}` : ''}.`;
      const basket = amount.money && about.by.thing ? `${an(old)}${old} ${about.by.thing} now comes out as ${fresh}` : `What was ${old} now comes out as ${fresh}`;
      const paid = amount.money && made && /(?:receipt|invoice|bill|payment)$/.test(made);
      return tale(first, why, { now: basket, was: `It used to come out as ${old}` },
        read ? { now: `${made ? top(made.slice(4)) : 'It'} says ${read.now}`, was: paid ? `The customer ${/receipt|payment/.test(made) ? 'paid' : 'owes'} ${read.was}` : `It should say ${read.was}` }
          : { now: seen ? `Comes to ${seen.now}` : `Would get ${fresh}`, was: seen ? `It should come to ${seen.was}` : `It counts on ${old}` }, fresh);
    }
    // The tests of the two together, and anything else that is known to go wrong.
    default:
      return {
        first: meet.how === 'use' ? top(`${U} uses what changed in ${C}. A check that passes with each job alone fails with both together.`) : `Two jobs changed ${meet.how === 'step' ? 'the same step' : 'things'} in ${C}. A check that passes with each job alone fails with both together.`,
        why: `${meet.how === 'use' ? `${does ? top(`${C} changed ${does}, and ${U} uses it`) : top(`${U} still counts on a step ${C} changed`)}. ` : ''}Each job was tried alone, and then the two together, on a copy. Yamori knows that they fail together, and cannot say in plain words what a person would get.`,
        ...(meet.how === 'use' ? { sides: { [by]: { now: does ? `Changed ${does}` : 'A step here changed' }, [user]: { now: 'Fails a check when the two are together', wrong: true as const } }, link: { from: by, to: user, value: 'Fails together', words: `used by ${U}` } } : {}),
      };
  }
}
