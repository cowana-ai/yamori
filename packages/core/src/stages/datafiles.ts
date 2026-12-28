// Which files a piece of code reads and writes (documents, tables, PDFs, data
// dumps), read from the code with no AI. Each access becomes a path pattern:
// literal parts are kept and variables become {name}, so
//   open(base / f"{month}/brief.md")  →  read  {base}/{month}/brief.md  (md)
// Works on Python, JS/TS, Java, Go and Rust text. It is a hint, not a proof: a path
// built far away (config, CLI flags) shows as {name}.

import fs from 'node:fs';
import path from 'node:path';

// --- a tiny scanner: strings, names, brackets ---
// The two branches never match the same character (a backslash only starts an escape),
// so an unclosed quote before many backslashes cannot backtrack exponentially.
const STRING = /([rRbBuUfF]{0,2})("""|'''|"|'|`)((?:\\[\s\S]|(?!\2)[^\\])*?)\2/y;
const NAME = /[A-Za-z_$][\w$]*/y;
// lang: 'python', 'js', 'java', 'go', 'rust' (undefined reads # as a comment, as Python does).
// Python's // is division, so // comments only count elsewhere.
function tokens(text: any, lang?: any) {
  const out = [];
  const hashComments = !lang || lang === 'python', slashComments = lang && lang !== 'python';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (hashComments && c === '#' && !/[\w$]/.test(text[i - 1] || '')) { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (slashComments && c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (slashComments && c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; continue; }
    // A Rust lifetime ('a, 'static) is not a string.
    if (lang === 'rust' && c === "'" && /^'[A-Za-z_]\w*(?!['\w])/.test(text.slice(i, i + 40))) { i += /^'[A-Za-z_]\w*/.exec(text.slice(i, i + 40))![0].length; continue; }
    STRING.lastIndex = i;
    const string = STRING.exec(text);
    if (string) { out.push({ t: 'str', f: /f/i.test(string[1]!) || string[2] === '`', v: string[3], s: i }); i = STRING.lastIndex; continue; }
    NAME.lastIndex = i;
    const name = NAME.exec(text);
    if (name) { out.push({ t: 'name', v: name[0], s: i }); i = NAME.lastIndex; continue; }
    out.push({ t: 'op', v: c, s: i }); i++;
  }
  return out;
}
// The arguments of the call whose "(" is at tokens[open]: [{ name?, tokens }], and the index after ")".
function callArgs(list: any, open: any) {
  const args = [];
  let depth = 0, current = [], i = open + 1;
  for (; i < list.length; i++) {
    const token = list[i];
    if (token.t === 'op' && '([{'.includes(token.v)) depth++;
    if (token.t === 'op' && ')]}'.includes(token.v)) { if (depth === 0) break; depth--; }
    if (depth === 0 && token.t === 'op' && token.v === ',') { args.push(current); current = []; continue; }
    current.push(token);
  }
  if (current.length) args.push(current);
  return { args: args.map(arg => arg.length > 2 && arg[0].t === 'name' && arg[1].v === '=' && arg[2]?.v !== '=' ? { name: arg[0].v, tokens: arg.slice(2) } : { tokens: arg }), end: i };
}

// --- path patterns ---
// Names that build paths but are not part of them.
const PLUMBING = new Set(['Path', 'PurePath', 'os', 'path', 'join', 'str', 'self', 'this', 'pathlib', 'resolve', 'absolute', 'expanduser', 'fspath', 'f', 'format', 'cwd', 'abspath', 'normpath', 'Paths', 'path_join', 'require', 'process', 'const', 'let', 'var', 'await', 'new', 'encoding', 'utf', 'utf8', 'toString', 'toFile', 'toPath', 'toAbsolutePath', 'getPath', 'getAbsolutePath', 'display', 'as_path', 'to_path_buf', 'to_str', 'to_string_lossy']);
// Words that never name a path on their own, and language keywords.
const STANDALONE_NOISE = new Set(['self', 'this', 'str', 'encoding', 'utf', 'utf8', 'None', 'null', 'undefined', 'True', 'False', 'true', 'false', 'nil', 'StandardCharsets', 'UTF_8', 'mut', 'unwrap', 'expect', 'to_string']);
const KEYWORDS = new Set(['assert', 'in', 'for', 'return', 'await', 'yield', 'if', 'else', 'elif', 'with', 'as', 'not', 'and', 'or', 'async', 'def', 'lambda', 'from', 'import', 'of', 'new', 'const', 'let', 'var', 'is', 'while', 'print']);
const lastName = (text: any) => (String(text).match(/[A-Za-z_$][\w$]*/g) || []).filter(name => !PLUMBING.has(name)).pop() || 'value';
const fString = (text: any, assigned: any) => text.replace(/\$?\{([^{}]*)\}/g, (_: any, inner: any) => { const name = lastName(inner), value = /^[A-Z][A-Z0-9_]*$/.test(inner.trim()) && assigned?.get(inner.trim()); return value?.length === 1 && value[0].t === 'str' && !value[0].f ? value[0].v : '{' + name + '}'; });
// A conditional (a if c else b, c ? a : b) or a boolean picks between values:
// the path is the first choice.
// Calls that only pass a value through.
const BUILTINS = new Set(['next', 'iter', 'sorted', 'list', 'tuple', 'set', 'len', 'any', 'all', 'enumerate', 'zip', 'map', 'filter', 'reversed', 'print', 'repr', 'int', 'float', 'dict', 'String', 'Array', 'Object', 'JSON']);
// a/b/../c → a/c. A {name}/.. stays until {name} is known (loose: then dropped).
function collapse(pattern: any, loose = false) {
  let out = String(pattern), before;
  do { before = out; out = out.replace(/(^|\/)(?!\.\.(?:\/|$))[^/{}]+\/\.\.(?=\/|$)/, '$1').replace(/^\/+/, '').replace(/\/{2,}/g, '/'); } while (out !== before);
  return loose ? out.replace(/\/\.\.(?=\/|$)/g, '').replace(/^\.\.\//, '') : out;
}
const PATH_BUILDER = /path|dir|root|folder|join|Path|with_suffix|with_name|with_stem|resolve/i;
// Paths.get(a, b), Path.of(a, b), Path::new(a), PathBuf::from(a), File::open's File, filepath.Join.
const PATH_OWNERS = new Set(['Paths', 'Path', 'PathBuf', 'filepath', 'File']), PATH_MAKERS = new Set(['get', 'of', 'new', 'from', 'Join']);
const FORMATTERS = new Set(['format', 'Sprintf', 'formatted']);
const closing = (list: any, open: any) => { let depth = 0; for (let i = open; i < list.length; i++) { if (list[i].v === '(') depth++; else if (list[i].v === ')' && --depth === 0) return i; } return list.length - 1; };
const branch = (token: any) => (token.t === 'name' && ['if', 'else', 'and', 'or', 'for'].includes(token.v)) || (token.t === 'op' && token.v === '?');
const resolvable = (value: any) => value && value !== ROOT && !value.some(branch) && value.some((token: any) => token.t === 'str' || token.v === '/' || token.t === 'name');
function patternOf(list: any, assigned: any, depth = 0): any {
  if (!list?.length) return undefined;
  const cut = list.findIndex(branch);
  if (cut === 0) return undefined;
  if (cut > 0) list = list.slice(0, cut);
  // A bare name: what it was set to in the same function, if known.
  const plain = list.filter((token: any) => !(token.t === 'op' && '()'.includes(token.v)));
  if (plain.length === 1 && plain[0].t === 'name' && assigned.get(plain[0].v) === ROOT) return '';
  if (plain.length === 1 && plain[0].t === 'name' && resolvable(assigned.get(plain[0].v)) && depth < 4) { const known = patternOf(assigned.get(plain[0].v), assigned, depth + 1); if (known) return known; }
  const pieces = [];
  let rooted = false;
  for (let i = 0; i < list.length; i++) {
    const token = list[i], next = list[i + 1], before = list[i - 1];
    if (token.t === 'root') { rooted = true; continue; }
    if (token.t === 'str') {
      const text = token.f ? fString(token.v, assigned) : token.v;
      // Words and messages are not path parts.
      if (/\s/.test(text) || /^[^/]*:/.test(text) && !/^[A-Za-z]:[\\/]/.test(text) || text.length > 100) continue;
      // ".md" from with_suffix(".md") or + ".md" belongs to the last piece.
      if (/^\.[\w]{1,6}$/.test(text) && FORMATS.test(text) && pieces.length) pieces[pieces.length - 1] += text;
      else if (text) pieces.push(text);
      continue;
    }
    if (token.t !== 'name' || KEYWORDS.has(token.v)) continue;
    // Rust paths (std::fs, Path::new): the module part is not a path piece.
    if (next?.v === ':' && list[i + 2]?.v === ':') continue;
    // A template filled from the next arguments: format!("{}/x.md", dir), fmt.Sprintf("%s/x.md", dir), String.format(...).
    if (FORMATTERS.has(token.v) && (next?.v === '(' || next?.v === '!' && list[i + 2]?.v === '(')) {
      const open = next.v === '!' ? i + 2 : i + 1, { args, end } = callArgs(list, open), template = args[0]?.tokens;
      if (template?.length === 1 && template[0].t === 'str') {
        let index = 1;
        const filled = template[0].v.replace(/\{[^{}]*\}|%[-+ 0#]*\d*(?:\.\d+)?[svdqfx]/g, () => { const arg = args[index++]; return '{' + (arg ? patternOf(arg.tokens, assigned, depth + 1)?.replace(/^\{|\}$/g, '') || lastName(arg.tokens.map(piece => piece.v).join(' ')) : 'value') + '}'; });
        pieces.push(filled); i = end; continue;
      }
    }
    // A call that builds a path (Path(), os.path.join(), series_path(), Paths.get(), Path::new(),
    // new File(dir, name)) shows its parts; any other call (build_filename(), res.get()) is one value.
    const owner = before?.v === '.' ? list[i - 2]?.v : before?.v === ':' && list[i - 2]?.v === ':' ? list[i - 3]?.v : undefined;
    const builder = PATH_BUILDER.test(token.v) || PLUMBING.has(token.v) || token.v === 'File' || owner && PATH_OWNERS.has(owner) && PATH_MAKERS.has(token.v);
    if (next?.v === '(' && !builder) {
      const close = closing(list, i + 1);
      if (before?.v !== '.' && !BUILTINS.has(token.v)) pieces.push('{' + token.v.replace(/^(build|get|make|create|compute|format|load|read)_/, '') + '}');
      i = close; continue;
    }
    // settings.audience_file.expanduser(): the value is the name before a path method.
    const valueBeforeMethod = next?.v === '.' && !PLUMBING.has(token.v) && list[i + 2]?.t === 'name' && (list[i + 2].v === 'parent' || list[i + 3]?.v === '(') && (list[i + 2].v === 'parent' || PLUMBING.has(list[i + 2].v) || /^(parent|name|stem|suffix|with_suffix|with_name|read_text|read_bytes|write_text|write_bytes|open|exists|glob|rglob|iterdir|mkdir|is_file|is_dir)$/.test(list[i + 2].v));
    if (next?.v === '(' || next?.v === '.' && !valueBeforeMethod) continue; // a call or the start of a.b
    if (STANDALONE_NOISE.has(token.v)) continue;
    // x.parent is the folder above x.
    if (before?.v === '.' && token.v === 'parent') { pieces.push('..'); continue; }
    if (before?.v === '.' && /^(name|stem|suffix|parents)$/.test(token.v)) continue;
    // A name set earlier in the function stands for its own pattern.
    const value = assigned.get(token.v);
    if (value === ROOT) continue;
    const known = resolvable(value) && depth < 4 ? patternOf(value, assigned, depth + 1) : undefined;
    if (known === '') continue;
    pieces.push(known || '{' + token.v + '}');
  }
  if (!pieces.length) return rooted ? '' : undefined;
  const joined = collapse(pieces.join('/').replace(/\/{2,}/g, '/').replace(/^\.\//, '').replace(/\/\.(\w{1,6})$/, '.$1'));
  return /^[a-z]+:\/\//i.test(joined) ? undefined : joined.slice(0, 160);
}
// name = expr (Python), const/let/var name = expr (JS), within the code given.
// positions: every value each name is set to, by where it is set, so a read uses the one before it.
function assignments(list: any, positions?: Map<string, { at: number; value: any }[]>) {
  const found = new Map();
  for (let i = 0; i + 2 < list.length; i++) {
    // Go: name := value.
    const walrus = list[i + 1]?.v === ':' && list[i + 2]?.v === '=' && list[i + 3]?.v !== '=';
    if (list[i].t !== 'name' || (!walrus && (list[i + 1].v !== '=' || list[i + 2].v === '=')) || ['==', '!', '<', '>'].includes(list[i - 1]?.v)) continue;
    if (list[i - 1]?.v === '.' || list[i - 1]?.v === '=') continue;
    const value = [];
    let depth = 0;
    for (let j = i + (walrus ? 3 : 2); j < list.length; j++) {
      const token = list[j];
      // The statement ends at the next line's start (no open bracket) or ";".
      if (depth === 0 && value.length && (token.v === ';' || lineBreakBetween(list[j - 1], token))) break;
      if (token.t === 'op' && '([{'.includes(token.v)) depth++;
      if (token.t === 'op' && ')]}'.includes(token.v)) { if (depth === 0) break; depth--; }
      value.push(token);
    }
    // x: Path = ... names x, not the type.
    const target = list[i - 1]?.v === ':' && list[i - 2]?.t === 'name' && !SOURCE.slice(list[i - 2].s, list[i].s).includes('\n') ? list[i - 2].v : list[i].v;
    // x = x / "sub" refines x: keep the earlier value, never a loop.
    if (value.length && !value.some(token => token.t === 'name' && token.v === target)) {
      found.set(target, value);
      (positions?.get(target) ?? positions?.set(target, []).get(target))?.push({ at: list[i].s, value });
    }
  }
  return found;
}
let SOURCE: any = '';
// A line break ends a statement unless the line ends in an operator or an open
// bracket (comments do not count).
const lineBreakBetween = (a: any, b: any) => {
  if (!a || !b) return false;
  const gap = SOURCE.slice(a.s, b.s);
  if (!gap.includes('\n')) return false;
  const rest = gap.split('\n')[0]!.replace(/\s(#|\/\/).*$/, '');
  return !/[\\(\[{,+/]\s*$/.test(rest);
};

// --- what counts as reading or writing a file ---
const FORMATS = /\.(md|markdown|mdx|csv|tsv|pdf|jsonl|ndjson|json|ya?ml|txt|parquet|xlsx|xls|docx|doc|pptx|pkl|pickle|npy|npz|pt|pth|ckpt|safetensors|h5|html?|xml|toml|ini|log|png|jpe?g|webp|gif|wav|mp3|mp4|sqlite|db)(?=$|[^\w])/i;
const formatOf = (pattern: any, fallback: any) => { const ext = (String(pattern).match(FORMATS) || [])[1]?.toLowerCase(); return ({ markdown: 'md', mdx: 'md', yml: 'yaml', htm: 'html', jpeg: 'jpg', pickle: 'pkl', ndjson: 'jsonl', xls: 'xlsx' })[ext!] || ext || fallback || 'file'; };
// name → [mode, path argument index, format when the path has no extension]
const CALLS: any = {
  read_csv: ['read', 0, 'csv'], read_table: ['read', 0, 'csv'], read_json: ['read', 0, 'json'], read_parquet: ['read', 0, 'parquet'], read_excel: ['read', 0, 'xlsx'], read_pickle: ['read', 0, 'pkl'], read_feather: ['read', 0, 'feather'],
  to_csv: ['write', 0, 'csv'], to_json: ['write', 0, 'json'], to_parquet: ['write', 0, 'parquet'], to_excel: ['write', 0, 'xlsx'], to_pickle: ['write', 0, 'pkl'], to_feather: ['write', 0, 'feather'], to_markdown: ['write', 0, 'md'],
  PdfReader: ['read', 0, 'pdf'], PdfFileReader: ['read', 0, 'pdf'], PyPDFLoader: ['read', 0, 'pdf'], PyMuPDFLoader: ['read', 0, 'pdf'], PDFPlumberLoader: ['read', 0, 'pdf'], convert_from_path: ['read', 0, 'pdf'],
  TextLoader: ['read', 0, 'txt'], CSVLoader: ['read', 0, 'csv'], UnstructuredMarkdownLoader: ['read', 0, 'md'], UnstructuredPDFLoader: ['read', 0, 'pdf'], Docx2txtLoader: ['read', 0, 'docx'], JSONLoader: ['read', 0, 'json'], DirectoryLoader: ['read', 0, 'folder'], SimpleDirectoryReader: ['read', 0, 'folder'],
  load_workbook: ['read', 0, 'xlsx'], load_dataset: ['read', 0, 'dataset'],
  readFileSync: ['read', 0], readFile: ['read', 0], createReadStream: ['read', 0], readJson: ['read', 0, 'json'], readJsonSync: ['read', 0, 'json'],
  writeFileSync: ['write', 0], writeFile: ['write', 0], appendFileSync: ['write', 0], appendFile: ['write', 0], createWriteStream: ['write', 0], writeJson: ['write', 0, 'json'], outputFile: ['write', 0],
  FileReader: ['read', 0], FileInputStream: ['read', 0], FileWriter: ['write', 0], FileOutputStream: ['write', 0],
  glob: ['read', 0], rglob: ['read', 0], iglob: ['read', 0], listdir: ['read', 0, 'folder'], scandir: ['read', 0, 'folder'], readdirSync: ['read', 0, 'folder'], readdir: ['read', 0, 'folder']
};
// module.name(...) pairs whose meaning depends on the module.
const MODULE_CALLS: any = {
  'np.load': ['read', 0, 'npy'], 'numpy.load': ['read', 0, 'npy'], 'np.save': ['write', 0, 'npy'], 'np.savez': ['write', 0, 'npz'], 'np.loadtxt': ['read', 0, 'txt'], 'np.savetxt': ['write', 0, 'txt'],
  'torch.load': ['read', 0, 'pt'], 'torch.save': ['write', 1, 'pt'], 'joblib.load': ['read', 0, 'pkl'], 'joblib.dump': ['write', 1, 'pkl'],
  'fitz.open': ['read', 0, 'pdf'], 'pymupdf.open': ['read', 0, 'pdf'], 'pdfplumber.open': ['read', 0, 'pdf'], 'Image.open': ['read', 0, 'image'], 'docx.Document': ['read', 0, 'docx'],
  'shutil.copy': ['write', 1], 'shutil.copyfile': ['write', 1], 'shutil.move': ['write', 1], 'sqlite3.connect': ['read', 0, 'sqlite'],
  'io.open': ['open', 0], 'gzip.open': ['open', 0], 'codecs.open': ['open', 0], 'bz2.open': ['open', 0], 'lzma.open': ['open', 0],
  // Java (java.nio.file.Files)
  'Files.readString': ['read', 0], 'Files.readAllLines': ['read', 0], 'Files.readAllBytes': ['read', 0], 'Files.newBufferedReader': ['read', 0], 'Files.newInputStream': ['read', 0], 'Files.lines': ['read', 0],
  'Files.list': ['read', 0, 'folder'], 'Files.walk': ['read', 0, 'folder'], 'Files.newDirectoryStream': ['read', 0, 'folder'],
  'Files.writeString': ['write', 0], 'Files.write': ['write', 0], 'Files.newBufferedWriter': ['write', 0], 'Files.newOutputStream': ['write', 0], 'Files.copy': ['write', 1], 'Files.move': ['write', 1],
  // Go (os, io/ioutil, path/filepath)
  'os.Open': ['read', 0], 'os.ReadFile': ['read', 0], 'os.ReadDir': ['read', 0, 'folder'], 'os.Create': ['write', 0], 'os.WriteFile': ['write', 0], 'os.OpenFile': ['goOpen', 0],
  'ioutil.ReadFile': ['read', 0], 'ioutil.ReadDir': ['read', 0, 'folder'], 'ioutil.WriteFile': ['write', 0], 'filepath.Glob': ['read', 0],
  // Rust (std::fs, File, csv)
  'fs::read_to_string': ['read', 0], 'fs::read': ['read', 0], 'fs::read_dir': ['read', 0, 'folder'], 'fs::write': ['write', 0], 'fs::copy': ['write', 1], 'fs::rename': ['write', 1],
  'File::open': ['read', 0], 'File::create': ['write', 0], 'Reader::from_path': ['read', 0, 'csv'], 'Writer::from_path': ['write', 0, 'csv']
};
// path.method(...): the receiver is the path.
const PATH_METHODS: any = { read_text: 'read', read_bytes: 'read', write_text: 'write', write_bytes: 'write', open: 'open', glob: 'read', rglob: 'read', iterdir: 'read', mkdir: undefined, exists: undefined };
const NOT_FILES = new Set(['webbrowser', 'requests', 'httpx', 'urllib', 'session', 'client', 'socket', 'subprocess', 'os']);
const modeOf = (args: any) => { const mode = args.find((arg: any) => arg.name === 'mode') || args[1]; const text = mode?.tokens.length === 1 && mode.tokens[0].t === 'str' ? mode.tokens[0].v : ''; return /[wax+]/.test(text) ? 'write' : 'read'; };
// The tokens of the receiver ending just before list[dot] (a.b, Path(x), (a / "b")).
function receiver(list: any, dot: any) {
  let i = dot - 1, depth = 0;
  const start = i;
  for (; i >= 0; i--) {
    const token = list[i];
    // A new line at the outer level starts another statement.
    if (depth === 0 && i < start && lineBreakBetween(token, list[i + 1])) break;
    if (token.t === 'op' && ')]'.includes(token.v)) { depth++; continue; }
    if (token.t === 'op' && '(['.includes(token.v)) { if (depth === 0) break; depth--; continue; }
    if (depth > 0) continue;
    if (token.t === 'name' && KEYWORDS.has(token.v)) break;
    // Two names in a row are two expressions (for doc in x): the receiver ends here.
    if (token.t === 'name' && list[i - 1]?.t === 'name' && depth === 0) { i--; break; }
    if (token.t === 'name' || token.t === 'str' || token.v === '.') continue;
    if (token.v === '/' && list[i - 1] && (list[i - 1].t !== 'op' || ')]'.includes(list[i - 1].v))) continue;
    break;
  }
  return list.slice(i + 1, start + 1);
}

// Every file access in the code: [{ mode: 'read'|'write', pattern, format, line }] (line counts from 1).
// constants: Map(NAME → tokens) from moduleConstants, for names set outside the code given.
// calls: Map(name → [mode, argument index, format, rest]) from fileHelpers: the
// project's own functions that read or write the path they are given.
// every: one entry per line it is read or written on, not per pattern (which function reads what).
function fileAccess(text: any, { constants, calls, lang, every }: any = {}) {
  SOURCE = String(text || '');
  const positions = new Map<string, { at: number; value: any }[]>();
  const list = tokens(SOURCE, lang), assigned = new Map([...(constants || []), ...assignments(list, positions)]), out: any = [];
  // A name set more than once (path = … in two functions of a file): the value set last before
  // the read, so each function's read names its own file.
  const assignedBefore = (at: number) => {
    let view: Map<any, any> | undefined;
    for (const [name, sets] of positions) {
      if (sets.length < 2) continue;
      const before = sets.filter(one => one.at < at).at(-1);
      if (before && before.value !== assigned.get(name)) (view ??= new Map(assigned)).set(name, before.value);
    }
    return view ?? assigned;
  };
  const lineAt = (index: any) => SOURCE.slice(0, index).split('\n').length;
  const add = (mode: any, tokensOfPath: any, fallback: any, at: any) => {
    const pattern = patternOf(tokensOfPath, at >= 0 ? assignedBefore(at) : assigned);
    if (!pattern || pattern === '{value}') return;
    out.push({ mode, pattern, format: formatOf(pattern, fallback), line: lineAt(at) });
  };
  for (let i = 0; i < list.length - 1; i++) {
    const token = list[i];
    if (token!.t !== 'name' || list[i + 1]!.v !== '(') continue;
    const dotted = list[i - 1]?.v === '.' && list[i - 2]?.t === 'name' ? list[i - 2]!.v + '.' + token!.v : undefined;
    // Rust: module::name(…).
    const pathed = list[i - 1]?.v === ':' && list[i - 2]?.v === ':' && list[i - 3]?.t === 'name' ? list[i - 3]!.v + '::' + token!.v : undefined;
    const { args } = callArgs(list, i + 1);
    const known = (dotted && Object.hasOwn(MODULE_CALLS, dotted) && MODULE_CALLS[dotted]) || (pathed && Object.hasOwn(MODULE_CALLS, pathed) && MODULE_CALLS[pathed]);
    if (known) {
      // os.OpenFile(name, os.O_WRONLY|os.O_CREATE, 0644): the flags say whether it writes.
      const mode = known[0] === 'open' ? modeOf(args) : known[0] === 'goOpen' ? (args[1]?.tokens.some(piece => /^O_(WRONLY|RDWR|CREATE|APPEND|TRUNC)$/.test(piece.v)) ? 'write' : 'read') : known[0];
      if (args[known[1]]) add(mode, args[known[1]]!.tokens, known[2], token!.s);
      continue;
    }
    if (dotted && NOT_FILES.has(list[i - 2]!.v)) continue;
    // def read_file_safe(path): the definition itself is not a call.
    const defining = ['def', 'function', 'func', 'fn'].includes(list[i - 1]?.v);
    const helper = !defining && calls?.get(token!.v);
    if (helper && !(dotted && NOT_FILES.has(list[i - 2]!.v))) {
      const arg = args.filter(item => !item.name)[helper[1]];
      if (arg) add(helper[0], [...arg.tokens, ...(helper[3] ? tokens(helper[3]).map(piece => ({ ...piece, s: -1 })) : [])], helper[2], token!.s);
      continue;
    }
    if (token!.v === 'open' && list[i - 1]?.v !== '.') { if (args[0]) add(modeOf(args), args[0].tokens, undefined, token!.s); continue; }
    if (list[i - 1]?.v === '.' && Object.hasOwn(PATH_METHODS, token!.v) && !(Object.hasOwn(CALLS, token!.v) && CALLS[token!.v].length)) {
      let mode = PATH_METHODS[token!.v];
      if (!mode) continue;
      if (mode === 'open') { const first = args[0]?.tokens; mode = first?.length === 1 && first[0].t === 'str' && /[wax+]/.test(first[0].v) ? 'write' : 'read'; }
      add(mode, receiver(list, i - 1), token!.v === 'iterdir' ? 'folder' : undefined, token!.s);
      continue;
    }
    if (Object.hasOwn(CALLS, token!.v)) {
      const [mode, index, fallback] = CALLS[token!.v];
      // path.glob("*.md"): the receiver is the folder and the argument the files.
      if ((token!.v === 'glob' || token!.v === 'rglob') && list[i - 1]?.v === '.' && list[i - 2]?.v !== 'glob') {
        const folder = receiver(list, i - 1), pattern = args[0]?.tokens || [];
        add(mode, [...folder, { t: 'op', v: '/' }, ...pattern], fallback, token!.s);
        continue;
      }
      const arg = args.find(item => ['path', 'file', 'filename', 'fname', 'filepath', 'path_or_buf', 'io', 'fp'].includes(item.name)) || args.filter(item => !item.name)[index];
      if (arg) add(mode, arg.tokens, fallback, token!.s);
    }
  }
  // One entry per (mode, pattern), or per line too.
  const seen = new Set();
  return out.filter((item: any) => { const key = item.mode + '\0' + item.pattern + (every ? '\0' + item.line : ''); return !seen.has(key) && seen.add(key); });
}

// UPPER_CASE = "..." at the top level of each file: names like SERIES_JSON_FILE
// that paths are built from. A name set in two files to different values is left out.
// Also settings fields (audience_file: Path = Field(default=DEFAULT_AUDIENCE_FILE)),
// and a root built from __file__ (REPO_ROOT = Path(__file__).parents[5]), which is
// the project itself and adds nothing to a path.
const ROOT = [{ t: 'root', v: '' }];
function moduleConstants(texts: any) { return whole(constantPieces(texts)); }
function* constantPieces(texts: any): Generator<void, Map<any, any>> {
  const found = new Map(), clash = new Set();
  const lines = (text: any) => [
    ...[...String(text || '').matchAll(/^(?:export\s+)?(?:const\s+)?([A-Z][A-Z0-9_]*)\s*(?::[^=\n]+)?=\s*([^\n]+)$/gm)].map(match => [match[1], match[2]]),
    // Java: static final String BRIEF = "brief.md"; Go: const briefFile = "brief.md"; Rust: pub const BRIEF: &str = "brief.md";
    ...[...String(text || '').matchAll(/^[ \t]*(?:(?:public|private|protected|static|final)\s+)+(?:String|Path|File)\s+([A-Za-z_]\w*)\s*=\s*([^\n;]+);/gm)].map(match => [match[1], match[2]]),
    ...[...String(text || '').matchAll(/^[ \t]*(?:const|var)\s+([A-Za-z_]\w*)\s*(?:string\s*)?=\s*("[^"\n]*"|`[^`\n]*`)\s*$/gm)].map(match => [match[1], match[2]]),
    ...[...String(text || '').matchAll(/^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)\s*:[^=\n]+=\s*([^\n;]+);/gm)].map(match => [match[1], match[2]]),
    // A property that only returns a path: def audience_profile_path(self) -> Path: return REPO_DIR / "x.md"
    ...[...String(text || '').matchAll(/^[ \t]*def\s+([a-z_][a-z0-9_]*)\(\s*self\s*\)\s*(?:->\s*[^:\n]+)?:\s*\n(?:[ \t]*(?:#[^\n]*|[rRuU]?"{3}[^\n]*"{3})\s*\n)*[ \t]+return\s+([^\n]+)$/gm)].map(match => [match[1], match[2]]),
    ...[...String(text || '').matchAll(/^[ \t]+([a-z_][a-z0-9_]*)\s*:\s*[^=\n]+?=\s*Field\(\s*(?:default\s*=\s*)?([^,)\n]+)/gm)].map(match => [match[1], match[2]]),
    ...[...String(text || '').matchAll(/^[ \t]+([a-z_][a-z0-9_]*)\s*:\s*(?:Path|str|Optional\[(?:Path|str)\]|Path \| None)\s*=\s*([^\n#]+)/gm)].filter(match => !/^\s*Field\(/.test(match[2]!)).map(match => [match[1], match[2]])
  ];
  // A lowercase field or property only counts when it holds a path: a constant,
  // a / join, or a file name (not description="The customer the invoices belong to").
  const pathLike = (value: any) => value.some((token: any) => token.v === '/' || token.v === '__file__' || token.t === 'name' && /^[A-Z][A-Z0-9_]+$/.test(token.v) || token.t === 'str' && (/\//.test(token.v) || FORMATS.test(token.v)));
  for (const text of texts) {
    yield;
    for (const match of lines(text).map(([name, value]) => [, name, value!.replace(/\s+(#|\/\/).*$/, '').trim()])) {
      SOURCE = match[2];
      let value: any = tokens(match[2]);
      if (/^[a-z]/.test(match[1]!) && (/^\w+\s*=/.test(match[2]!) || !pathLike(value))) continue;
      if (value.some((token: any) => token.v === '__file__')) value = ROOT;
      if (!value.length || value.some((token: any) => token.t === 'op' && '[{'.includes(token.v)) && !value.some((token: any) => token.t === 'str')) continue;
      const key = JSON.stringify(value.map((token: any) => token.v));
      if (found.has(match[1]) && found.get(match[1]).key !== key) clash.add(match[1]);
      found.set(match[1], { key, value });
    }
  }
  return new Map([...found].filter(([name]) => !clash.has(name)).map(([name, item]) => [name, item.value]));
}

// Matches a pattern against project paths: {name} and * stand for one path part.
function patternBody(pattern: any) {
  return pattern.split(/(\{[^}]*\}|\*\*|\*)/).map((part: any) => part === '**' ? '.*' : part === '*' || /^\{.*\}$/.test(part) ? '[^/]*' : part.replace(/[.+?^$()|[\]\\]/g, '\\$&')).join('');
}
function patternRegExp(pattern: any) {
  return new RegExp('^(?:.*/)?' + patternBody(pattern) + (/\/$|\{[^}]*\}$/.test(pattern) ? '(?:/.*)?' : '') + '$');
}

// The language of a file, for its comments and its file calls.
const LANGS = [[/\.(py|ipynb)$/i, 'python'], [/\.(m?[jt]sx?|cjs)$/i, 'js'], [/\.java$/i, 'java'], [/\.go$/i, 'go'], [/\.rs$/i, 'rust']];
const langOf = (file: any) => LANGS.find(([pattern]: any) => pattern!.test(String(file || '')))?.[1];
// Functions that read or write a path they are given: read_file_safe(path) reads
// {path}, so read_file_safe(root / "account.md") reads root/account.md.
// Returns Map(name → [mode, argument index, format, rest]).
function paramsOf(text: any) {
  const open = text.indexOf('('); if (open < 0) return [];
  let depth = 0, end = open;
  for (; end < text.length; end++) { if (text[end] === '(') depth++; else if (text[end] === ')' && --depth === 0) break; }
  const out = [], inner = text.slice(open + 1, end);
  let current = '', level = 0;
  for (const c of inner + ',') { if ('([{'.includes(c)) level++; if (')]}'.includes(c)) level--; if (c === ',' && level === 0) { out.push(current); current = ''; } else current += c; }
  // The name of each parameter: before a colon (Python, TS, Rust: p: Path), first in Go
  // (func f(p string)), last in Java and C-like code (final Path p).
  const goStyle = /\bfunc\b/.test(text.slice(0, open));
  return out.map(part => {
    const plain = part.split('=')[0]!.trim().replace(/^\*+/, '').replace(/^(final|mut|const|ref|readonly|public|private|protected)\s+/g, '').replace(/[&*]/g, '').trim();
    if (plain.includes(':')) return plain.split(':')[0]!.trim().split(/\s+/).pop();
    const words = plain.split(/\s+/).filter(Boolean);
    return goStyle ? words[0] : words[words.length - 1];
  }).filter(name => name && /^[A-Za-z_$][\w$]*$/.test(name) && !['self', 'cls', 'this'].includes(name));
}
// skip: functions (file#symbol) never to treat as helpers.
function fileHelpers(nodes: any, texts: any, constants: any, skip = new Set()) {
  return whole(helperPieces(nodes, texts, constants, skip));
}
// Work that can stop between two pieces (yield): done in one go, or with a pause wherever there is one.
function whole<T>(pieces: Generator<void, T>): T {
  for (;;) { const step = pieces.next(); if (step.done) return step.value; }
}
async function inPieces<T>(pieces: Generator<void, T>, pause: () => Promise<void>): Promise<T> {
  for (;;) { const step = pieces.next(); if (step.done) return step.value; await pause(); }
}
function* helperPieces(nodes: any, texts: any, constants: any, skip = new Set()): Generator<void, Map<any, any>> {
  const helpers = new Map();
  for (let pass = 0; pass < 2; pass++) {
    for (const node of nodes) {
      if (skip.has(node.file + '#' + node.symbol)) continue;
      const text = texts.get(node.file); if (!text || !node.line) continue;
      yield;
      const lines = text.split('\n').slice(node.line - 1, node.end || node.line);
      const params = paramsOf(lines.slice(0, 6).join('\n'));
      if (!params.length) continue;
      for (const access of fileAccess(lines.join('\n'), { constants, calls: helpers, lang: langOf(node.file) })) {
        const lead = /^\{([^}]+)\}(.*)$/.exec(access.pattern), index = lead ? params.indexOf(lead[1]) : -1;
        if (index >= 0 && !helpers.has(node.symbol)) helpers.set(node.symbol, [access.mode, index, access.format === 'file' ? undefined : access.format, lead![2] ? JSON.stringify(lead![2]) : '']);
      }
    }
  }
  return helpers;
}

// --- one part's data: what its steps read and write ---
const MAX_ITEMS = 18, MAX_HELPERS = 40;
const vague: any = (pattern: any) => /^\{[^}]+\}$/.test(pattern);
// steps: the part's steps; tree: its call tree (callgraph.callTree); texts: Map(file → source).
// Each step's own code is read, plus helpers it reaches without passing another step.
// Returns [{ id, pattern, format, reads: [step key], writes: [step key], at: [{ file, line }], examples, matches }].
type PartInput = { steps: any; tree: any; texts: any; listFiles?: () => string[] };
function partData(input: PartInput) { return whole(dataPieces(input)); }
// The same, letting others in now and then: a big part takes a second or more.
function partDataInPieces(input: PartInput, pause: () => Promise<void>) { return inPieces(dataPieces(input), pause); }
function* dataPieces({ steps, tree, texts, listFiles }: PartInput): Generator<void, any> {
  const constants = yield* constantPieces(texts.values());
  const keys = new Set(steps.map((step: any) => step.file + '#' + step.symbol));
  const byId = new Map((tree?.nodes || []).map((node: any) => [node.id, node]));
  // A step can also be a helper (read_file_safe is both): its callers still get the real path.
  const calls = yield* helperPieces(tree?.nodes || [], texts, constants);
  // helper: the helper's own name; what it does with a path it is given is counted
  // where it is called, with the real argument.
  // Many steps reach the same helper: its code is read once.
  const scanned = new Map<string, any[]>();
  const scan = (file: any, from: any, to: any, helper?: any) => {
    const key = [file, from, to, helper].join('|'), found = scanned.get(key) ?? readLines(file, from, to, helper);
    scanned.set(key, found);
    return found;
  };
  const readLines = (file: any, from: any, to: any, helper?: any): any[] => {
    const text = texts.get(file); if (!text || !from) return [];
    const lines = text.split('\n').slice(from - 1, to || from), params = helper && calls.has(helper) ? paramsOf(lines.slice(0, 6).join('\n')) : [];
    return fileAccess(lines.join('\n'), { constants, calls, lang: langOf(file) }).filter((item: any) => !params.includes((/^\{([^}]+)\}/.exec(item.pattern) || [])[1])).map((item: any) => ({ ...item, file, line: from + item.line - 1 }));
  };
  const items = new Map();
  for (const step of steps) {
    const key = step.file + '#' + step.symbol;
    const nodes = (tree?.nodes || []).filter((node: any) => node.file + '#' + node.symbol === key);
    const start = nodes.find((node: any) => node.line === step.line_start) || nodes[0];
    yield;
    const found = [...(start ? scan(start.file, start.line, start.end) : scan(step.file, step.line_start, step.line_end))];
    // Helpers the step calls that are not steps themselves.
    const seen = new Set(start ? [start.id] : []), queue = [...(start?.calls || [])];
    while (queue.length && seen.size < MAX_HELPERS) {
      const node: any = byId.get(queue.shift());
      if (!node || seen.has(node.id) || keys.has(node.file + '#' + node.symbol)) continue;
      seen.add(node.id); yield; found.push(...scan(node.file, node.line, node.end, node.symbol)); queue.push(...node.calls);
    }
    for (const access of found) {
      const item = items.get(access.pattern) || items.set(access.pattern, { pattern: access.pattern, format: access.format, reads: [], writes: [], at: [] }).get(access.pattern);
      if (item.format === 'file' && access.format !== 'file') item.format = access.format;
      const list = access.mode === 'write' ? item.writes : item.reads;
      if (!list.includes(key)) list.push(key);
      if (item.at.length < 3 && !item.at.some((at: any) => at.file === access.file && at.line === access.line)) item.at.push({ file: access.file, line: access.line });
    }
  }
  // Named paths first, then the most used; a bare {name} only when little else is known.
  const ranked = [...items.values()].sort((a, b) => vague(a.pattern) - vague(b.pattern) || (b.reads.length + b.writes.length) - (a.reads.length + a.writes.length) || (a.pattern < b.pattern ? -1 : 1));
  const shown = ranked.filter(item => !vague(item.pattern) || ranked.filter(other => !vague(other.pattern)).length < 4);
  // Real files in the project that fit each pattern, as examples.
  const files = listFiles ? listFiles() : [];
  // Only a pattern with a fixed name in it (ledger.json, terms.md) points at real files.
  const fixed = (pattern: any) => pattern.split('/').some((part: any) => /[A-Za-z0-9]/.test(part.replace(/\{[^}]*\}|\*|…/g, '')));
  // A bare name (account.md) is only the file at the project root, not any account.md.
  const matching = (pattern: any) => !fixed(pattern) ? [] : !pattern.includes('/') ? files.filter((file: any) => file === pattern) : files.filter((file: any) => patternRegExp(pattern.replace(/…/g, '**')).test(file));
  // Files that really exist in the project come first (an audience profile beats a
  // run log written by many steps); then the most used. At most MAX_ITEMS boxes.
  const exists = shown.map(item => ({ item, matches: matching(item.pattern) }));
  const kept = exists.sort((a, b) => Number(b.matches.length > 0) - Number(a.matches.length > 0)).slice(0, MAX_ITEMS).sort((a, b) => shown.indexOf(a.item) - shown.indexOf(b.item));
  const withFiles = kept.map(({ item, matches }: any, index) => ({ id: 'd' + index, ...item, examples: matches.slice(0, 3), matches: matches.length }));
  // A leading {name} that other files show the place of: say where it is now.
  const known = bindings(withFiles);
  const placed = withFiles.map(item => {
    const lead = /^\{([^}]+)\}(\/.*)$/.exec(item.pattern), place = lead && known.get(lead[1]);
    const where = place ? collapse(place + lead[2], true) : undefined;
    const better = where && !item.matches ? matching(where) : [];
    const all = better.length ? better : matching(item.pattern);
    return { ...item, ...(where ? { where } : {}), ...(better.length ? { examples: better.slice(0, 3), matches: better.length } : {}), label: describe(where || item.pattern, item.format), all };
  });
  // Two patterns for the same real files (assets/billing/account.md and assets/*/account.md)
  // are one box: the most specific name stays, and both lists of steps merge.
  const byFiles = new Map(), out: any = [];
  const specific = (item: any) => ((item.where || item.pattern).match(/[{*…]/g) || []).length;
  for (const item of placed.slice().sort((a, b) => specific(a) - specific(b))) {
    const key = item.all.length ? item.all.slice().sort().join('\n') : undefined, twin = key && byFiles.get(key);
    if (twin) {
      for (const ref of item.reads) if (!twin.reads.includes(ref)) twin.reads.push(ref);
      for (const ref of item.writes) if (!twin.writes.includes(ref)) twin.writes.push(ref);
      for (const at of item.at) if (twin.at.length < 4 && !twin.at.some((other: any) => other.file === at.file && other.line === at.line)) twin.at.push(at);
      continue;
    }
    if (key) byFiles.set(key, item);
    out.push(item);
  }
  return placed.filter(item => out.includes(item)).map(({ all, ...item }: any) => ({ ...item, pattern: collapse(item.pattern, true), label: item.where ? item.label : describe(collapse(item.pattern, true), item.format) }));
}
// --- plain words for a pattern ---
const FORMAT_WORDS: any = { md: 'Markdown', csv: 'CSV', tsv: 'TSV', pdf: 'PDF', json: 'JSON', jsonl: 'JSON lines', yaml: 'YAML', txt: 'text', parquet: 'Parquet', xlsx: 'Excel', docx: 'Word', pkl: 'pickle', npy: 'NumPy', pt: 'model weights', image: 'image', html: 'HTML', sqlite: 'SQLite' };
const words = (name: any) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
// {billing_root} → "the billing folder"; {month} → "a month folder"; {folder} → "a folder".
function folderWords(name: any) {
  const base = words(name).replace(/\s*\b(path|dir|directory|root|folder)$/, '').trim();
  if (!base || base === 'folder' || base === 'dir') return 'a folder';
  return (base !== words(name) ? 'the ' : 'a ') + base + ' folder';
}
// "Every .md file in a month folder in assets/billing" — what a pattern means, for people.
function describe(pattern: any, format: any) {
  const parts = pattern.split('/').filter(Boolean), last = parts.pop() || pattern;
  const kind = FORMAT_WORDS[format] ? FORMAT_WORDS[format] + ' file' : 'file';
  let name;
  if (last === '*' || last === '**') name = format === 'folder' ? 'Everything' : FORMAT_WORDS[format] ? 'Every ' + kind : 'Every file';
  else if (/^\*\.[\w.]+$/.test(last)) name = 'Every ' + last.slice(1) + ' file';
  else if (/^\{[^}]+\}$/.test(last)) name = format === 'folder' ? 'A folder' : FORMAT_WORDS[format] ? 'A ' + kind : 'A file';
  else if (/[{*]/.test(last)) name = (FORMAT_WORDS[format] ? kind[0]!.toUpperCase() + kind.slice(1) + 's' : 'Files') + ' named ' + last.replace(/\{([^}]+)\}/g, (_: any, x: any) => '<' + words(x) + '>');
  else name = last;
  // Folders from the innermost out; plain folder names stay together.
  const places = [];
  for (const part of parts) {
    const literal = !/^\{[^}]+\}$/.test(part) && !/^\*+$/.test(part);
    if (literal && places.length && places[places.length - 1]!.literal) places[places.length - 1]!.text += '/' + part;
    else places.push({ literal, text: literal ? part : /^\*+$/.test(part) ? 'any folder' : folderWords(part.slice(1, -1)) });
  }
  // A path that is only {name}: the code decides it when it runs.
  if (!parts.length && /^\{[^}]+\}$/.test(last)) return 'A ' + (format === 'folder' ? 'folder' : FORMAT_WORDS[format] ? kind : 'file') + ' the code gets as ' + words(last.slice(1, -1));
  return name + (places.length ? ' in ' + places.reverse().map(place => place.text).join(' in ') : '');
}
// What a leading {name} stands for, read from real files other patterns matched:
// {work_path}/invoices.json matched assets/billing/2026-11/.billing/invoices.json, so
// {work_path} is assets/billing/*/.billing. Several places merge into one (… for the middle).
function bindings(items: any) {
  const seen = new Map();
  for (const item of items) {
    const match = /^\{([^}]+)\}\/(.+)$/.exec(item.pattern);
    // Only a fully named rest (invoices.json, .billing/x.md) pins the place down.
    if (!match || !item.examples?.length || /[{*…]/.test(match[2]!)) continue;
    const rest = patternBody(match[2]);
    for (const file of item.examples) {
      const found = new RegExp('^(.+?)/' + rest + '$').exec(file);
      if (found) (seen.get(match[1]) || seen.set(match[1], []).get(match[1])).push(found[1]!.split('/'));
    }
  }
  const out = new Map();
  for (const [name, all] of seen) {
    // One lookalike file proves little: two real files must agree.
    const values: any = [...new Map(all.map((value: any) => [value.join('/'), value])).values()];
    if (all.length < 2) continue;
    const same = values.every((value: any) => value.length === values[0].length);
    if (same && values[0].every((part: any, index: any) => values.every((value: any) => value[index] === part) || index > 0)) { out.set(name, values[0].map((part: any, index: any) => values.every((value: any) => value[index] === part) ? part : '*').join('/')); continue; }
    let head = 0, tail = 0;
    while (values.every((value: any) => value[head] !== undefined && value[head] === values[0][head])) head++;
    while (values.every((value: any) => value.length - tail - 1 > head && value[value.length - tail - 1] === values[0][values[0].length - tail - 1])) tail++;
    // "assets/…" says less than "the invoice folder".
    if (!tail) continue;
    out.set(name, [...values[0].slice(0, head), '…', ...values[0].slice(values[0].length - tail)].join('/'));
  }
  return out;
}

// Project files, relative to root, for matching data patterns (bounded, skips dependencies).
function listProjectFiles(root: any, { skip = [], limit = 20000 }: any = {}) {
  const out: any = [], skipped = new Set(skip);
  const walk = (dir: any, rel: any, depth: any) => {
    if (out.length >= limit || depth > 8) return;
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) return;
      const next = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) { if (!skipped.has(entry.name)) walk(path.join(dir, entry.name), next, depth + 1); }
      else if (entry.isFile()) out.push(next);
    }
  };
  walk(root, '', 0);
  return out;
}

const globOf = (pattern: string) => new RegExp(`(^|/)${pattern.replace(/^\.?\//, '').replace(/[.+?^$()[\]\\|]/g, '\\$&').replace(/\{[^}]*\}/g, '[^/]*').replace(/\*/g, '[^/]*')}$`);

// The newest file a pattern names, and when it was written.
function newestMatching(root: string, files: string[], pattern: string) {
  if (!pattern || pattern.length < 3) return undefined;
  const match = globOf(pattern);
  let best: { file: string; at: number } | undefined;
  let looked = 0;
  for (const file of files) {
    if (!match.test(file)) continue;
    if (++looked > 400) break;
    try {
      const at = fs.statSync(path.join(root, file)).mtimeMs;
      if (!best || at > best.at) best = { file, at };
    } catch {
      // gone since the list was made
    }
  }
  return best ? { file: best.file, at: new Date(best.at).toISOString() } : undefined;
}

export {
  newestMatching,
  fileHelpers,
  paramsOf,
  describe,
  bindings,
  partData,
  partDataInPieces,
  listProjectFiles,
  fileAccess,
  moduleConstants,
  patternOf,
  patternRegExp,
  formatOf,
  tokens,
};
