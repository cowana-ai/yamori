// Syntax colors for code shown at a terminal (`yamori find`): keywords, strings, numbers,
// comments, the names a line defines or calls, types, decorators and constants. A small
// tokenizer per language family, picked by file extension, with no dependency. Strings and
// comments that span lines (Python's triple quotes, /* … */, JS template strings) keep their
// color to their end. Code shown from the middle of a unit starts with no such state, so a
// line inside an unclosed string may read as code: colors only, never the text, change.
import path from 'node:path';
import { styleText } from 'node:util';

type Format = Parameters<typeof styleText>[0];
export type Token =
  | 'keyword'
  | 'string'
  | 'number'
  | 'comment'
  | 'define'
  | 'call'
  | 'type'
  | 'constant'
  | 'decorator'
  | 'self';

// One palette for every language, close to common editor themes.
const PALETTE: Record<Token, Format> = {
  keyword: 'magenta',
  string: 'green',
  number: 'yellow',
  comment: ['gray', 'italic'],
  define: ['blue', 'bold'],
  call: 'blue',
  type: 'yellow',
  constant: 'yellow',
  decorator: 'yellow',
  self: ['red', 'italic'],
};

interface Language {
  keywords: Set<string>;
  constants: Set<string>;
  // Words after which the next name is being defined: def, function, class, fn, …
  definers: Set<string>;
  // Words after which the next name is a type: class, struct, interface, …
  typers: Set<string>;
  self: Set<string>;
  line?: string[];
  block?: [string, string];
  // Quotes that open strings; multi-line ones may span lines.
  quotes: string[];
  multiline: string[];
  // Letters that may prefix a string: f"…", r'…', b"…".
  prefixes?: RegExp;
  decorators?: boolean;
}

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));

const PYTHON: Language = {
  keywords: words(
    'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case type',
  ),
  constants: words('True False None NotImplemented Ellipsis __name__ __file__'),
  definers: words('def class'),
  typers: words('class'),
  self: words('self cls'),
  line: ['#'],
  quotes: ['"""', "'''", '"', "'"],
  multiline: ['"""', "'''"],
  prefixes: /^[rRbBuUfF]{1,2}$/,
  decorators: true,
};
const C_LIKE = {
  line: ['//'],
  block: ['/*', '*/'] as [string, string],
  quotes: ['"', "'"],
  multiline: [] as string[],
};
const JS: Language = {
  ...C_LIKE,
  keywords: words(
    'async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of package private protected public readonly return set static super switch throw try type typeof var void while with yield as satisfies keyof declare namespace abstract override',
  ),
  constants: words('true false null undefined NaN Infinity'),
  definers: words('function class interface type enum'),
  typers: words('class interface type enum extends implements'),
  self: words('this super'),
  quotes: ['`', '"', "'"],
  multiline: ['`'],
  decorators: true,
};
const GO: Language = {
  ...C_LIKE,
  keywords: words(
    'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
  ),
  constants: words('true false nil iota'),
  definers: words('func type'),
  typers: words('type struct interface'),
  self: words(''),
  quotes: ['`', '"', "'"],
  multiline: ['`'],
};
const RUST: Language = {
  ...C_LIKE,
  keywords: words(
    'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct trait type unsafe use where while',
  ),
  constants: words('true false None Some Ok Err'),
  definers: words('fn struct enum trait type mod'),
  typers: words('struct enum trait type impl'),
  self: words('self Self'),
  quotes: ['"'],
};
const C_FAMILY: Language = {
  ...C_LIKE,
  keywords: words(
    'abstract async await break case catch class const continue default delete do else enum extends final finally for fun func goto guard if implements import in inline interface internal let namespace new object open operator override package private protected public return sealed static struct super switch template throw throws try typedef typename union using val var virtual void volatile when where while extern sizeof',
  ),
  constants: words('true false null nullptr NULL nil'),
  definers: words('class struct interface enum fun func'),
  typers: words('class struct interface enum extends implements'),
  self: words('this self super'),
};
const RUBY: Language = {
  keywords: words(
    'alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return super then undef unless until when while yield require',
  ),
  constants: words('true false nil'),
  definers: words('def class module'),
  typers: words('class module'),
  self: words('self'),
  line: ['#'],
  quotes: ['"', "'"],
  multiline: [],
};
const SHELL: Language = {
  keywords: words('if then else elif fi for while until do done case esac in function return local export set'),
  constants: words('true false'),
  definers: words('function'),
  typers: words(''),
  self: words(''),
  line: ['#'],
  quotes: ['"', "'"],
  multiline: [],
};

const BY_EXTENSION: Record<string, Language> = {
  '.py': PYTHON,
  '.pyi': PYTHON,
  '.js': JS,
  '.jsx': JS,
  '.mjs': JS,
  '.cjs': JS,
  '.ts': JS,
  '.tsx': JS,
  '.mts': JS,
  '.cts': JS,
  '.go': GO,
  '.rs': RUST,
  '.rb': RUBY,
  '.sh': SHELL,
  '.bash': SHELL,
  '.zsh': SHELL,
};
const C_EXTENSIONS = '.c .h .cc .cpp .hpp .cxx .java .kt .kts .swift .cs .scala .dart .php .m'.split(' ');

