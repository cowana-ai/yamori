// What a step is about, in plain words, from the names in the code: printReceipt(order) makes a receipt,
// for an order; basketTotal gives the basket total. Only names made of whole ordinary words are said; any
// other gives nothing, and what is said of the step does without it. No project's words are in here.
import type { Step } from './step-code.ts';

// What is done, not what it is about.
const DOES = new Set('get set make build create compute calc calculate work find load fetch read write print show render format send take do run handle process update add to from as is has can with for of on by in out put tell say give use apply check ensure parse convert open close start stop new on place resolve prepare generate draw display list pick select define init on'.split(' '));
// Words that say nothing to a person, and short forms of words.
const EMPTY = new Set('data item items info value values result results res input output args arg opts options option params param props prop config conf ctx context req request response obj object thing things entry entries list array map dict tmp temp prev next curr cur self this that node el elem element row rows key keys str string num number int float bool fn func callback cb impl util utils helper helpers handler main index idx msg err error lang addr attr attrs desc init auth env src dst dest ref refs id ids uid sum all one two each other the and or not default base raw sum acc evt event payload body text txt type kind mode state status flag flags'.split(' '));
// How much of it: an order's total is of an order.
const AMOUNT = new Set('total totals sum cost costs price prices amount count number left length size time duration rate fee score value subtotal'.split(' '));
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).filter(Boolean).map((word) => word.toLowerCase());
const ordinary = (word: string) => /^[a-z]{3,16}$/.test(word) && /[aeiouy]/.test(word);
const alone = (word: string) => (/(?:ss|us|is)$/.test(word) ? word : word.replace(/ies$/, 'y').replace(/s$/, ''));

/** A name as a person would say it, without what is done: `basket total`; nothing when it is not plain. */
export function said(name: string | undefined): string | undefined {
  const words = wordsOf((name ?? '').split(/[.>]/).at(-1) ?? '');
  while (words.length && DOES.has(words[0] as string)) words.shift();
  return words.length > 0 && words.length <= 3 && words.every(ordinary) && !words.every((word) => EMPTY.has(word)) ? words.join(' ') : undefined;
}
export interface Names {
  // What the step gives or makes.
  makes?: string;
  // The one thing it does it for.
  thing?: string;
  // It puts it on paper, or on a page to print.
  prints?: true;
}
export function namesOf(step: Pick<Step, 'name' | 'params' | 'kind'>): Names {
  const makes = said(step.name);
  const own = (makes ?? '').split(' ').filter((word) => word && !AMOUNT.has(word));
  const given = (step.params ?? []).map((param) => said(param.name)).find((name) => name && !name.split(' ').some((word) => EMPTY.has(word) || AMOUNT.has(word)));
  // What it is an amount of, before what it is handed: a basket total is of a basket.
  const thing = own.length && own.length < (makes ?? '').split(' ').length ? own.join(' ') : given ? alone(given) : undefined;
  const prints = /print|receipt|invoice|label|ticket/i.test(step.name);
  return { ...(makes ? { makes } : {}), ...(thing ? { thing } : {}), ...(prints ? { prints } : {}) };
}
