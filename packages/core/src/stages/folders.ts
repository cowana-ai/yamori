// The folders a program's code names, worked out from the code with no model: what a gap such
// as {templates_dir} in a traced path stands for. The property, function or constant of that name
// that returns a path is read and worked out (PACKAGE_DIR / "stages", where PACKAGE_DIR =
// Path(__file__).resolve().parents[1]; os.path.join(os.path.dirname(__file__), "prompts");
// path.join(__dirname, "prompts")), the one nearest the file that reads it first. Failing that,
// a folder named like the gap (templates_dir: a stages/ folder). A path that still fits more than
// one file names none: no newest guess.
import path from 'node:path';

type Def = { name: string; kind: string; line: number; start?: number; end?: number };
type Graph = { files: Record<string, { defs?: Def[] } | undefined> };
// onName: told each name whose definitions are looked up, so a caller keeping results can tell
// when a definition of that name comes or goes (the files read come through readText).
export type FolderInput = { graph: Graph; files: string[]; readText: (file: string) => string | undefined; onName?: (name: string) => void };
// pinned: every folder in it is worked out from the code or named by its gap, so it is the same
// file on every run (a gap such as {topic_dir} that only a wildcard fills is not).
export type Resolved = { pattern: string; file?: string; candidates: string[]; pinned: boolean };

const MAX_DEPTH = 8;
// The word a gap's name stands for: templates_dir, notesDir, STYLE_ROOT → stages, prompts, style.
export const folderWord = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/^(.+?)[_-]?(dir|directory|path|root|folder|home|base|location)$/, '$1')
    .replace(/^_+|_+$/g, '');