export function languageOf(file: string): Language | undefined {
  const extension = path.extname(file).toLowerCase();
  return BY_EXTENSION[extension] ?? (C_EXTENSIONS.includes(extension) ? C_FAMILY : undefined);
}

interface State {
  // Inside a comment or string that did not end on its line: what closes it.
  open?: { close: string; token: Token };
}

const NUMBER =
  /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|\.\d[\d_]*(?:[eE][+-]?\d+)?)[jJlLuUfFnN]?/;
const NAME = /^[A-Za-z_$][\w$]*[?!]?/;

// One line as [token, text] pieces (text with no token is plain).
function tokenize(line: string, lang: Language, state: State): [Token | undefined, string][] {
  const out: [Token | undefined, string][] = [];
  const push = (token: Token | undefined, text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last[0] === token) last[1] += text;
    else out.push([token, text]);
  };
  let at = 0;
  // The last word that was not plain space: decides whether a name is being defined.
  let previous = '';
  const closeFrom = (from: number, close: string, escapes: boolean) => {
    let index = from;
    while (index < line.length) {
      if (escapes && line[index] === '\\') {
        index += 2;
        continue;
      }
      if (line.startsWith(close, index)) return index + close.length;
      index++;
    }
    return -1;
  };
  if (state.open) {
    const { close, token } = state.open;
    const end = closeFrom(0, close, token === 'string');
    if (end < 0) {
      push(token, line);
      return out;
    }
    push(token, line.slice(0, end));
    state.open = undefined;
    at = end;
  }
  while (at < line.length) {
    const rest = line.slice(at);
    const space = /^\s+/.exec(rest)?.[0];
    if (space) {
      push(undefined, space);
      at += space.length;
      continue;
    }
    const lineComment = lang.line?.find((mark) => rest.startsWith(mark));
    // `#` in shell is a comment only at a word's start; `#!` lines are comments too.
    if (lineComment) {
      push('comment', rest);
      break;
    }
    if (lang.block && rest.startsWith(lang.block[0])) {
      const end = closeFrom(at + lang.block[0].length, lang.block[1], false);
      if (end < 0) {
        push('comment', rest);
        state.open = { close: lang.block[1], token: 'comment' };
        break;
      }
      push('comment', line.slice(at, end));
      at = end;
      continue;
    }
    // A string, with its prefix letters when they touch the quote (f"…", r'…').
    const prefix = /^[A-Za-z]{1,2}(?=["'])/.exec(rest)?.[0];
    const quoteAt = prefix && lang.prefixes?.test(prefix) ? prefix.length : 0;
    const quote = lang.quotes.find((mark) => rest.startsWith(mark, quoteAt));
    if (quote && (quoteAt || !prefix)) {
      const start = at + quoteAt + quote.length;
      const end = closeFrom(start, quote, true);
      if (end < 0) {
        push('string', rest);
        if (lang.multiline.includes(quote)) state.open = { close: quote, token: 'string' };
        break;
      }
      push('string', line.slice(at, end));
      at = end;
      previous = '';
      continue;
    }
    if (lang.decorators && rest[0] === '@') {
      const name = /^@[\w.]+/.exec(rest)?.[0];
      if (name) {
        push('decorator', name);
        at += name.length;
        continue;
      }
    }
    const number = NUMBER.exec(rest)?.[0];
    if (number && !/[\w$]/.test(line[at - 1] ?? '')) {
      push('number', number);
      at += number.length;
      previous = '';
      continue;
    }
    const name = NAME.exec(rest)?.[0];
    if (name) {
      const after = line.slice(at + name.length);
      let token: Token | undefined;
      if (lang.definers.has(previous)) token = lang.typers.has(previous) ? 'type' : 'define';
      else if (lang.keywords.has(name)) token = 'keyword';
      else if (lang.constants.has(name)) token = 'constant';
      else if (lang.self.has(name)) token = 'self';
      else if (/^\s*\(/.test(after) || (lang === RUST && /^!\s*\(/.test(after))) token = 'call';
      else if (/^[A-Z][a-z]\w*$/.test(name) && /[a-z]/.test(name)) token = 'type';
      push(token, name);
      at += name.length;
      previous = name;
      continue;
    }
    push(undefined, rest[0] ?? '');
    at += 1;
    if (!/[\s.]/.test(rest[0] ?? '')) previous = '';
  }
  return out;
}

// Colored lines for a run of source lines from `file` (plain when color is off or the
// language is unknown).
export function highlight(lines: string[], file: string, color: boolean): string[] {
  const lang = color ? languageOf(file) : undefined;
  if (!lang) return lines;
  const state: State = {};
  return lines.map((line) =>
    tokenize(line, lang, state)
      .map(([token, text]) => (token ? styleText(PALETTE[token], text, { validateStream: false }) : text))
      .join(''),
  );
}

// For tests: one line's pieces, as token names.
export function tokens(line: string, file: string): [Token | undefined, string][] {
  const lang = languageOf(file);
  return lang ? tokenize(line, lang, {}) : [[undefined, line]];
}