const QUOTED = /^(?:[rbfuRBFU]{0,2})(['"`])(.*)\1$/;
// The parts of a text at its top level, split on a separator (args on ",", pathlib on "/").
function splitTop(text: string, separator: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let piece = '';
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    if (quote) {
      piece += char;
      if (char === quote && text[at - 1] !== '\\') quote = '';
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      piece += char;
      continue;
    }
    if ('([{'.includes(char)) depth++;
    if (')]}'.includes(char)) depth--;
    if (depth === 0 && text.startsWith(separator, at)) {
      out.push(piece);
      piece = '';
      at += separator.length - 1;
      continue;
    }
    piece += char;
  }
  out.push(piece);
  return out.map((one) => one.trim());
}
// Wrapping parentheses around a whole expression: (a / "b") → a / "b".
function unwrap(text: string): string {
  let out = text.trim();
  while (out.startsWith('(') && out.endsWith(')')) {
    let depth = 0;
    let early = false;
    for (let at = 0; at < out.length; at++) {
      if (out[at] === '(') depth++;
      else if (out[at] === ')' && --depth === 0 && at < out.length - 1) {
        early = true;
        break;
      }
    }
    if (early) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

export function folderResolver(input: FolderInput) {
  const { graph, files } = input;
  const lineCache = new Map<string, string[]>();
  const linesOf = (file: string) => {
    if (!lineCache.has(file)) lineCache.set(file, (input.readText(file) || '').split('\n'));
    return lineCache.get(file) as string[];
  };
  // Folders that hold at least one file of the project, and the files themselves.
  const folders = new Set<string>();
  for (const file of files) for (let dir = path.posix.dirname(file); dir && dir !== '.'; dir = path.posix.dirname(dir)) folders.add(dir);
  const known = new Set(files);
  const exists = (rel: string) => known.has(rel) || folders.has(rel);
  // Files by their name and by their extension, in the list's order: a path whose last part is
  // written out can only be a file of that name, one with a written extension one of that kind.
  const byName = new Map<string, string[]>();
  const byExt = new Map<string, string[]>();
  for (const file of files) {
    const name = path.posix.basename(file), ext = path.posix.extname(file);
    (byName.get(name) ?? byName.set(name, []).get(name))?.push(file);
    (byExt.get(ext) ?? byExt.set(ext, []).get(ext))?.push(file);
  }
  const mayMatch = (pattern: string): string[] => {
    const tail = pattern.split('/').pop() || '';
    if (!tail.includes('{')) return byName.get(tail) || [];
    const ext = /(\.[A-Za-z0-9]+)$/.exec(tail)?.[1];
    return ext && !/\{[^}]*$/.test(tail.slice(0, -ext.length)) ? byExt.get(ext) || [] : files;
  };
  // How close two files are: the folders they share.
  const shared = (a: string, b: string) => {
    const x = a.split('/');
    const y = b.split('/');
    let n = 0;
    while (n < x.length - 1 && n < y.length - 1 && x[n] === y[n]) n++;
    return n;
  };

  // What a name is set to: a function or property that returns one value, or a module constant.
  // Nearest the reading file first.
  const defsNamed = new Map<string, { file: string; def: Def }[]>();
  for (const [file, record] of Object.entries(graph.files || {})) for (const def of record?.defs || []) (defsNamed.get(def.name) ?? defsNamed.set(def.name, []).get(def.name))?.push({ file, def });
  const valuesOf = (name: string, near: string): { file: string; expr: string }[] => {
    input.onName?.(name);
    const out: { file: string; expr: string; near: number }[] = [];
    for (const { file, def } of defsNamed.get(name) || []) {
      const lines = linesOf(file);
      {
        const start = (def.start ?? def.line) - 1;
        const end = def.end ?? def.line;
        const body = lines.slice(start, end);
        if (/^(function|method)$/.test(def.kind)) {
          const returns = body.map((line, at) => (/^\s*return\s+(.+)$/.exec(line) ? at : -1)).filter((at) => at >= 0);
          if (returns.length !== 1) continue;
          out.push({ file, expr: joined(body, returns[0] as number, /^\s*return\s+/), near: shared(file, near) });
        } else {
          const at = body.findIndex((line) => new RegExp(`^\\s*(?:export\\s+)?(?:const\\s+|let\\s+|var\\s+)?${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*`).test(line));
          if (at >= 0) out.push({ file, expr: joined(body, at, new RegExp(`^.*?${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*`)), near: shared(file, near) });
        }
      }
    }
    // A module constant no definition lists: NAME = … at the top of the reading file.
    if (!out.length) {
      const lines = linesOf(near);
      const at = lines.findIndex((line) => new RegExp(`^(?:export\\s+)?(?:const\\s+|let\\s+|var\\s+)?${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*`).test(line));
      if (at >= 0) out.push({ file: near, expr: joined(lines, at, new RegExp(`^.*?${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*`)), near: 99 });
    }
    return out.sort((a, b) => b.near - a.near);
  };
  // An expression from its first line, with the lines it runs on to while brackets are open.
  const joined = (lines: string[], at: number, lead: RegExp) => {
    let text = (lines[at] || '').replace(lead, '');
    let depth = 0;
    const count = (part: string) => {
      for (const char of part) {
        if ('([{'.includes(char)) depth++;
        if (')]}'.includes(char)) depth--;
      }
    };
    count(text);
    for (let next = at + 1; depth > 0 && next < lines.length && next < at + 8; next++) {
      text += ` ${(lines[next] || '').trim()}`;
      count(lines[next] || '');
    }
    return text.replace(/\s+#.*$/, '').replace(/;\s*$/, '').trim();
  };

  // A path expression worked out, relative to the project: undefined when the code can't say.
  const pathMemo = new Map<string, string | undefined>();
  function evaluate(raw: string, file: string, depth: number): string | undefined {
    if (depth > MAX_DEPTH) return undefined;
    const key = `${file}\n${raw}`;
    if (pathMemo.has(key)) return pathMemo.get(key);
    pathMemo.set(key, undefined);
    const value = work(raw, file, depth);
    const clean = value === undefined ? undefined : path.posix.normalize(value);
    // The project's own folder ('.') is a place to start from, never a folder found.
    const out = clean && !clean.startsWith('..') ? clean.replace(/\/$/, '') : undefined;
    pathMemo.set(key, out);
    return out;
  }
  const word = (raw: string, file: string, depth: number): string | undefined => {
    const quoted = QUOTED.exec(raw.trim());
    if (quoted) return /\{|\$\{/.test(quoted[2] as string) ? undefined : (quoted[2] as string);
    // A constant holding a folder's name: SUBDIR = "prompts".
    if (/^[A-Za-z_$][\w$]*$/.test(raw.trim())) {
      const set = valuesOf(raw.trim(), file)[0];
      const inner = set && QUOTED.exec(set.expr);
      if (inner && !/\{|\$\{/.test(inner[2] as string)) return inner[2];
    }
    return evaluate(raw, file, depth + 1);
  };
  function work(raw: string, file: string, depth: number): string | undefined {
    const expr = unwrap(raw.replace(/\.(resolve|absolute|expanduser)\(\s*\)/g, '').replace(/\s+/g, ' '));
    // a / "b" / c: pathlib.
    const slashed = splitTop(expr, ' / ');
    if (slashed.length > 1) {
      const base = evaluate(slashed[0] as string, file, depth + 1);
      if (base === undefined) return undefined;
      const rest = slashed.slice(1).map((one) => word(one, file, depth));
      return rest.every((one) => one !== undefined) ? path.posix.join(base, ...(rest as string[])) : undefined;
    }
    // os.path.join(a, "b"), path.join(__dirname, "..", "prompts"), path.resolve(…).
    let match = /^(?:os\.path|posixpath|ntpath|path|nodePath)\.(join|resolve)\((.*)\)$/s.exec(expr);
    if (match) {
      const args = splitTop(match[2] as string, ',').filter(Boolean);
      const base = evaluate(args[0] as string, file, depth + 1);
      const rest = args.slice(1).map((one) => word(one, file, depth));
      return base !== undefined && rest.every((one) => one !== undefined) ? path.posix.join(base, ...(rest as string[])) : undefined;
    }
    match = /^(?:os\.path|path)\.dirname\((.*)\)$/s.exec(expr);
    if (match) {
      const inner = evaluate(match[1] as string, file, depth + 1);
      return inner === undefined ? undefined : path.posix.dirname(inner);
    }
    match = /^(?:os\.path\.(?:abspath|realpath|normpath)|(?:pathlib\.)?(?:Path|PurePath|PurePosixPath)|str|String|fileURLToPath)\((.*)\)$/s.exec(expr);
    if (match && splitTop(match[1] as string, ',').length === 1) return evaluate(match[1] as string, file, depth + 1);
    // x.parent, x.parents[2], x.joinpath("a", "b").
    match = /^(.*)\.parent$/s.exec(expr);
    if (match) {
      const inner = evaluate(match[1] as string, file, depth + 1);
      return inner === undefined ? undefined : path.posix.dirname(inner);
    }
    match = /^(.*)\.parents\[(\d+)\]$/s.exec(expr);
    if (match) {
      let inner = evaluate(match[1] as string, file, depth + 1);
      for (let n = 0; inner !== undefined && n <= Number(match[2]); n++) inner = path.posix.dirname(inner);
      return inner;
    }
    match = /^(.*)\.joinpath\((.*)\)$/s.exec(expr);
    if (match) {
      const base = evaluate(match[1] as string, file, depth + 1);
      const rest = splitTop(match[2] as string, ',').map((one) => word(one, file, depth));
      return base !== undefined && rest.every((one) => one !== undefined) ? path.posix.join(base, ...(rest as string[])) : undefined;
    }
    // The file itself, and its folder.
    if (expr === '__file__') return file;
    if (expr === '__dirname' || expr === 'import.meta.dirname') return path.posix.dirname(file);
    // A name, a field (self.notes_dir, settings.templates_dir) or a call (notes_dir()): what it is set to.
    match = /^(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)(?:\(\s*\))?$/.exec(expr);
    if (match) {
      for (const value of valuesOf(match[1] as string, file).slice(0, 4)) {
        const found = evaluate(value.expr, value.file, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  // The folder (or file: PROFILE_FILE) a gap's name stands for, from the file that reads it: worked
  // out from the code, and only one the project has.
  const folderMemo = new Map<string, string | undefined>();
  function folder(name: string, near: string): string | undefined {
    const key = `${name}\n${near}`;
    if (folderMemo.has(key)) return folderMemo.get(key);
    let found: string | undefined;
    for (const value of valuesOf(name, near).slice(0, 4)) {
      const one = evaluate(value.expr, value.file, 0);
      if (one !== undefined && (folders.has(one) || known.has(one))) {
        found = one;
        break;
      }
    }
    folderMemo.set(key, found);
    return found;
  }

  /** The one project file a traced path names, read from `near`: gaps worked out from the code,
   * else narrowed by their names and by being nearest; candidates when it stays more than one. */
  const resolved = new Map<string, Resolved>();
  function resolve(pattern: string, near: string): Resolved {
    const key = `${pattern}\n${near}`;
    let found = resolved.get(key);
    if (!found) resolved.set(key, (found = resolveOnce(pattern, near)));
    return { ...found, candidates: [...found.candidates] };
  }
  function resolveOnce(pattern: string, near: string): Resolved {
    const known = path.posix.normalize(pattern.replace(/\{([A-Za-z_$][\w$]*)\}/g, (whole, name: string) => folder(name, near) ?? whole)).replace(/^\.\//, '');
    if (!known.includes('{')) return { pattern: known, ...(exists(known) && !folders.has(known) ? { file: known } : {}), candidates: exists(known) ? [known] : [], pinned: true };
    // What is left: each gap one folder or name, the rest as written; anchored when it starts
    // with a folder worked out, else any path that ends this way.
    const gaps: string[] = [];
    const body = known
      .split(/(\{[^}]*\})/)
      .map((piece) => {
        const gap = /^\{([^}]*)\}$/.exec(piece);
        if (gap) {
          gaps.push(gap[1] as string);
          return '([^/]*)';
        }
        return piece.replace(/[.+?^$()[\]\\|*]/g, '\\$&');
      })
      .join('');
    const anchored = !known.startsWith('{');
    const re = new RegExp(`${anchored ? '^' : '(?:^|/)'}${body}$`);
    let candidates = mayMatch(known).filter((file) => re.test(file)).slice(0, 400);
    // A gap's name narrows it: {templates_dir} is a folder called stages.
    let pinned = true;
    for (const [index, name] of gaps.entries()) {
      const want = folderWord(name);
      const fits = (got: string) => want.length >= 3 && [want, `${want}s`, want.replace(/s$/, '')].includes(got.toLowerCase());
      const kept = candidates.filter((file) => fits((re.exec(file) || [])[index + 1] || ''));
      if (kept.length) candidates = kept;
      else pinned = false;
    }
    // Still several: the ones nearest the file that reads it, when one is nearer than the rest.
    if (candidates.length > 1) {
      const scored = candidates.map((file) => ({ file, near: shared(file, near) }));
      const best = Math.max(...scored.map((one) => one.near));
      const nearest = scored.filter((one) => one.near === best);
      if (best > 0 && nearest.length === 1) return { pattern: known, file: (nearest[0] as { file: string }).file, candidates, pinned };
    }
    return { pattern: known, ...(candidates.length === 1 ? { file: candidates[0] as string } : {}), candidates, pinned: pinned && candidates.length === 1 };
  }

  return { folder, resolve };
}
export type FolderResolver = ReturnType<typeof folderResolver>;
