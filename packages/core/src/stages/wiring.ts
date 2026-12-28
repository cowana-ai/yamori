// How the project's programs call each other, found without a model: what each part
// OFFERS (routes, tools, commands, topics, entry scripts, local packages) and where
// another part USES one of those names in its code, config or scripts. The match is by
// name, so it works in any language and project; what counts as offering a name in each
// framework is data (wiring-rules.ts). Also which non-code files (assets) each part
// reads and writes. Nothing here runs project code or asks a model.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import project from '../project/graph.cjs';
import { fileAccess, patternRegExp } from './datafiles.ts';
import { splitSignature } from './signature.ts';
import {
  AI_HOSTS,
  AI_METHODS,
  AI_SDKS,
  ASSET_EXTENSIONS,
  IMAGE_MODEL,
  isModelName,
  CASE_ROUTE,
  COMMON_WORDS,
  CONFIG_EXTENSIONS,
  HTTP_METHODS,
  OFFER_RULES,
  type OfferKind,
  type OfferRule,
  TOOLING_FILES,
} from './wiring-rules.ts';
import { findModels, importsOf, type MlModel } from './ml-models.ts';
import type { Assign, Expr, FnFlow } from './flows.ts';
import type { FileShards } from './file-shards.ts';
import { POOL_FROM } from './facts-pool.ts';
import { folderResolver, type Resolved } from './folders.ts';
import { type Lineage, type LineageMemo, lineages, toldFiles } from './lineage.ts';
import { computeLogic, type FnCall, type FnLogic, fileLogic } from './logic.ts';
import { pause } from './turns.ts';

export const WIRING_VERSION = 25;
// An AI call's id, as the AI index names it (ai-index.ts aiId).
const aiId = (site: Site) => crypto.createHash('sha1').update(`${site.file}:${site.line}:${site.symbol ?? ''}`).digest('hex').slice(0, 12);
const posix = path.posix;
const grammarOf = (file: string): string | undefined => (project.GRAMMAR_FOR as Record<string, string>)[posix.extname(file).toLowerCase()];
const MAX_TEXT = 400_000;
const MAX_CONFIG = 256_000;
const MAX_LITERAL = 300;
const MAX_ACCESS_SCAN = 200_000;
const MAX_GROUP = 40;
const CODE_EXT = /\.(py|js|jsx|mjs|cjs|ts|tsx|mts|cts|go|java|rs|rb|php|sh|bash|zsh|ps1|kt|swift|cs)$/i;
const SCRIPT_FILE = /(^|\/)(Makefile|GNUmakefile|Procfile|Dockerfile|justfile|Justfile)$|\.(sh|bash|zsh|mk|ps1|dockerfile)$/;
// Words that start a program: a path next to one of these is run, not imported.
const RUNNERS = /^(node|nodejs|python[\d.]*|py|uv|uvx|pipx|poetry|npx|npm|pnpm|yarn|bun|bunx|deno|tsx|ts-node|go|cargo|java|ruby|php|sh|bash|zsh|pwsh|-m|exec\w*|spawn\w*|fork|popen|Popen|run|execFile\w*|ProcessBuilder|Command)$/;
// Build manifests: read by tools, never data handed between parts.
const MANIFEST = /(^|\/)(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|setup\.cfg|setup\.py|composer\.json|Gemfile|requirements[^/]*\.txt)$/;
const COMPOSE_FILE = /(^|\/)(docker-)?compose[^/]*\.ya?ml$/i;

type Syntax = {
  type: string;
  text: string;
  parent: Syntax | null;
  startPosition: { row: number };
  endPosition: { row: number };
  namedChildren: Syntax[];
  namedChildCount: number;
  nextNamedSibling: Syntax | null;
  childForFieldName(name: string): Syntax | null;
};
type Graph = {
  files: Record<string, { hash?: string; test?: boolean; contextFile?: boolean; defs?: { name: string; kind: string; line: number; start?: number; end?: number }[] }>;
  edges?: { from: string; to: string; imported?: boolean; names?: string[] }[];
};
export type Part = { id: string; folder: string; files?: string[] };
export type Site = { file: string; line: number; symbol?: string; part?: string };
export type OfferType = OfferKind | 'entry' | 'script' | 'package' | 'service';
export type Offer = { kind: OfferType; name: string; site: Site; method?: string; rule: string; dir?: string };
export type WireKind = 'route' | 'tool' | 'command' | 'topic' | 'import' | 'file';
export type WireLink = {
  id: string;
  kind: WireKind;
  name: string;
  from: Site;
  to: Site;
  confidence: 'exact' | 'ambiguous';
  candidates?: string[];
  evidence: string;
};
export type AssetKind = 'text' | 'config' | 'prompt' | 'data' | 'runtime';
export type Asset = { id: string; path?: string; pattern?: string; kind: AssetKind; owner?: string; readers: Site[]; writers: Site[]; users: Site[] };
export type PartLink = { from: string; to: string; kinds: WireKind[]; names: string[]; count: number; confidence: 'exact' | 'ambiguous'; label: string };
// A model the project names, and where its name is set (a config key or a code default).
export type ModelSetting = { key: string; keys: string[]; value: string; provider?: string; site: Site; source: 'config' | 'code' };
// A function that asks a model: how (an SDK call, or a call to the project's own model
// helper), with which settings and prompts, for text or a picture.
export type AiSite = {
  site: Site;
  via: 'sdk' | 'helper';
  calls: string[];
  models: ModelSetting[];
  prompts: string[];
  output: 'text' | 'image';
  // code: the function (or a helper it calls) reads these settings; name: matched by names
  // (judge_image in judge.py and judges.image.model), so only likely.
  modelsBy?: 'code' | 'name';
  // What it is told, system first; the files pasted into it; an answer read as JSON; and the
  // saved-prompt files its run writes (SavedPrompt patterns).
  pieces?: PromptPiece[];
  inputs?: string[];
  json?: true;
  saved?: string[];
  // Sent through a function several AI calls share (ask_judge, which every judge calls with its own
  // name): where it is, and how many AI calls go through it.
  // calls: the model helpers it calls in turn (chat), for tracing what it is told.
  shared?: { symbol: string; file: string; line: number; count: number; calls: string[] };
};
// A piece of what a model is told: the lines it is written on (end 0: the whole file), its
// role, and the slots filled in when it is sent (${structure}, {topic}, <style>…</style>).
// via: the caller it comes from, for a call many functions send their own prompt through.
export type PromptPiece = { file: string; line: number; end: number; symbol?: string; role: 'system' | 'text' | 'template' | 'file'; slots: string[]; via?: string };
// Files a program writes that keep what it sent a model (runs/…/03-plan.prompt.md, or a JSON
// file with a prompt or messages key), found from the code that writes them.
export type SavedPrompt = { pattern: string; part?: string; writers: Site[]; key?: string; example?: string };
export type Wiring = { version: number; hash: string; offers: Offer[]; links: WireLink[]; assets: Asset[]; partLinks: PartLink[]; models: ModelSetting[]; ai: AiSite[]; saved?: SavedPrompt[]; ml?: MlModel[]; logic?: FnLogic[];
  // Where each AI call's prompt comes from, by AI id (lineage.ts).
  lineage?: Record<string, Lineage>;
  // Not saved: every function, its calls and how it builds its values, for lineage (flows.ts).
  facts?: { fns: Map<string, FnLogic>; calls: Map<string, FnCall[]>; flows: Map<string, FnFlow>; consts?: Map<string, Assign[]>; imports?: Map<string, string[]> } };

// One string seen in a file, with the strings and names around it (the call's arguments,
// the list it sits in, or the config block it belongs to).
// call: the string is (inside) a call's arguments; list: in a list, tuple or array; other:
// a dict, an assignment or alone. Names of tools and topics count only in calls and config.
type Mention = { value: string; site: Site; group: string[]; names: string[]; source: 'code' | 'config' | 'script'; place: 'call' | 'list' | 'other' };
type Constant = { file: string; value: string };

// ---- Reading literals ----------------------------------------------------------------

const STRING_TYPES = new Set([
  'string',
  'template_string',
  'interpreted_string_literal',
  'raw_string_literal',
  'string_literal',
]);
const GROUP_TYPES = new Set([
  'argument_list',
  'arguments',
  'list',
  'tuple',
  'set',
  'dictionary',
  'array',
  'object',
  'literal_value',
  'expression_list',
  'array_initializer',
  'annotation_argument_list',
  'element_value_array_initializer',
  'array_expression',
  'tuple_expression',
  'token_tree',
]);
const ARGS_TYPES = new Set(['argument_list', 'arguments', 'annotation_argument_list', 'token_tree']);
const NAME_TYPES = new Set(['identifier', 'property_identifier', 'field_identifier', 'shorthand_property_identifier']);
const IMPORTS = new Set(['import_statement', 'import_from_statement', 'import_declaration', 'use_declaration', 'import_spec']);
// export … from 'x': the module name is an import; export const X = '…' is ordinary code.
const isReexport = (node: Syntax) => node.parent?.type === 'export_statement' && node.parent.childForFieldName('source') === node;

// The text a string literal holds, with interpolations as *.
export function literalValue(text: string): string {
  let body = text;
  const prefix = /^[A-Za-z]*/.exec(body)?.[0] || '';
  body = body.slice(prefix.length);
  const hashes = /^#+/.exec(body)?.[0] || '';
  body = body.slice(hashes.length);
  for (const quote of ['"""', "'''", '`', '"', "'"]) {
    if (body.startsWith(quote) && body.endsWith(quote + hashes) && body.length >= quote.length * 2) {
      body = body.slice(quote.length, body.length - quote.length - hashes.length);
      break;
    }
  }
  if (text.trimStart().startsWith('`')) body = body.replace(/\$\{[^}]*\}/g, '*');
  else if (/f/i.test(prefix)) body = body.replace(/\{\{|\}\}/g, '').replace(/\{[^{}]*\}/g, '*');
  return body;
}
const isInside = (node: Syntax, types: Set<string>) => {
  for (let current = node.parent; current; current = current.parent) if (types.has(current.type)) return true;
  return false;
};
const isImportCall = (node: Syntax) => {
  const call = node.parent?.parent;
  if (!call || call.type !== 'call_expression') return false;
  const fn = call.childForFieldName('function');
  return fn?.type === 'import' || fn?.text === 'require';
};
// The call's arguments, list, dict or config block a string belongs to: a list or dict
// passed to a call counts as the call's arguments, so keyword arguments (cwd=…) join it.
function groupOf(node: Syntax): Syntax | undefined {
  let current = node.parent;
  for (let depth = 0; current && depth < 4; depth++, current = current.parent) {
    if (!GROUP_TYPES.has(current.type)) continue;
    let group = current;
    for (let up = group.parent, hops = 0; up && hops < 3; up = up.parent, hops++) {
      if (ARGS_TYPES.has(up.type)) {
        group = up;
        break;
      }
      if (!GROUP_TYPES.has(up.type) && !/^(pair|keyword_argument|element_value_pair|spread_element|list_splat|parenthesized_expression)$/.test(up.type)) break;
    }
    return group;
  }
  return undefined;
}
// The strings and names under a node, in source order.
function collect(node: Syntax, strings: string[], names: string[]) {
  const work = [node];
  while (work.length && strings.length + names.length < MAX_GROUP * 2) {
    const item = work.shift() as Syntax;
    if (STRING_TYPES.has(item.type)) {
      const value = literalValue(item.text);
      if (value.length <= MAX_LITERAL) strings.push(value);
      continue;
    }
    if (NAME_TYPES.has(item.type)) names.push(item.text);
    work.unshift(...item.namedChildren);
  }
}

// ---- Calls, decorators and their names -----------------------------------------------

const lastSegment = (text: string) => text.split(/::|\.|->/).pop()?.replace(/[^\w]/g, '') || '';
function calleeOf(node: Syntax): string {
  const fn = node.childForFieldName('function') || node.childForFieldName('name') || node.childForFieldName('macro');
  if (!fn) return '';
  if (fn.type === 'attribute') return node.childForFieldName('function')?.childForFieldName('attribute')?.text || lastSegment(fn.text);
  if (fn.type === 'member_expression') return fn.childForFieldName('property')?.text || lastSegment(fn.text);
  if (fn.type === 'selector_expression') return fn.childForFieldName('field')?.text || lastSegment(fn.text);
  if (fn.type === 'field_expression') return fn.childForFieldName('field')?.text || lastSegment(fn.text);
  return lastSegment(fn.text);
}
// The positional strings and keyword strings of a call or decorator's arguments.
function argumentsOf(args: Syntax | null | undefined) {
  const positional: string[] = [];
  const keywords = new Map<string, string>();
  for (const child of args?.namedChildren || []) {
    if (STRING_TYPES.has(child.type)) positional.push(literalValue(child.text));
    else if (/^(keyword_argument|element_value_pair|pair)$/.test(child.type)) {
      const key = child.childForFieldName('name') || child.childForFieldName('key') || child.namedChildren[0];
      const value = child.childForFieldName('value') || child.namedChildren[child.namedChildren.length - 1];
      if (key && value && STRING_TYPES.has(value.type)) keywords.set(key.text.replace(/['"]/g, ''), literalValue(value.text));
    } else if (child.type === 'object') {
      for (const pair of child.namedChildren) {
        const key = pair.childForFieldName('key'), value = pair.childForFieldName('value');
        if (key && value && STRING_TYPES.has(value.type)) keywords.set(key.text.replace(/['"]/g, ''), literalValue(value.text));
      }
    } else positional.push('');
  }
  return { positional, keywords };
}
// The function or method a decorator, annotation or attribute sits on.
function decoratedName(node: Syntax): string | undefined {
  const parent = node.parent;
  if (parent?.type === 'decorated_definition') return parent.childForFieldName('definition')?.childForFieldName('name')?.text;
  if (parent?.type === 'modifiers') return parent.parent?.childForFieldName('name')?.text;
  for (let next = node.nextNamedSibling; next; next = next.nextNamedSibling) {
    if (/decorator|attribute_item|annotation/.test(next.type)) continue;
    return next.childForFieldName('name')?.text;
  }
  return parent?.childForFieldName?.('name')?.text;
}
type Found = { rule: OfferRule; name: string; method?: string; line: number; raw?: string; handlers?: string[] };

// The functions a registration hands the work to: a function passed by name, or the calls
// inside a small function passed inline ((args) => run(extra, () => doWork(args))).
function handlersOf(argsNode: Syntax | null | undefined): string[] {
  const out: string[] = [];
  for (const child of argsNode?.namedChildren || []) {
    if (NAME_TYPES.has(child.type) || child.type === 'member_expression' || child.type === 'attribute') out.push(lastSegment(child.text));
    else if (/^(arrow_function|function_expression|function|lambda|closure_expression|func_literal)$/.test(child.type) && child.text.length < 2000) {
      const work = [child];
      while (work.length) {
        const item = work.pop() as Syntax;
        if (/^(call|call_expression)$/.test(item.type)) { const callee = calleeOf(item); if (callee) out.push(callee); }
        work.push(...item.namedChildren);
      }
    }
  }
  return [...new Set(out)].filter(name => name.length >= 3);
}
function offerOf(rule: OfferRule, callee: string, args: ReturnType<typeof argumentsOf>, decorated: string | undefined): Found | undefined {
  let name = '';
  if (rule.from === 'path') {
    name = args.positional.find(value => value.startsWith('/')) || '';
    if (!name) for (const key of rule.keywords || []) if (args.keywords.get(key)?.startsWith('/')) name = args.keywords.get(key) as string;
    if (!name) return undefined;
  } else {
    for (const key of rule.keywords || []) if (!name && args.keywords.get(key)) name = args.keywords.get(key) as string;
    if (!name) name = args.positional.find(Boolean) || '';
    if (!name && args.positional.length === 0 && decorated) name = decorated;
    if (rule.from === 'word') name = name.trim().split(/\s+/)[0] || '';
    if (!name || (rule.shape && !rule.shape.test(name))) return undefined;
  }
  const lower = callee.toLowerCase();
  const method = HTTP_METHODS.has(lower) ? lower : /^(get|post|put|patch|delete)mapping$/.test(lower) ? lower.replace('mapping', '') : undefined;
  return { rule, name, raw: name, ...(rule.kind === 'route' && method ? { method } : {}), line: 0 };
}

// ---- One code file -------------------------------------------------------------------

// The keys a value sits under in code: static: { model: '…' } gives [static, model];
// planner_model: str = "…" gives [planner_model]; Field(default="…") under a name too.
function keyChain(node: Syntax): string[] {
  const keys: string[] = [];
  for (let current = node.parent; current && keys.length < 6; current = current.parent) {
    if (/^(pair|keyword_argument|element_value_pair)$/.test(current.type)) {
      const key = current.childForFieldName('key') || current.childForFieldName('name') || current.namedChildren[0];
      if (key && key !== node) keys.unshift(key.text.replace(/['"]/g, ''));
    } else if (/^(assignment|variable_declarator|typed_default_parameter|default_parameter|field_declaration|const_spec|property_signature|public_field_definition)$/.test(current.type)) {
      const key = current.childForFieldName('left') || current.childForFieldName('name') || current.childForFieldName('property');
      if (key && NAME_TYPES.has(key.type)) keys.unshift(key.text);
      break;
    } else if (CALLABLE.test(current.type) && current.type !== 'block') break;
  }
  return keys.filter(key => !/^(default|value|Field|z)$/.test(key));
}

// Whether a node sits inside a function or method (a constant there is not module-level).
const CALLABLE = /^(function_definition|function_declaration|method_definition|method_declaration|function_item|arrow_function|function_expression|lambda|func_literal|class_body|block)$/;
function symbolAbove(node: Syntax): boolean {
  for (let current = node.parent; current; current = current.parent) if (CALLABLE.test(current.type) && current.type !== 'block') return true;
  return false;
}

type FileFacts = { offers: Found[]; mentions: Omit<Mention, 'site'>[] & { line?: number }[]; constants: Map<string, string>; prefixes: { start: number; end: number; prefix: string }[] };

// also: more work on the same tree (the file's logic), so a file is parsed once; its failure
// leaves the facts as they are.
async function codeFacts(indexer: InstanceType<typeof project.Indexer>, grammar: string, text: string, also?: (root: Syntax) => void) {
  const { parser } = await indexer.language(grammar);
  const tree = parser.parse(text);
  if (also) {
    try {
      also(tree.rootNode as Syntax);
    } catch {
      // Worked out again from its own parse.
    }
  }
  const offers: Found[] = [];
  const mentions: { value: string; line: number; group: string[]; names: string[]; place: Mention['place'] }[] = [];
  const constants = new Map<string, string>();
  // Where each module-level constant is written (STYLE_FILES = [...] over lines 40–47).
  const spans: { name: string; start: number; end: number }[] = [];
  const offered = new Set<string>();
  // Characters in long string literals (prompts written as code), and where each one is with
  // the key or name it is given (system: `…`, DECK_SYSTEM = `…`).
  let longText = 0;
  const longs: { start: number; end: number; keys: string[] }[] = [];
  // Model names written in code, with the keys above them (static: { model: '…' }).
  const models: { value: string; line: number; keys: string[] }[] = [];
  const prefixes: { start: number; end: number; prefix: string }[] = [];
  const routerPrefix = new Map<string, string>();
  try {
    const work: Syntax[] = [tree.rootNode as Syntax];
    while (work.length) {
      const node = work.pop() as Syntax;
      const line = node.startPosition.row + 1;
      // Strings written as several pieces joined ("a " "b " …): one long text when long enough.
      if (node.type === 'concatenated_string' && node.text.length >= 200) {
        longText += node.text.length;
        longs.push({ start: line, end: node.endPosition.row + 1, keys: keyChain(node) });
      }
      // Strings: every literal is a possible use of another part's name.
      if (STRING_TYPES.has(node.type)) {
        if (node.text.length >= 200) {
          longText += node.text.length;
          // A docstring documents code; it is never sent to a model.
          const docstring = node.parent?.type === 'expression_statement' && grammar === 'python';
          if (!docstring) longs.push({ start: line, end: node.endPosition.row + 1, keys: keyChain(node) });
        }
        const value = node.text.length > MAX_LITERAL + 8 ? '' : literalValue(node.text);
        const bare = node.parent?.type === 'expression_statement' && grammar === 'python';
        if (isModelName(value)) models.push({ value, line, keys: keyChain(node) });
        if (value && value.length <= MAX_LITERAL && !bare && !isInside(node, IMPORTS) && !isReexport(node) && !isImportCall(node)) {
          const group = groupOf(node);
          const strings: string[] = [], names: string[] = [];
          if (group) collect(group, strings, names);
          const place: Mention['place'] = !group ? 'other' : ARGS_TYPES.has(group.type) ? 'call' : /^(list|tuple|array|expression_list|array_expression|tuple_expression|array_initializer|literal_value)$/.test(group.type) ? 'list' : 'other';
          mentions.push({ value, line, group: strings, names, place });
          // A case label that is a route: case 'POST /api/build'.
          if (/case|switch_label|match_arm|pattern/.test(node.parent?.type || '') || /case|switch_label/.test(node.parent?.parent?.type || '')) {
            const route = CASE_ROUTE.exec(value.trim());
            if (route && route[2]) offers.push({ rule: { id: 'case-route', kind: 'route', from: 'path' }, name: route[2], raw: value, ...(route[1] ? { method: route[1].toLowerCase() } : {}), line });
          }
        }
        continue;
      }
      // Module-level constants: the strings they join (REPO / "a" / "b" is "a/b").
      if (/^(assignment|variable_declarator|const_spec|var_spec|const_item|static_item)$/.test(node.type)) {
        const name = node.childForFieldName('left') || node.childForFieldName('name');
        const value = node.childForFieldName('right') || node.childForFieldName('value');
        if (name && value && NAME_TYPES.has(name.type)) {
          if (!symbolAbove(node)) spans.push({ name: name.text, start: node.startPosition.row + 1, end: node.endPosition.row + 1 });
          const strings: string[] = [];
          collect(value, strings, []);
          const joined = strings.filter(Boolean).join('/').replace(/\/+/g, '/');
          if (joined && joined.length <= MAX_LITERAL) constants.set(name.text, joined);
          // A router made with a prefix: APIRouter(prefix="/x"), Blueprint(url_prefix="/x").
          if (value.type === 'call' || value.type === 'call_expression') {
            const { keywords } = argumentsOf(value.childForFieldName('arguments'));
            const prefix = keywords.get('prefix') || keywords.get('url_prefix');
            if (prefix?.startsWith('/')) routerPrefix.set(name.text, prefix.replace(/\/$/, ''));
          }
        }
      }
      // A server that routes by comparing the request's path: url.pathname === '/msg',
      // path == "/health", req.url.startsWith('/api/deck/'). Only small operands are read,
      // so long string concatenations cost nothing.
      if (/^(binary_expression|comparison_operator)$/.test(node.type) && node.namedChildCount === 2) {
        const [left, right] = node.namedChildren as [Syntax, Syntax];
        const literal = STRING_TYPES.has(right.type) ? right : STRING_TYPES.has(left.type) ? left : undefined;
        const subject = literal === right ? left : right;
        const operator = node.childForFieldName('operator')?.type ?? (literal ? node.text.slice(left.text.length, node.text.length - right.text.length).trim() : '');
        if (literal && literal.text.length < 120 && subject.text.length < 80 && /^(===|==|!==|!=)$/.test(operator)) {
          const value = literalValue(literal.text);
          if (value.startsWith('/') && /[A-Za-z]/.test(value) && /(url|path|pathname|route|uri)\b/i.test(subject.text))
            offers.push({ rule: { id: 'path-compare', kind: 'route', from: 'path' }, name: value, raw: value, line });
        }
      }
      if (/^(call_expression|call|method_invocation)$/.test(node.type) && /^(startsWith|startswith|HasPrefix|starts_with)$/.test(calleeOf(node))) {
        const fn = node.childForFieldName('function') || node.childForFieldName('object');
        const args = node.childForFieldName('arguments')?.namedChildren || [];
        const literal = args.find(arg => STRING_TYPES.has(arg.type) && arg.text.length < 120);
        const subject = fn && fn.text.length < 80 ? fn.text : args.find(arg => !STRING_TYPES.has(arg.type) && arg.text.length < 80)?.text || '';
        const value = literal ? literalValue(literal.text) : '';
        // A prefix needs two fixed segments (/api/deck/), or it would claim a whole API.
        if (value.startsWith('/') && segments(value).length >= 2 && /(url|path|pathname|route|uri)\b/i.test(subject))
          offers.push({ rule: { id: 'path-prefix', kind: 'route', from: 'path' }, name: value.replace(/\/?$/, '/**'), raw: value, line });
      }
      // Go struct fields: cobra.Command{Use: "serve"}.
      if (node.type === 'keyed_element') {
        const [key, value] = node.namedChildren;
        for (const rule of OFFER_RULES) {
          if (!rule.field || (rule.grammars && !rule.grammars.includes(grammar)) || !key || !rule.field.test(key.text)) continue;
          const strings: string[] = [];
          if (value) collect(value, strings, []);
          const name = (strings[0] || '').trim().split(/\s+/)[0] || '';
          if (name && (!rule.shape || rule.shape.test(name))) offers.push({ rule, name, line });
        }
      }
      // Calls, decorators, annotations and attributes that register a name.
      // A call inside a decorator (@app.get("/x")) is read once, as the decorator.
      const isCall = /^(call|call_expression|method_invocation|macro_invocation)$/.test(node.type) && !/^(decorator|annotation)$/.test(node.parent?.type || '');
      const isDecorator = /^(decorator|annotation|marker_annotation|attribute_item)$/.test(node.type);
      if (isCall || isDecorator) {
        let target = node, callee = '';
        if (isDecorator) {
          target = node.namedChildren.find(child => /call|attribute$|^attribute|identifier|scoped/.test(child.type)) || node;
          if (node.type === 'attribute_item') target = node.namedChildren[0] || node;
          callee =
            node.type === 'annotation' || node.type === 'marker_annotation'
              ? lastSegment(node.childForFieldName('name')?.text || '')
              : target.type === 'call' || target.type === 'call_expression'
                ? calleeOf(target)
                : lastSegment((target.namedChildren[0] && target.type === 'attribute' && node.type === 'attribute_item' ? target.namedChildren[0] : target).text);
        } else callee = calleeOf(node);
        if (callee) {
          const argsNode =
            node.type === 'annotation'
              ? node.childForFieldName('arguments')
              : node.type === 'attribute_item'
                ? target.namedChildren.find(child => child.type === 'token_tree') || null
                : (target.childForFieldName('arguments') ?? (target.type === 'call' ? target.namedChildren.find(child => child.type === 'argument_list') : null));
          const args = argumentsOf(argsNode);
          const decorated = isDecorator ? decoratedName(node) : undefined;
          for (const rule of OFFER_RULES) {
            if (!rule.callee || (rule.grammars && !rule.grammars.includes(grammar)) || !rule.callee.test(callee)) continue;
            // A plain call never offers a name from its function (only decorators do).
            const found = offerOf(rule, callee, args, isDecorator ? decorated : undefined);
            if (!found) continue;
            if (found.rule.kind === 'route') {
              // @router.get("/x") with router = APIRouter(prefix="/api").
              const receiver = (target.childForFieldName('function')?.childForFieldName('object')?.text || '').split('.').pop() || '';
              const prefix = routerPrefix.get(receiver);
              if (prefix) found.name = prefix + found.name;
            }
            if (!isDecorator) {
              const handlers = handlersOf(argsNode);
              if (handlers.length) found.handlers = handlers;
            }
            offers.push({ ...found, line });
          }
          // A class-level route prefix: @Controller('x'), @RequestMapping("/api") on a class.
          if (isDecorator && /^(controller|requestmapping|route)$/i.test(callee)) {
            const owner = node.parent?.type === 'modifiers' ? node.parent.parent : node.parent;
            const prefix = args.positional.find(Boolean) || args.keywords.get('value') || args.keywords.get('path') || '';
            if (owner && /class/.test(owner.type) && prefix) prefixes.push({ start: owner.startPosition.row + 1, end: owner.endPosition.row + 1, prefix: '/' + prefix.replace(/^\/|\/$/g, '') });
          }
        }
      }
      for (let i = node.namedChildren.length - 1; i >= 0; i--) work.push(node.namedChildren[i] as Syntax);
    }
  } finally {
    tree.delete?.();
  }
  // A string that IS an offer (the route in @app.get("/x")) is not also a use.
  for (const offer of offers) offered.add(`${offer.line}|${offer.raw ?? offer.name}`);
  const used = mentions.filter(mention => !offered.has(`${mention.line}|${mention.value}`) && !offered.has(`${mention.line}|${mention.value.trim()}`));
  mentions.length = 0;
  mentions.push(...used);
  // Class prefixes apply to the routes declared inside the class.
  for (const offer of offers) {
    if (offer.rule.kind !== 'route') continue;
    const prefix = prefixes.filter(item => offer.line > item.start && offer.line <= item.end).pop();
    if (prefix && !offer.name.startsWith(prefix.prefix)) offer.name = prefix.prefix + (offer.name.startsWith('/') ? offer.name : '/' + offer.name);
  }
  return { offers, mentions, constants, longText, longs, spans, models };
}

// Strings in a file Yamori does not parse: quoted text, plus whole command lines in scripts.
function regexFacts(text: string, script: boolean) {
  const mentions: { value: string; line: number; group: string[]; names: string[]; place: Mention['place'] }[] = [];
  const lines = text.split('\n');
  lines.forEach((raw, index) => {
    const line = raw.replace(/(^|\s)#.*$/, '');
    const quoted = [...line.matchAll(/"([^"\n]{1,300})"|'([^'\n]{1,300})'/g)].map(match => match[1] ?? match[2] ?? '');
    const words = script ? line.replace(/["']/g, ' ').split(/[\s;&|()=]+/).filter(word => word && word.length <= MAX_LITERAL) : [];
    const group = [...new Set([...quoted, ...words])];
    for (const value of group) mentions.push({ value, line: index + 1, group, names: [], place: 'call' as const });
  });
  return { offers: [] as Found[], mentions, constants: new Map<string, string>(), longText: 0, longs: [] as { start: number; end: number; keys: string[] }[], spans: [] as { name: string; start: number; end: number }[], models: [] as { value: string; line: number; keys: string[] }[] };
}

// ---- Config files (YAML, TOML, JSON): every scalar, with its block ------------------

type Scalar = { value: string; line: number; path: string[] };
export function configScalars(file: string, text: string): Scalar[] {
  const ext = posix.extname(file).toLowerCase();
  const out: Scalar[] = [];
  if (ext === '.json') {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return out;
    }
    // Values appear in file order, so each search starts where the last one ended.
    let cursor = 0, line = 1;
    const lineOf = (needle: string) => {
      const index = text.indexOf(JSON.stringify(needle), cursor);
      if (index < 0) return line;
      for (let i = cursor; i < index; i++) if (text.charCodeAt(i) === 10) line++;
      cursor = index;
      return line;
    };
    const walk = (value: unknown, trail: string[]) => {
      if (out.length > 4000) return;
      if (typeof value === 'string') out.push({ value, line: lineOf(value), path: trail });
      else if (Array.isArray(value)) value.forEach(item => walk(item, trail));
      else if (value && typeof value === 'object')
        for (const [key, item] of Object.entries(value)) {
          out.push({ value: key, line: lineOf(key), path: trail });
          walk(item, [...trail, key]);
        }
    };
    walk(data, []);
    return out;
  }
  const lines = text.split('\n');
  const strip = (value: string) => value.trim().replace(/^['"]|['"]$/g, '');
  const listValues = (value: string) =>
    value
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map(strip)
      .filter(Boolean);
  if (ext === '.toml') {
    let table: string[] = [];
    lines.forEach((raw, index) => {
      const line = raw.replace(/\s+#.*$/, '').trim();
      const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
      if (header) {
        table = (header[1] || '').split('.').map(strip);
        return;
      }
      const pair = /^([\w."'-]+)\s*=\s*(.+)$/.exec(line);
      if (!pair) return;
      const key = strip(pair[1] || ''), value = (pair[2] || '').trim();
      out.push({ value: key, line: index + 1, path: table });
      if (value.startsWith('{')) {
        for (const inner of value.replace(/^\{|\}$/g, '').split(',')) {
          const [k, v] = inner.split('=').map(strip);
          if (k) out.push({ value: k, line: index + 1, path: [...table, key] });
          if (v) out.push({ value: v, line: index + 1, path: [...table, key, k || ''] });
        }
      } else for (const item of value.startsWith('[') ? listValues(value) : [strip(value)]) out.push({ value: item, line: index + 1, path: [...table, key] });
    });
    return out;
  }
  // YAML, read by indentation: enough to know which block each value belongs to.
  const stack: { indent: number; key: string }[] = [];
  lines.forEach((raw, index) => {
    if (!raw.trim() || /^\s*#/.test(raw)) return;
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && (stack[stack.length - 1] as { indent: number }).indent >= indent) stack.pop();
    let line = raw.trim().replace(/\s+#.*$/, '');
    const trail = stack.map(item => item.key);
    if (line.startsWith('- ')) line = line.slice(2).trim();
    const pair = /^([^:{}[\]]+?):(\s+(.*))?$/.exec(line);
    if (pair) {
      const key = strip(pair[1] || ''), value = (pair[3] || '').trim();
      out.push({ value: key, line: index + 1, path: trail });
      if (!value || value === '|' || value === '>') stack.push({ indent, key });
      else for (const item of value.startsWith('[') ? listValues(value) : [strip(value)]) out.push({ value: item, line: index + 1, path: [...trail, key] });
    } else for (const item of line.startsWith('[') ? listValues(line) : [strip(line)]) if (item) out.push({ value: item, line: index + 1, path: trail });
  });
  return out;
}

// ---- Manifests: entry scripts, package scripts, local packages, services -------------

type Entry = { kind: 'entry' | 'script' | 'package' | 'service'; name: string; dir: string; file: string; line: number; target?: string; symbol?: string; command?: string };
function manifestEntries(file: string, text: string, exists: (rel: string) => boolean, isDir: (rel: string) => boolean): Entry[] {
  const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
  const base = posix.basename(file);
  const at = (needle: string) => Math.max(1, text.slice(0, Math.max(0, text.indexOf(needle))).split('\n').length);
  const inDir = (rel: string) => posix.normalize(dir ? `${dir}/${rel}` : rel).replace(/^\.\//, '');
  const codeIn = (command: string) => {
    for (const word of command.split(/\s+/)) {
      const clean = word.replace(/^['"]|['"]$/g, '');
      if (CODE_EXT.test(clean) && exists(inDir(clean))) return inDir(clean);
    }
    return undefined;
  };
  const out: Entry[] = [];
  if (base === 'package.json') {
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(text);
    } catch {
      return out;
    }
    const name = typeof pkg.name === 'string' ? pkg.name : '';
    if (name) out.push({ kind: 'package', name, dir, file, line: at('"name"') });
    const bin = pkg.bin;
    if (typeof bin === 'string' && name) out.push({ kind: 'entry', name: name.replace(/^@[^/]+\//, ''), dir, file, line: at('"bin"'), target: inDir(bin) });
    else if (bin && typeof bin === 'object')
      for (const [key, value] of Object.entries(bin as Record<string, string>)) out.push({ kind: 'entry', name: key, dir, file, line: at(`"${key}"`), target: inDir(String(value)) });
    for (const [key, value] of Object.entries((pkg.scripts as Record<string, string>) || {})) {
      const target = codeIn(String(value));
      out.push({ kind: 'script', name: key, dir, file, line: at(`"${key}"`), command: String(value), ...(target ? { target } : {}) });
    }
  } else if (base === 'pyproject.toml' || base === 'Cargo.toml') {
    const scalars = configScalars(file, text);
    for (const scalar of scalars) {
      const table = scalar.path.join('.');
      if ((table === 'project' || table === 'package' || table === 'tool.poetry') && scalar.value === 'name') {
        const value = scalars.find(other => other.line === scalar.line && other.value !== 'name');
        if (value) out.push({ kind: 'package', name: value.value, dir, file, line: scalar.line });
      }
      // [project.scripts] tool = "src.cli:main"
      if (/^(project\.scripts|tool\.poetry\.scripts|project\.gui-scripts)$/.test(table)) {
        const value = scalars.find(other => other.line === scalar.line && other !== scalar);
        if (!value || value === scalar) continue;
        const [module, symbol] = value.value.split(':');
        const stem = (module || '').replace(/\./g, '/');
        const target = [`${stem}.py`, `src/${stem}.py`, `${stem}/__init__.py`, `${stem}/__main__.py`].map(inDir).find(exists);
        out.push({ kind: 'entry', name: scalar.value, dir, file, line: scalar.line, ...(target ? { target } : {}), ...(symbol ? { symbol } : {}) });
      }
      // [[bin]] name = "x", path = "src/x.rs"
      if (table === 'bin' && scalar.value === 'name') {
        const value = scalars.find(other => other.line === scalar.line && other !== scalar);
        if (value) out.push({ kind: 'entry', name: value.value, dir, file, line: scalar.line });
      }
    }
    if (base === 'Cargo.toml' && exists(inDir('src/main.rs'))) {
      const pkg = out.find(entry => entry.kind === 'package');
      if (pkg) out.push({ kind: 'entry', name: pkg.name, dir, file, line: pkg.line, target: inDir('src/main.rs'), symbol: 'main' });
    }
  } else if (base === 'Procfile') {
    text.split('\n').forEach((line, index) => {
      const match = /^([\w-]+):\s*(.+)$/.exec(line.trim());
      if (match?.[1] && match[2]) {
        const target = codeIn(match[2]);
        out.push({ kind: 'entry', name: match[1], dir, file, line: index + 1, command: match[2], ...(target ? { target } : {}) });
      }
    });
  } else if (/^(Makefile|GNUmakefile|justfile|Justfile)$/.test(base) || file.endsWith('.mk')) {
    text.split('\n').forEach((line, index) => {
      const match = /^([A-Za-z][\w.-]*)\s*:(?!=)/.exec(line);
      if (match?.[1] && !match[1].startsWith('.')) out.push({ kind: 'script', name: match[1], dir, file, line: index + 1 });
    });
  } else if (COMPOSE_FILE.test(file)) {
    const scalars = configScalars(file, text);
    for (const scalar of scalars) {
      if (scalar.path.length !== 1 || scalar.path[0] !== 'services') continue;
      const own = scalars.filter(other => other.path[1] === scalar.value && other.path[0] === 'services');
      const context = own.find(other => other.path[2] === 'build' || other.path[2] === 'context' || (other.path.length === 2 && isDir(inDir(other.value))));
      const target = context && isDir(inDir(context.value)) ? inDir(context.value) : undefined;
      out.push({ kind: 'service', name: scalar.value, dir: target ?? dir, file, line: scalar.line });
    }
  }
  // Go: a binary is a folder under cmd/ with a main.go.
  if (/(^|\/)cmd\/[^/]+\/main\.go$/.test(file)) out.push({ kind: 'entry', name: posix.basename(posix.dirname(file)), dir: posix.dirname(file), file, line: 1, target: file, symbol: 'main' });
  return out;
}

// ---- Putting it together -------------------------------------------------------------

export type WiringInput = {
  root: string;
  graph: Graph;
  parts: Part[];
  readText?: (file: string) => string | undefined | Promise<string | undefined>;
  listFiles?: () => string[];
  indexer?: InstanceType<typeof project.Indexer>;
  exclude?: string[];
  // Filled with how long each step took, in ms, when given.
  timings?: Record<string, number>;
  // Each file's own results from the run before, by its text: an edit redoes only what it changed.
  memo?: WiringMemo;
  // Works out many files' entries on other threads (facts-pool.ts), for a first read or a large
  // checkout; undefined back means it could not, and the read does them itself.
  pool?: { compute(items: { file: string; text: string }[]): Promise<Map<string, FileEntry> | undefined> };
};
// What one file gave, kept by a hash of its text between runs (the caller keeps one per project).
// text: the file's text the entry was made from, so the same text is known without hashing it.
// lists: what depends on the project's file list alone (files a path pattern names), kept while
// the list is the same.
export type WiringMemo = {
  files: Map<string, { hash: string; text?: string; facts?: unknown; access?: unknown; logic?: unknown; tests?: Record<string, boolean> }>;
  lists?: { key: string; matched: Map<string, string[]>; globbed: Map<string, string[]>; paths: Map<string, string | undefined> };
  // Paths traced into prompts, worked out to files (folders.ts), with the files and names it took.
  told?: { key: string; read: [string, string][]; names: [string, string][]; results: [string, Resolved][] };
  // Per-file results kept on disk by text (file-shards.ts): read when a file's text is new to the
  // memo (a map opened again), written when worked out fresh.
  shards?: FileShards;
  // Config files' values by file, with the text they were read from.
  configs?: Map<string, { text: string; scalars: Scalar[] }>;
  // Each AI call's trace with what it looked up (lineage.ts lineages).
  lineage?: LineageMemo;
  // Each file's AI calls by round of the wrapper search, with the files and lookups they read
  // (findSites): kept while what is shared (model settings, prompts kept as code, helpers) is the same.
  sites?: Map<number, { env: string; files: Map<string, { read: [string, string][]; asked: [string, string][]; sites: AiSite[] }> }>;
};
export const newWiringMemo = (): WiringMemo => ({ files: new Map() });
const textHash = (text: string) => crypto.createHash('sha1').update(text).digest('base64');

const segments = (value: string) => value.split('/').filter(Boolean);
// /api/topics/{id}, /api/topics/:id and /api/topics/* are the same route shape.
const routeShape = (value: string) =>
  segments(value.replace(/^[a-z]+:\/\/[^/]*/i, '').replace(/[?#].*$/, '')).map(part => (part === '**' ? '**' : /^(\{.*\}|:.+|<.*>|\*|\[.*\])$/.test(part) || part.includes('*') ? '*' : part));
// A route made only of placeholders (a catch-all) matches everything, so it links nothing.
const literalSegments = (shape: string[]) => shape.filter(part => part !== '*').length;
// A client path (with * for interpolations, which may span several segments) against
// a route's shape (where * is exactly one segment).
// A leading * is the server's origin (${base}/api/x); any other * fills one or more of the
// route's placeholders, never its literal segments. A route ending in ** (a path prefix)
// takes any rest.
function routeMatches(given: string[], route: string[]): boolean {
  const client = given[0] === '*' ? given.slice(1) : given;
  if (!literalSegments(route) || !client.some(part => part !== '*' && route.includes(part))) return false;
  const memo = new Map<number, boolean>();
  const go = (i: number, j: number): boolean => {
    const key = i * 1000 + j;
    if (memo.has(key)) return memo.get(key) as boolean;
    const result = step(i, j);
    memo.set(key, result);
    return result;
  };
  const step = (i: number, j: number): boolean => {
    if (route[j] === '**') return true;
    if (i === client.length) return j === route.length;
    if (client[i] === '*') {
      for (let k = j + 1; k <= route.length && (route[k - 1] === '*' || route[k - 1] === '**'); k++) if (go(i + 1, k)) return true;
      return false;
    }
    if (j === route.length) return false;
    return (client[i] === route[j] || route[j] === '*') && go(i + 1, j + 1);
  };
  return client.length > 0 && go(0, 0);
}
// A URL path a client asks for: /x, ${base}/x or http://localhost/x, never a file name
// and never another company's API (a host with a domain name).
const LOCAL_HOST = /^[a-z]+:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\*|[\w-]+)(:[\d*]+)?\//i;
const looksLikePath = (value: string) =>
  (/^\*?\//.test(value) || LOCAL_HOST.test(value)) && !/\s/.test(value) && !/^\*\/\*\//.test(value) && !/\.[a-z0-9]{1,5}$/i.test(value.replace(/[?#].*$/, '')) && segments(value).length > 0;

const FILE_LOGIC = /^(python|javascript|tsx|typescript)$/;
// What the wiring works out from one file's text alone, as the read below does it: its code facts
// (with its logic from the same parse, for the languages the logic reads), and the files it reads
// and writes. The same function runs on a worker thread (facts-worker.ts), so either gives the same.
export type FileEntry = { facts: Awaited<ReturnType<typeof codeFacts>>; access?: ReturnType<typeof fileAccess>; logic?: ReturnType<typeof fileLogic> };
export async function fileEntry(indexer: InstanceType<typeof project.Indexer>, file: string, text: string, want: { logic: boolean; access: boolean } = { logic: true, access: true }): Promise<FileEntry> {
  const grammar = grammarOf(file) as string;
  let logic: ReturnType<typeof fileLogic> | undefined;
  const also = want.logic && FILE_LOGIC.test(grammar) ? (root: Syntax) => { logic = fileLogic(root as never, file, true); } : undefined;
  let facts: FileEntry['facts'];
  try {
    facts = await codeFacts(indexer, grammar, text, also);
  } catch {
    facts = regexFacts(text, false);
  }
  let access: FileEntry['access'] | undefined;
  if (want.access && text.length <= MAX_ACCESS_SCAN) {
    try {
      access = fileAccess(text, { lang: grammar, every: true }) || [];
    } catch {
      // Data files are extra evidence only.
    }
  }
  return { facts, ...(access ? { access } : {}), ...(logic ? { logic } : {}) };
}

export async function computeWiring(input: WiringInput): Promise<Wiring> {
  const { root, graph, parts } = input;
  const indexer = input.indexer ?? new project.Indexer();
  const all = (input.listFiles ? input.listFiles() : []).filter(file => !TOOLING_FILES.test(file));
  const known = new Set([...all, ...Object.keys(graph.files)]);
  const dirs = new Set<string>();
  for (const file of known) for (let dir = posix.dirname(file); dir && dir !== '.'; dir = posix.dirname(dir)) dirs.add(dir);
  const exists = (rel: string) => known.has(rel);
  const isDir = (rel: string) => dirs.has(rel.replace(/\/$/, ''));
  // Without a memo from the caller, one for this read alone. What depends on the project's file
  // list alone is kept while the list is the same.
  const runMemo = input.memo ?? newWiringMemo();
  const listKey = textHash(`${all.join('\n')}\u0000${Object.keys(graph.files).join('\n')}`);
  if (runMemo.lists?.key !== listKey) runMemo.lists = { key: listKey, matched: new Map(), globbed: new Map(), paths: new Map() };
  const lists = runMemo.lists;
  // Imports by the file that imports and by the file imported, in the graph's order.
  type Edge = NonNullable<typeof graph.edges>[number];
  const edgesFrom = new Map<string, Edge[]>(), edgesTo = new Map<string, Edge[]>(), linkedPairs = new Set<string>();
  for (const edge of graph.edges || []) {
    (edgesFrom.get(edge.from) ?? edgesFrom.set(edge.from, []).get(edge.from))?.push(edge);
    (edgesTo.get(edge.to) ?? edgesTo.set(edge.to, []).get(edge.to))?.push(edge);
    linkedPairs.add(`${edge.from}\u0000${edge.to}`);
  }
  const importEdges = (file: string): Edge[] => {
    asking('edges', file);
    return edgesFrom.get(file) || [];
  };
  const importerEdges = (file: string): Edge[] => edgesTo.get(file) || [];
  const importsFile = (from: string, to: string) => linkedPairs.has(`${from}\u0000${to}`);
  const read = async (file: string) => {
    try {
      const text = input.readText ? await input.readText(file) : fs.readFileSync(path.join(root, file), 'utf8');
      return typeof text === 'string' && text.length <= MAX_TEXT ? text : undefined;
    } catch {
      return undefined;
    }
  };

  // Which part a file or folder belongs to. A file a part's own map reaches is that part's;
  // otherwise the part whose folder holds it, or the only part below its folder.
  const sortedParts = [...parts].filter(part => part.folder !== undefined).sort((a, b) => b.folder.length - a.folder.length);
  const reached = new Map<string, Set<string>>();
  for (const part of parts) for (const file of part.files || []) (reached.get(file) ?? reached.set(file, new Set()).get(file))?.add(part.id);
  const inFolder = (file: string, folder: string) => (!folder || folder === '(root)' ? !file.includes('/') : file === folder || file.startsWith(folder + '/'));
  const ownerOfDir = (dir: string): string | undefined => {
    const holder = sortedParts.find(part => part.folder && part.folder !== '(root)' && inFolder(dir, part.folder));
    if (holder) return holder.id;
    const below = sortedParts.filter(part => part.folder && (dir === '' || part.folder.startsWith(dir + '/')));
    return below.length === 1 ? below[0]?.id : undefined;
  };
  // A part's folder that two or more other parts import from is shared code (a common
  // library); its files belong to no part unless the part's own map reaches them.
  const sharedFolders = new Set<string>();
  for (const part of sortedParts) {
    if (!part.folder || part.folder === '(root)') continue;
    const users = new Set<string>();
    for (const edge of graph.edges || []) {
      if (!inFolder(edge.to, part.folder) || inFolder(edge.from, part.folder)) continue;
      const user = sortedParts.find(other => other.id !== part.id && inFolder(edge.from, other.folder));
      if (user) users.add(user.id);
    }
    if (users.size >= 2) sharedFolders.add(part.folder);
  }
  // Once per file: the parts are fixed for the whole read.
  const owners = new Map<string, string | undefined>();
  const ownerOf = (file: string): string | undefined => {
    asking('owner', file);
    if (owners.has(file)) return owners.get(file);
    const owner = ((): string | undefined => {
      const reach = reached.get(file);
      if (reach?.size === 1) return [...reach][0];
      const holder = sortedParts.find(part => inFolder(file, part.folder));
      if (holder) return sharedFolders.has(holder.folder) ? undefined : holder.id;
      return ownerOfDir(posix.dirname(file) === '.' ? '' : posix.dirname(file));
    })();
    owners.set(file, owner);
    return owner;
  };
  // A file's functions, methods and classes with their lines, listed once per file.
  const spansOf = new Map<string, { name: string; start: number; end: number }[]>();
  const symbolAt = (file: string, line: number) => {
    touch(file);
    let spans = spansOf.get(file);
    if (!spans) {
      spans = (graph.files[file]?.defs || []).filter(def => /function|method|class/.test(def.kind)).map(def => ({ name: def.name, start: def.start ?? def.line, end: def.end ?? def.line }));
      spansOf.set(file, spans);
    }
    let best: { name: string; size: number } | undefined;
    for (const span of spans) {
      if (line < span.start || line > span.end) continue;
      if (!best || span.end - span.start < best.size) best = { name: span.name, size: span.end - span.start };
    }
    return best?.name;
  };
  const site = (file: string, line: number): Site => {
    const symbol = symbolAt(file, line), part = ownerOf(file);
    return { file, line, ...(symbol ? { symbol } : {}), ...(part ? { part } : {}) };
  };
  // Every path by each of its tails (a/b/c is found as b/c and c/…), for names like
  // "brand/style.md" that leave out the folders above.
  const byTail = new Map<string, string[]>();
  for (const item of [...dirs, ...known]) {
    const parts = item.split('/');
    for (let i = 1; i < parts.length; i++) {
      const tail = parts.slice(i).join('/');
      if (!tail.includes('/')) continue;
      const list = byTail.get(tail) ?? byTail.set(tail, []).get(tail) ?? [];
      if (list.length < 3) list.push(item);
    }
  }
  // A string as a folder or file in this project, seen from the file it is in: kept while the
  // project's files are the same (it depends on nothing else).
  const resolved = lists.paths;
  const resolvePath = (value: string, from: string): string | undefined => {
    const here = posix.dirname(from) === '.' ? '' : posix.dirname(from);
    const memo = here + '\u0000' + value;
    if (resolved.has(memo)) return resolved.get(memo);
    const clean = value.trim().replace(/^\.\//, '').replace(/\/+$/, '').replace(/^\*\//, '');
    let found: string | undefined;
    if (clean && clean.length >= 3 && !clean.includes('*') && !/\s/.test(clean) && !/^[a-z]+:\/\//i.test(clean)) {
      for (const candidate of [clean, here ? posix.normalize(`${here}/${clean}`) : clean]) if (!found && (exists(candidate) || isDir(candidate))) found = candidate;
      if (!found && clean.includes('/')) {
        const hits = byTail.get(clean) || [];
        if (hits.length === 1) found = hits[0];
      }
    }
    resolved.set(memo, found);
    return found;
  };
  const partOfPath = (rel: string) => (isDir(rel) ? ownerOfDir(rel) : ownerOf(rel));

  // Where a registration's work is done: the handler function it names, the one most like the
  // offered name (make_report → makeReportTool), in this file or one it imports.
  const nameWords = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const handlerSite = (file: string, found: Found): Site | undefined => {
    if (!found.handlers?.length) return undefined;
    const wanted = new Set(nameWords(found.name));
    const ranked = found.handlers.map(name => ({ name, score: nameWords(name).filter(word => wanted.has(word)).length })).sort((a, b) => b.score - a.score);
    const pick = ranked[0]?.score ? ranked[0] : found.handlers.length === 1 ? ranked[0] : undefined;
    if (!pick) return undefined;
    const files = [file, ...importEdges(file).map(edge => edge.to)];
    for (const candidate of files) {
      const def = (graph.files[candidate]?.defs || []).find(item => item.name === pick.name && /function|method/.test(item.kind));
      if (def) return site(candidate, def.start ?? def.line);
    }
    // Re-exported through an index: the one function of that name in the same part.
    const owner = ownerOf(file);
    const same = Object.entries(graph.files).flatMap(([candidate, record]) => (record.defs || []).filter(item => item.name === pick.name && /function|method/.test(item.kind)).map(def => ({ candidate, def }))).filter(({ candidate }) => ownerOf(candidate) === owner);
    return same.length === 1 && same[0] ? site(same[0].candidate, same[0].def.start ?? same[0].def.line) : undefined;
  };

  // How long each step took, when asked (scripts that measure; nothing else reads it).
  const clock = input.timings ? (() => { let at = performance.now(); return (name: string) => { const now = performance.now(); (input.timings as Record<string, number>)[name] = Math.round(now - at); at = now; }; })() : () => {};
  // 1. Facts per file.
  const codeFiles = Object.keys(graph.files).filter(file => !graph.files[file]?.test && !graph.files[file]?.contextFile && grammarOf(file));
  const { configFiles, scriptFiles, manifestFiles, assetFiles } = selectFiles(all);
  const offers: Offer[] = [];
  const mentions: Mention[] = [];
  const constants = new Map<string, Constant[]>();
  const fileConstants = new Map<string, Map<string, string>>();
  const constantSpans = new Map<string, { name: string; start: number; end: number }[]>();
  const codeModels: { file: string; value: string; line: number; keys: string[] }[] = [];
  const texts = new Map<string, string>();
  // Each file's lines, split once: functions' bodies are cut from them many times.
  const lineCache = new Map<string, string[]>();
  // While one file's AI calls are worked out (findSites): the files whose text it reads, and the
  // lookups it makes into what is shared, so the result can be kept for the next read.
  let reading: { files: Set<string>; asked: Set<string> } | undefined;
  const touch = (file: string) => reading?.files.add(file);
  const asking = (kind: string, key: string) => reading?.asked.add(`${kind}\u0000${key}`);
  const linesIn = (file: string) => {
    touch(file);
    return lineCache.get(file) ?? (lineCache.set(file, (texts.get(file) || '').split('\n')).get(file) as string[]);
  };
  const accesses = new Map<string, { mode: 'read' | 'write'; pattern: string; line: number }[]>();
  const literalSpans = new Map<string, number>();
  const longsOf = new Map<string, { start: number; end: number; keys: string[] }[]>();
  // The memo's entry for a file as it is now: the one before when its text is the same (the very
  // text, or failing that the same hash). With the run's own memo, what one step works out from a
  // file's text the next one finds (a file parsed once for its facts and its logic).
  type MemoEntry = WiringMemo['files'] extends Map<string, infer Entry> ? Entry : never;
  // Entries made in this read and not found on disk: written there once the read is done.
  const madeNow = new Map<string, MemoEntry>();
  const memoFor = (file: string, text: string): MemoEntry => {
    const kept = runMemo.files.get(file);
    if (kept && kept.text === text) return kept;
    const hash = textHash(text);
    if (kept?.hash === hash) {
      kept.text = text;
      return kept;
    }
    const fresh: MemoEntry = { hash, text };
    const stored = runMemo.shards?.get(hash, file);
    if (stored && 'facts' in stored) Object.assign(fresh, { facts: stored.facts, access: stored.access, logic: stored.logic });
    else madeNow.set(file, fresh);
    runMemo.files.set(file, fresh);
    return fresh;
  };
  const LOGIC_GRAMMARS = /^(python|javascript|tsx|typescript)$/;
  // A test on a file's whole text, kept with the file's entry while its text is the same.
  const tested = (file: string, text: string, name: string, test: () => boolean): boolean => {
    const entry = runMemo.files.get(file);
    if (!entry || entry.text !== text) return test();
    const tests = (entry.tests ??= {});
    tests[name] ??= test();
    return tests[name];
  };
  // Many files with nothing kept for their text (a first read, a checkout): worked out on other
  // threads at once, when there are threads to do it.
  if (input.pool) {
    const missing: { file: string; text: string }[] = [];
    for (const file of codeFiles) {
      await pause();
      const text = await read(file);
      if (text && !memoFor(file, text).facts) missing.push({ file, text });
    }
    if (missing.length >= POOL_FROM) {
      const made = await input.pool.compute(missing);
      for (const { file, text } of missing) {
        const entry = made?.get(file);
        if (!entry) continue;
        const memo = memoFor(file, text);
        memo.facts = entry.facts;
        if (entry.logic) memo.logic = entry.logic;
        if (entry.access) memo.access = entry.access;
      }
    }
  }
  for (const file of codeFiles) {
    await pause();
    const text = await read(file);
    if (!text) continue;
    const grammar = grammarOf(file) as string;
    const memo = memoFor(file, text);
    let facts = memo?.facts as Awaited<ReturnType<typeof codeFacts>> | undefined;
    if (!facts) {
      // The file's logic from the same parse, when the logic will want it.
      const made = await fileEntry(indexer, file, text, { logic: !memo.logic, access: memo.access === undefined });
      facts = made.facts;
      memo.facts = facts;
      if (made.logic) memo.logic = made.logic;
      if (made.access) memo.access = made.access;
    }
    for (const found of facts.offers) {
      const kind = found.rule.kind;
      offers.push({ kind, name: found.name, site: handlerSite(file, found) ?? site(file, found.line), rule: found.rule.id, ...(found.method ? { method: found.method } : {}) });
    }
    for (const mention of facts.mentions) mentions.push({ value: mention.value, site: site(file, mention.line), group: mention.group, names: mention.names, source: 'code', place: mention.place });
    fileConstants.set(file, facts.constants);
    if (facts.spans.length) constantSpans.set(file, facts.spans);
    for (const model of facts.models || []) codeModels.push({ file, ...model });
    texts.set(file, text);
    for (const [name, value] of facts.constants) (constants.get(name) ?? constants.set(name, []).get(name))?.push({ file, value });
    // Read or write, from datafiles' scanner (skipped on huge files: their strings are
    // still matched above, only the mode is unknown).
    if (text.length <= MAX_ACCESS_SCAN)
    try {
      const found = (memo?.access as ReturnType<typeof fileAccess> | undefined) ?? (fileAccess(text, { lang: grammar, every: true }) || []);
      if (memo) memo.access = found;
      accesses.set(file, found);
    } catch {
      /* Data files are extra evidence only. */
    }
    // How much of the file is long text in strings (prompts written as code).
    if (facts.longText >= (/prompt/i.test(file) ? 200 : 300)) literalSpans.set(file, facts.longText / text.length);
    if (facts.longs?.length) longsOf.set(file, facts.longs);
  }
  for (const file of scriptFiles) {
    const text = await read(file);
    if (!text) continue;
    for (const mention of regexFacts(text, true).mentions) mentions.push({ value: mention.value, site: site(file, mention.line), group: mention.group, names: [], source: 'script', place: 'call' });
  }
  const scalarsOf = new Map<string, Scalar[]>();
  for (const file of configFiles) {
    const text = await read(file);
    if (!text || text.length > MAX_CONFIG) continue;
    const configs = (runMemo.configs ??= new Map());
    const keptConfig = configs.get(file);
    const scalars = keptConfig && keptConfig.text === text ? keptConfig.scalars : configScalars(file, text);
    configs.set(file, { text, scalars });
    scalarsOf.set(file, scalars);
    // Its block: the scalars under the same parent key (a server's command and args).
    const parentOf = (scalar: Scalar) => scalar.path.slice(0, Math.max(1, scalar.path.length - 1)).join('\u0000');
    const blocks = new Map<string, string[]>();
    for (const scalar of scalars) {
      const list = blocks.get(parentOf(scalar)) ?? blocks.set(parentOf(scalar), []).get(parentOf(scalar)) ?? [];
      if (list.length < MAX_GROUP) list.push(scalar.value);
    }
    for (const scalar of scalars) {
      if (scalar.value.length > MAX_LITERAL || scalar.value.length < 2) continue;
      mentions.push({ value: scalar.value, site: site(file, scalar.line), group: blocks.get(parentOf(scalar)) || [], names: [], source: 'config', place: 'call' });
    }
  }
  const entries: Entry[] = [];
  for (const file of manifestFiles) {
    const text = file.endsWith('main.go') ? '' : await read(file);
    if (text === undefined) continue;
    for (const entry of manifestEntries(file, text, exists, isDir)) {
      entries.push(entry);
      const target = entry.target ? site(entry.target, entry.symbol ? (graph.files[entry.target]?.defs || []).find(def => def.name === entry.symbol)?.line || 1 : 1) : undefined;
      const at = target ?? site(entry.file, entry.line);
      if (entry.symbol && target && !target.symbol) target.symbol = entry.symbol;
      const part = entry.kind === 'service' ? ownerOfDir(entry.dir) : (target?.part ?? ownerOfDir(entry.dir) ?? ownerOf(entry.file));
      offers.push({ kind: entry.kind, name: entry.name, site: { ...at, ...(part ? { part } : {}) }, rule: posix.basename(entry.file), dir: entry.dir });
    }
  }
  // Files gone since: their entries go too.
  if (input.memo) { const now = new Set(codeFiles); for (const file of input.memo.files.keys()) if (!now.has(file)) input.memo.files.delete(file); }
  if (runMemo.configs) { const now = new Set(configFiles); for (const file of runMemo.configs.keys()) if (!now.has(file)) runMemo.configs.delete(file); }
  clock('facts');
  // 2. Names that stand for a part: config blocks that point into its folder (a server
  //    named "critic" whose args name the critic's folder), and constants holding a path.
  const aliases = new Map<string, Set<string>>();
  for (const [file, scalars] of scalarsOf) {
    const owners = new Map<string, Set<string>>();
    for (const scalar of scalars) {
      const rel = /[/.]/.test(scalar.value) || isDir(scalar.value) ? resolvePath(scalar.value, file) : undefined;
      const owner = rel && partOfPath(rel);
      if (!owner) continue;
      for (const key of new Set(scalar.path)) if (key.length >= 2) (owners.get(key) ?? owners.set(key, new Set()).get(key))?.add(owner);
    }
    for (const [key, ids] of owners) if (ids.size === 1) for (const id of ids) (aliases.get(key) ?? aliases.set(key, new Set()).get(key))?.add(id);
  }
  const constantParts = (name: string, file: string): string[] => {
    const own = fileConstants.get(file)?.get(name);
    const values = own ? [own] : (constants.get(name) || []).map(item => item.value);
    return [...new Set(values.map(value => resolvePath(value, file)).filter((rel): rel is string => !!rel).map(partOfPath).filter((id): id is string => !!id))];
  };
  // The parts a mention's surroundings point to: folders, paths, server names, constants.
  const contextParts = (mention: Mention): Set<string> => {
    const found = new Set<string>();
    for (const value of mention.group) {
      if (value === mention.value) continue;
      const rel = resolvePath(value, mention.site.file);
      const owner = rel && partOfPath(rel);
      if (owner) found.add(owner);
      for (const id of aliases.get(value) || []) found.add(id);
    }
    for (const name of mention.names) for (const id of constantParts(name, mention.site.file)) found.add(id);
    return found;
  };
  const fileContext = new Map<string, Set<string>>();
  const contextOfFile = (file: string) => {
    if (!fileContext.has(file)) {
      const found = new Set<string>();
      for (const [, value] of fileConstants.get(file) || []) {
        const rel = resolvePath(value, file);
        const owner = rel && partOfPath(rel);
        if (owner) found.add(owner);
        for (const id of aliases.get(value) || []) found.add(id);
      }
      fileContext.set(file, found);
    }
    return fileContext.get(file) as Set<string>;
  };
  // Files a manifest names as something to run.
  const entryTargets = new Set(offers.filter(offer => offer.kind === 'entry' || offer.kind === 'script').map(offer => offer.site.file));

  // 3. Uses: each mention against the offers of other parts.
  const byName = new Map<string, Offer[]>();
  for (const offer of offers) if (offer.kind !== 'route' && offer.kind !== 'package') (byName.get(offer.name) ?? byName.set(offer.name, []).get(offer.name))?.push(offer);
  const routes = offers.filter(offer => offer.kind === 'route').map(offer => ({ offer, shape: routeShape(offer.name) }));
  const links: WireLink[] = [];
  const seen = new Set<string>();
  const addLink = (kind: WireKind, name: string, from: Site, candidates: Offer[], evidence: string, context: Set<string>) => {
    let pool = candidates.filter(offer => offer.site.part !== from.part || !from.part);
    if (!pool.length) return;
    const partsOf = (list: Offer[]) => new Set(list.map(offer => offer.site.part ?? '?'));
    if (partsOf(pool).size > 1 && context.size) {
      const narrowed = pool.filter(offer => offer.site.part && context.has(offer.site.part));
      if (narrowed.length) pool = narrowed;
    }
    const owners = [...partsOf(pool)];
    const target = pool[0] as Offer;
    const key = `${kind}|${name}|${from.file}|${from.line}|${owners.join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({
      id: crypto.createHash('sha1').update(key).digest('hex').slice(0, 12),
      kind,
      name,
      from,
      to: target.site,
      confidence: owners.length === 1 ? 'exact' : 'ambiguous',
      ...(owners.length > 1 ? { candidates: owners } : {}),
      evidence,
    });
  };
  for (const mention of mentions) {
    const value = mention.value.trim();
    if (!value || value.length < 2) continue;
    const from = mention.site;
    // Routes: a path a client asks for, against every route another part serves.
    if (looksLikePath(value) && mention.source !== 'config') {
      const shape = routeShape(value);
      if (shape.length && shape.some(part => part !== '*')) {
        let hits = routes.filter(route => routeMatches(shape, route.shape));
        // A router mounted under a prefix the client includes: match the route as a suffix.
        if (!hits.length && shape[0] !== '*') hits = routes.filter(route => literalSegments(route.shape) >= 2 && shape.length > route.shape.length && routeMatches(shape.slice(shape.length - route.shape.length), route.shape));
        // A part asking for a path it serves itself talks to its own server.
        if (from.part && hits.some(hit => hit.offer.site.part === from.part)) hits = [];
        if (hits.length) {
          const name = `${(hits[0]?.offer.method || '').toUpperCase()} ${hits[0]?.offer.name}`.trim();
          addLink('route', hits.length === 1 ? name : value, from, hits.map(hit => hit.offer), `${mention.source} string "${value}"`, contextParts(mention));
        }
      }
    }
    // Names: tools, topics, commands, entry scripts, services.
    const named = byName.get(value) || [];
    if (named.length) {
      const context = contextParts(mention);
      const scripts = named.filter(offer => offer.kind === 'script');
      const plain = named.filter(offer => offer.kind !== 'script' && offer.kind !== 'command');
      // A package script counts only when run with its folder: npm --prefix <dir> run <name>.
      const runScripts = scripts.filter(offer => mention.group.includes('run') && offer.dir !== undefined && mention.group.some(item => resolvePath(item, from.file) === offer.dir || (offer.dir && item.endsWith(offer.dir))) || (offer.site.part && context.has(offer.site.part) && mention.group.includes('run')));
      // A subcommand counts only after its program's own entry name in the same command.
      const position = mention.group.indexOf(value);
      const subcommands = named.filter(offer => offer.kind === 'command' && offer.site.part && mention.group.slice(0, Math.max(0, position)).some(item => (byName.get(item) || []).some(other => (other.kind === 'entry' || other.kind === 'script') && other.site.part === offer.site.part)));
      // A part naming something it offers itself talks about its own (apply_feedback in
      // the server that registers apply_feedback), never another part's.
      if (from.part && named.some(offer => offer.site.part === from.part && offer.kind !== 'command')) continue;
      // Everyday or one-word names need more evidence: a folder, server name or constant
      // pointing at the part in the same call or file.
      const common = COMMON_WORDS.has(value.toLowerCase()) || value.length < 3 || /^[a-z]+$/.test(value);
      // Tool and topic names count when passed to a call or set in config; command names
      // also in a list (a command line built as a list). A dict key or label is not a use.
      const placed = (offer: Offer) => mention.place === 'call' || (mention.place === 'list' && offer.kind !== 'tool' && offer.kind !== 'topic');
      // A program's name where a command starts (first word, or after uv run, npx, exec)
      // is evidence enough on its own.
      const commandPosition = position === 0 || mention.group.slice(0, Math.max(0, position)).some(item => RUNNERS.test(item));
      const evident = (offer: Offer) => !common || (offer.kind === 'entry' && commandPosition && mention.place !== 'other') || (offer.site.part && (context.has(offer.site.part) || contextOfFile(from.file).has(offer.site.part)));
      const usable = [...plain.filter(evident), ...runScripts, ...subcommands].filter(placed);
      if (usable.length) {
        const first = usable[0] as Offer;
        const kind: WireKind = first.kind === 'tool' ? 'tool' : first.kind === 'topic' ? 'topic' : first.kind === 'service' ? 'route' : 'command';
        const ctx = context.size ? context : contextOfFile(from.file);
        addLink(kind, value, from, usable, `${mention.source} string "${value}"`, ctx);
      }
    }
    // A code file of another part named in a command or call: running it.
    if (CODE_EXT.test(value) || /^-m$/.test(mention.group[mention.group.indexOf(value) - 1] || '')) {
      const asModule = /^[\w.]+$/.test(value) && !CODE_EXT.test(value) ? value.replace(/\./g, '/') + '.py' : value;
      let rel = resolvePath(asModule, from.file);
      if (!rel)
        for (const item of mention.group) {
          const base = resolvePath(item, from.file);
          if (base && isDir(base) && exists(posix.join(base, asModule))) rel = posix.join(base, asModule);
        }
      if (rel && exists(rel)) {
        const target = site(rel, 1);
        // Running it needs a runner beside it (node, python -m, uv run, spawn) or a file a
        // manifest declares as an entry; otherwise the path loads it as a library.
        const runs = mention.group.some(item => RUNNERS.test(item)) || mention.names.some(name => RUNNERS.test(name)) || entryTargets.has(rel) || mention.source === 'script';
        if (target.part && target.part !== from.part && !importsFile(from.file, rel))
          addLink(runs ? 'command' : 'import', posix.basename(rel), from, [{ kind: 'entry', name: rel, site: target, rule: 'path' }], `${mention.source} path "${value}"`, new Set());
      }
    }
  }
  // A client that reaches one server exactly for most of its routes reaches it for the
  // routes several servers share too (the same API behind a dev proxy, say).
  for (const link of links) {
    if (link.kind !== 'route' || link.confidence !== 'ambiguous' || !link.from.part) continue;
    const known = new Set(links.filter(other => other.kind === 'route' && other.confidence === 'exact' && other.from.part === link.from.part).map(other => other.to.part));
    const pick = (link.candidates || []).filter(id => known.has(id));
    if (pick.length === 1) {
      const target = routes.find(route => route.offer.site.part === pick[0] && routeMatches(routeShape(link.name), route.shape));
      if (target) link.to = target.offer.site;
      link.confidence = 'exact';
      delete link.candidates;
    }
  }

  // Imports of code that belongs to another part.
  const importPairs = new Set<string>();
  for (const edge of graph.edges || []) {
    const from = ownerOf(edge.from), to = ownerOf(edge.to);
    if (!from || !to || from === to || graph.files[edge.from]?.test) continue;
    const key = `${edge.from}|${edge.to}`;
    if (importPairs.has(key)) continue;
    importPairs.add(key);
    const names = (edge.names || []).slice(0, 3);
    links.push({
      id: crypto.createHash('sha1').update(`import|${key}`).digest('hex').slice(0, 12),
      kind: 'import',
      name: names.join(', ') || posix.basename(edge.to),
      from: site(edge.from, 1),
      to: site(edge.to, 1),
      confidence: 'exact',
      evidence: `imports ${edge.to}`,
    });
  }

  // Imports of local packages a manifest points to by path ([tool.uv.sources] x = { path =
  // "../y" }, npm "file:../y"), which the import graph alone cannot place.
  const pathDeps = new Map<string, string[]>();
  for (const file of manifestFiles) {
    const base = posix.basename(file), dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    const text = base === 'pyproject.toml' || base === 'package.json' ? await read(file) : undefined;
    if (!text) continue;
    const deps: string[] = [];
    if (base === 'pyproject.toml') for (const match of text.matchAll(/path\s*=\s*["']([^"']+)["']/g)) deps.push(posix.normalize(posix.join(dir, match[1] || '')));
    else for (const match of text.matchAll(/"(?:file|link|portal):([^"]+)"/g)) deps.push(posix.normalize(posix.join(dir, match[1] || '')));
    const usable = deps.filter(dep => !dep.startsWith('..') && isDir(dep));
    if (usable.length) pathDeps.set(dir, usable);
  }
  const depsFor = (file: string) => {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      const key = dir === '.' ? '' : dir;
      if (pathDeps.has(key)) return pathDeps.get(key) as string[];
      if (!key) return [];
    }
  };
  type ImportRecord = { spec: string; line: number };
  for (const [file, record] of Object.entries(graph.files) as [string, { imports?: ImportRecord[]; test?: boolean }][]) {
    if (record.test || !record.imports?.length || !file.endsWith('.py')) continue;
    const deps = depsFor(file);
    if (!deps.length) continue;
    const from = ownerOf(file);
    for (const item of record.imports) {
      const stem = item.spec.replace(/\./g, '/');
      if (!stem || item.spec.startsWith('.')) continue;
      for (const dep of deps) {
        const target = [`${dep}/${stem}.py`, `${dep}/${stem}/__init__.py`, `${dep}/src/${stem}.py`, `${dep}/src/${stem}/__init__.py`].find(exists);
        const to = target && ownerOf(target);
        if (!target || !to || to === from || importsFile(file, target)) continue;
        const key = `${file}|${target}`;
        if (importPairs.has(key)) continue;
        importPairs.add(key);
        links.push({ id: crypto.createHash('sha1').update(`import|${key}`).digest('hex').slice(0, 12), kind: 'import', name: item.spec, from: site(file, item.line), to: site(target, 1), confidence: 'exact', evidence: `imports ${item.spec} from ${dep}` });
      }
    }
  }
  // Imports of a local package by its name (a workspace or file: dependency): "yamori/x"
  // or "@org/lib" resolves through the package's exports or main to a file in the project.
  const localPackages = new Map<string, { dir: string; exports: unknown; main?: string }>();
  for (const file of manifestFiles) {
    if (posix.basename(file) !== 'package.json') continue;
    const text = await read(file);
    try {
      const pkg = JSON.parse(text || '{}');
      if (typeof pkg.name === 'string' && pkg.name) localPackages.set(pkg.name, { dir: posix.dirname(file) === '.' ? '' : posix.dirname(file), exports: pkg.exports, main: pkg.main });
    } catch {
      /* Not a manifest Yamori can read. */
    }
  }
  const JS_EXT = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '/index.ts', '/index.js'];
  const exportTarget = (value: unknown): string | undefined => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(exportTarget).find(Boolean);
    if (value && typeof value === 'object') {
      const conditions = value as Record<string, unknown>;
      for (const key of ['source', 'development', 'import', 'require', 'node', 'default']) if (key in conditions) return exportTarget(conditions[key]);
    }
    return undefined;
  };
  const resolvePackage = (spec: string): string | undefined => {
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0] || '';
    const pkg = localPackages.get(name);
    if (!pkg) return undefined;
    const sub = '.' + spec.slice(name.length);
    const inPkg = (rel: string) => posix.normalize(pkg.dir ? `${pkg.dir}/${rel}` : rel).replace(/^\.\//, '');
    const candidates: string[] = [];
    const map = pkg.exports && typeof pkg.exports === 'object' && !Array.isArray(pkg.exports) && Object.keys(pkg.exports as object).some(key => key.startsWith('.')) ? (pkg.exports as Record<string, unknown>) : { '.': pkg.exports ?? pkg.main };
    for (const [key, value] of Object.entries(map)) {
      const target = exportTarget(value);
      if (!target) continue;
      if (key === sub) candidates.push(target);
      else if (key.includes('*')) {
        const [before, after] = key.split('*') as [string, string];
        if (sub.startsWith(before) && sub.endsWith(after)) candidates.push(target.replace('*', sub.slice(before.length, sub.length - after.length)));
      }
    }
    if (sub === '.' && pkg.main) candidates.push(pkg.main);
    candidates.push(sub, `./src/${sub.slice(2)}`, `./lib/${sub.slice(2)}`);
    for (const candidate of candidates) for (const ext of JS_EXT) if (exists(inPkg(candidate + ext))) return inPkg(candidate + ext);
    return undefined;
  };
  if (localPackages.size)
    for (const [file, record] of Object.entries(graph.files) as [string, { imports?: ImportRecord[]; test?: boolean }][]) {
      if (record.test || !record.imports?.length || !/\.(m|c)?(j|t)sx?$/.test(file)) continue;
      const from = ownerOf(file);
      for (const item of record.imports) {
        if (item.spec.startsWith('.') || item.spec.startsWith('/')) continue;
        const target = resolvePackage(item.spec);
        const to = target && ownerOf(target);
        if (!target || !to || to === from) continue;
        const key = `${file}|${target}`;
        if (importPairs.has(key)) continue;
        importPairs.add(key);
        links.push({ id: crypto.createHash('sha1').update(`import|${key}`).digest('hex').slice(0, 12), kind: 'import', name: item.spec, from: site(file, item.line), to: site(target, 1), confidence: 'exact', evidence: `imports ${item.spec}` });
      }
    }

  clock('uses');
  // 4. Assets: non-code files the code names, with who reads and writes them.
  const assetSet = new Set(assetFiles);
  const byBase = new Map<string, string[]>();
  const byExt = new Map<string, string[]>();
  for (const file of assetFiles) {
    (byBase.get(posix.basename(file)) ?? byBase.set(posix.basename(file), []).get(posix.basename(file)))?.push(file);
    (byExt.get(posix.extname(file).toLowerCase()) ?? byExt.set(posix.extname(file).toLowerCase(), []).get(posix.extname(file).toLowerCase()))?.push(file);
  }
  // The first files a path pattern names, once per pattern while the file list is the same. Only
  // files that can match are tested: those of its name when its last part is written out, else
  // those of its extension.
  const matched = lists.matched;
  const matching = (pattern: string): string[] => {
    const known = matched.get(pattern);
    if (known) return known;
    let regex: RegExp | undefined;
    try {
      regex = patternRegExp(pattern);
    } catch {
      regex = undefined;
    }
    const tail = pattern.split('/').pop() || '';
    const pool = tail.includes('**') ? assetFiles : !/[{*]/.test(tail) && tail ? byBase.get(tail) || [] : byExt.get(posix.extname(pattern).toLowerCase()) || [];
    const hits = regex ? pool.filter(asset => (regex as RegExp).test(asset) || (regex as RegExp).test('/' + asset)).slice(0, 2) : [];
    matched.set(pattern, hits);
    return hits;
  };
  const assets = new Map<string, Asset>();
  const assetFor = (key: string, init: Omit<Asset, 'readers' | 'writers' | 'users' | 'id'>) => {
    if (!assets.has(key)) assets.set(key, { id: crypto.createHash('sha1').update(key).digest('hex').slice(0, 12), ...init, readers: [], writers: [], users: [] });
    return assets.get(key) as Asset;
  };
  const kindOf = (file: string): AssetKind => {
    const ext = posix.extname(file).toLowerCase();
    if (/^\.(prompt|jinja|j2|tmpl|hbs|mustache)$/.test(ext)) return 'prompt';
    if (CONFIG_EXTENSIONS.has(ext) || /^\.(ini|cfg|xml)$/.test(ext)) return 'config';
    if (/^\.(csv|tsv|sql|graphql|svg|html)$/.test(ext)) return 'data';
    return 'text';
  };
  const assetOf = (value: string, from: string, group: string[], names: string[]): string | undefined => {
    if (!ASSET_EXTENSIONS.has(posix.extname(value).toLowerCase()) || value.includes('*')) return undefined;
    const direct = resolvePath(value, from);
    if (direct && assetSet.has(direct)) return direct;
    // Next to a folder the same call names: path.join(STYLE_DIR, "visuals.md").
    const bases = [...group.map(item => resolvePath(item, from)), ...names.flatMap(name => (fileConstants.get(from)?.get(name) ? [resolvePath(fileConstants.get(from)?.get(name) as string, from)] : []))];
    for (const base of bases) if (base && isDir(base) && assetSet.has(posix.join(base, value))) return posix.join(base, value);
    if (!value.includes('/')) {
      const same = byBase.get(value) || [];
      if (same.length === 1) return same[0];
    }
    return undefined;
  };
  const modeAt = (file: string, line: number) => accesses.get(file)?.find(access => access.line === line)?.mode;
  // A file named in a module-level constant (STYLE_FILES = ['a.md']) is read where that
  // constant is used: the functions of this file and of the files importing it that name it.
  const constantUsers = (named: Site): Site[] => {
    if (named.symbol) return [];
    const span = (constantSpans.get(named.file) || []).find(item => named.line >= item.start && named.line <= item.end);
    if (!span) return [];
    const files = [named.file, ...importerEdges(named.file).map(edge => edge.from)];
    const found: Site[] = [];
    const word = new RegExp(`\\b${span.name.replace(/[$]/g, '\\$')}\\b`);
    for (const file of [...new Set(files)]) {
      const lines = linesIn(file);
      lines.forEach((line, index) => {
        const at = index + 1;
        if (file === named.file && at >= span.start && at <= span.end) return;
        if (found.length < 6 && word.test(line)) {
          const user = site(file, at);
          if (user.symbol && !found.some(item => item.file === user.file && item.symbol === user.symbol)) found.push(user);
        }
      });
    }
    return found;
  };
  for (const mention of mentions) {
    if (mention.source === 'config' && !mention.value.includes('/')) continue;
    const value = mention.value.trim();
    const ext = posix.extname(value).toLowerCase();
    if (!ASSET_EXTENSIONS.has(ext) || value.length < 4 || MANIFEST.test(value) || TOOLING_FILES.test(value)) continue;
    const rel = assetOf(value, mention.site.file, mention.group, mention.names);
    const mode = mention.source === 'code' ? modeAt(mention.site.file, mention.site.line) : undefined;
    const asset = rel ? assetFor(rel, { path: rel, kind: kindOf(rel), ...(ownerOf(rel) ? { owner: ownerOf(rel) as string } : {}) }) : value.includes('/') || /^[\w.-]+\.\w+$/.test(value) ? assetFor('runtime:' + posix.basename(value), { pattern: posix.basename(value), kind: 'runtime' }) : undefined;
    if (!asset || asset.path === mention.site.file) continue;
    (mode === 'write' ? asset.writers : mode === 'read' ? asset.readers : asset.users).push(mention.site);
    for (const user of constantUsers(mention.site)) if (!asset.users.some(item => item.file === user.file && item.line === user.line)) asset.users.push(user);
  }
  // Data the code reads or writes by a path pattern ({topic}/structure.md), from datafiles.
  for (const [file, all] of accesses) {
    // One asset per pattern, whichever lines of the file read it.
    const list = all.filter((access, at) => all.findIndex(other => other.mode === access.mode && other.pattern === access.pattern) === at);
    for (const access of list) {
      const ext = posix.extname(access.pattern).toLowerCase();
      if (!ASSET_EXTENSIONS.has(ext)) continue;
      if (MANIFEST.test(access.pattern)) continue;
      const hits = matching(access.pattern);
      const at = site(file, access.line);
      // One file the pattern names, or a file made while running (kept by its name).
      const targets = hits.length === 1 ? hits.map(rel => assetFor(rel, { path: rel, kind: kindOf(rel), ...(ownerOf(rel) ? { owner: ownerOf(rel) as string } : {}) })) : [assetFor('runtime:' + posix.basename(access.pattern).replace(/\{[^}]*\}/g, '*'), { pattern: posix.basename(access.pattern).replace(/\{[^}]*\}/g, '*'), kind: 'runtime' })];
      for (const asset of targets) {
        const list2 = access.mode === 'write' ? asset.writers : asset.readers;
        if (!list2.some(item => item.file === at.file && item.line === at.line)) list2.push(at);
      }
    }
  }
  // Code files that are mostly long text: prompts written as code, used by who imports them.
  for (const [file, share] of literalSpans) {
    // A file in a prompts folder or named for prompts needs less of its text in strings.
    if (share < (/(^|\/)prompts?(\/|$)|prompt/i.test(file) ? 0.25 : 0.5)) continue;
    const asset = assetFor(file, { path: file, kind: 'prompt', ...(ownerOf(file) ? { owner: ownerOf(file) as string } : {}) });
    for (const edge of importerEdges(file)) asset.users.push(site(edge.from, 1));
  }
  for (const [key, asset] of assets) if (asset.kind === 'runtime' && (!asset.pattern || asset.pattern.includes('*') || !/[A-Za-z]/.test(asset.pattern.replace(/\.\w+$/, '')))) assets.delete(key);
  // A file one part writes and another reads hands data over between them.
  for (const asset of assets.values()) {
    for (const writer of asset.writers)
      for (const reader of asset.readers) {
        if (!writer.part || !reader.part || writer.part === reader.part) continue;
        const name = asset.path ?? asset.pattern ?? '';
        const key = `file|${name}|${writer.part}|${reader.part}`;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({ id: crypto.createHash('sha1').update(key).digest('hex').slice(0, 12), kind: 'file', name, from: writer, to: reader, confidence: 'exact', evidence: `writes ${name}; read at ${reader.file}:${reader.line}` });
      }
  }
  const assetList = [...assets.values()].filter(asset => asset.readers.length + asset.writers.length + asset.users.length > 0 || asset.kind === 'prompt');
  clock('assets');
  // 5. AI: where code asks a model, with which model settings and prompts.
  const models: ModelSetting[] = [];
  const providerOf = (value: string) => (value.includes('/') ? value.split('/')[0] : undefined);
  for (const [file, scalars] of scalarsOf) {
    for (const scalar of scalars) {
      if (!isModelName(scalar.value) || !scalar.path.length) continue;
      const parent = scalar.path.slice(0, -1).join('.');
      const provider = scalars.find(other => other.path.join('.') === (parent ? parent + '.' : '') + 'provider')?.value || providerOf(scalar.value);
      models.push({ key: scalar.path.join('.'), keys: scalar.path, value: scalar.value, ...(provider ? { provider } : {}), site: site(file, scalar.line), source: 'config' });
    }
  }
  // Model names in code that no setting holds (ask(text, "openai/gpt-5.2")): only the call
  // around them uses them.
  const bareModels: ModelSetting[] = [];
  // reply = await ask("openai/gpt-5.2", …) inside a function: the name holds the answer, so it is
  // no setting other functions could read. A name given a value read from settings still is one.
  const SETTINGS_CALL = /dict|env|config|settings|options|params|field|default|get$/i;
  const holdsAnswer = (model: { file: string; line: number; keys: string[] }) => {
    if (!(graph.files[model.file]?.defs || []).some(def => /function|method/.test(def.kind) && (def.start ?? def.line) < model.line && (def.end ?? 0) >= model.line)) return false;
    const assigned = new RegExp(`(^|[^\\w$.])${(model.keys[0] || '').replace(/\$/g, '\\$')}\\s*(?::[^=]*)?=\\s*(?:await\\s+)?(?:new\\s+)?([\\w$.]+)\\s*\\(`);
    const lines = linesIn(model.file);
    for (let line = model.line; line > Math.max(0, model.line - 12); line--) {
      const callee = assigned.exec(lines[line - 1] || '')?.[2];
      if (callee) return !SETTINGS_CALL.test(callee);
    }
    return false;
  };
  for (const model of codeModels) {
    if (!model.keys.length || holdsAnswer(model)) {
      bareModels.push({ key: '', keys: [], value: model.value, ...(providerOf(model.value) ? { provider: providerOf(model.value) as string } : {}), site: site(model.file, model.line), source: 'code' });
      continue;
    }
    models.push({ key: model.keys.join('.'), keys: model.keys, value: model.value, ...(providerOf(model.value) ? { provider: providerOf(model.value) as string } : {}), site: site(model.file, model.line), source: 'code' });
  }
  const NETWORK = /\bfetch\s*\(|\.(post|request|stream)\s*\(|urlopen|httpx\.|requests\.(get|post)|axios|undici|https?\.request\s*\(|aiohttp|\.send\s*\(\s*request/;
  // Names any address may have say nothing about whose it is.
  const ANY_ADDRESS = /^(https?|(base|api|server|service)?_?(url|uri|host|endpoint|origin|address)|base|api|server|default|value)$/i;
  // Files that talk to a model API (a host or an SDK), and their functions others call.
  const gatewayFiles = new Set([...texts].filter(([file, text]) => tested(file, text, 'gateway', () => AI_HOSTS.test(text) || AI_SDKS.test(text))).map(([file]) => file));
  // The address is often kept in a settings file and imported (from .config import API_URL): a file
  // that sends requests and uses such a name from a file it imports talks to the model API too.
  const addressNames = new Map<string, string[]>();
  for (const file of gatewayFiles) {
    const names = new Set<string>();
    for (const line of linesIn(file)) {
      const host = line.search(AI_HOSTS);
      const name = host > 0 ? /([A-Za-z_$][\w$]*)["']?\s*(?::[^=:]*)?[:=][^:=]*$/.exec(line.slice(0, host).replace(/["'`]?https?:\/\/[^"'`]*$/, ''))?.[1] : undefined;
      if (name && !ANY_ADDRESS.test(name)) names.add(name);
    }
    if (names.size) addressNames.set(file, [...names]);
  }
  if (addressNames.size)
    for (const [file, text] of texts) {
      if (gatewayFiles.has(file)) continue;
      const names = (edgesFrom.get(file) || []).filter(edge => edge.imported).flatMap(edge => addressNames.get(edge.to) || []);
      if (names.length && NETWORK.test(text) && names.some(name => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text))) gatewayFiles.add(file);
    }
  const defsOf = (file: string) => {
    touch(file);
    return (graph.files[file]?.defs || []).filter(def => /function|method/.test(def.kind) && def.end && def.start);
  };
  const bodies = new Map<string, string>();
  const bodyOf = (file: string, def: { start?: number; end?: number; line: number }) => {
    touch(file);
    const key = `${file}\u0000${def.start ?? def.line}\u0000${def.end ?? def.line}`;
    let body = bodies.get(key);
    if (body === undefined) bodies.set(key, (body = linesIn(file).slice((def.start ?? def.line) - 1, def.end ?? def.line).join('\n')));
    return body;
  };
  // What runs: a comment that shows a call ("such as llm.ainvoke(prompt)") asks nothing. Whole lines only,
  // kept as empty ones, so a line stays the line it was.
  const runs = (text: string) => text.replace(/^[ \t]*(?:\/\/|\/\*|\*(?=[\s/]|$)|#(?=[\s!]|$)).*$/gm, '');
  // Model helpers: functions of those files that send the request themselves (fetch, an HTTP
  // client, an SDK call), or call one that does; listing models or prices is not asking one.
  const NOT_ASKING = /^(list|get|fetch|load|refresh)?_?models?$|list_?models|default_?model|price|cost|usage|health|ping|key|header|token|url|retry|backoff|sleep|log/i;
  // A function that reads its own prompt (a text file it opens, a long text in it or in a
  // constant it uses) is an AI call of its own, not a helper others send through.
  const PROMPT_READ = /\.(md|txt|j2|jinja2?|prompt|tmpl|tpl|mustache|hbs|ya?ml)\b|prompt/i;
  const ownsPrompt = (file: string, def: { start?: number; end?: number; line: number } | undefined) => {
    if (!def) return false;
    const start = def.start ?? def.line, end = def.end ?? start;
    if ((accesses.get(file) || []).some(access => access.mode === 'read' && access.line >= start && access.line <= end && PROMPT_READ.test(access.pattern))) return true;
    const body = bodyOf(file, def);
    return (longsOf.get(file) || []).some(long => (long.start >= start && long.end <= end) || (long.start < start || long.start > end ? long.keys.some(key => /^[A-Za-z_$][\w$]*$/.test(key) && new RegExp(`(^|[^\\w$.])${key.replace(/\$/g, '\\$')}\\b`).test(body)) : false));
  };
  const helpers = new Map<string, Set<string>>();
  for (const file of gatewayFiles) {
    // Every function of the file, arrow functions kept in constants included (const post = () => …).
    const defs = (graph.files[file]?.defs || []).filter(def => def.end && def.start && (/function|method/.test(def.kind) || (def.kind === 'constant' && /=>|\bfunction\b|\blambda\b/.test(bodyOf(file, def).split('\n')[0] || ''))));
    const sending = new Set(defs.filter(def => NETWORK.test(bodyOf(file, def)) || AI_METHODS.test(runs(bodyOf(file, def)))).map(def => def.name));
    for (let grew = true; grew; ) {
      grew = false;
      for (const def of defs) if (!sending.has(def.name) && [...sending].some(name => new RegExp(`(^|[^\\w$])${name}\\s*\\(`).test(bodyOf(file, def)))) { sending.add(def.name); grew = true; }
    }
    const asking = [...sending].filter(name => !ownsPrompt(file, defs.find(def => def.name === name)) && name.length >= 3 && !COMMON_WORDS.has(name.toLowerCase()) && !NOT_ASKING.test(name) && !name.startsWith('_') && !/^(constructor|__init__|toString|toJSON|send|call|post|request|run|get|put|new|use|add|set|map|log)$/.test(name));
    if (asking.length) helpers.set(file, new Set(asking));
  }
  const CORE_KEY = /^(model|models|id|name|provider|slug)$/;
  // Keys that say nothing about which model on their own.
  const GENERIC_KEY = /^(settings|setting|config|cfg|conf|options|opts|params|llm|ai|default|defaults|env|self|this)$/i;
  const coreOf = (keys: string[]) => keys.filter(key => !CORE_KEY.test(key));
  // The settings a body reads: cfg.staticSet.planner.model matches staticSet.planner.model.
  // Each setting by the last of its telling keys, in the list's order: a chain can only end
  // with the keys of the settings filed under its own last key.
  const settingsByLast = new Map<string, { setting: ModelSetting; core: string[] }[]>();
  for (const setting of models) {
    const core = coreOf(setting.keys);
    if (!core.length || !core.some(key => !GENERIC_KEY.test(key))) continue;
    const lastKey = core[core.length - 1] as string;
    (settingsByLast.get(lastKey) ?? settingsByLast.set(lastKey, []).get(lastKey))?.push({ setting, core });
  }
  // Models kept in a constant of their own (CHAIRMAN = "openai/gpt-5.2", COUNCIL = [ … ]), by file:
  // code of that file, or of one that imports it, uses them by the constant's name.
  const constantModels = new Map<string, ModelSetting[]>();
  for (const setting of models) if (setting.source === 'code' && setting.keys.length === 1 && (setting.keys[0] || '').length >= 4 && !GENERIC_KEY.test(setting.keys[0] || '') && !CORE_KEY.test(setting.keys[0] || '')) (constantModels.get(setting.site.file) ?? constantModels.set(setting.site.file, []).get(setting.site.file))?.push(setting);
  const constantsIn = (file: string, body: string): ModelSetting[] =>
    [file, ...(edgesFrom.get(file) || []).filter(edge => edge.imported).map(edge => edge.to)]
      .flatMap(from => constantModels.get(from) || [])
      .filter(setting => new RegExp(`(^|[^\\w$])${(setting.keys[0] || '').replace(/\$/g, '\\$')}(?![\\w$])`).test(body));
  const settingsSeen = new Map<string, ModelSetting[]>();
  const settingsIn = (body: string, part?: string): ModelSetting[] => {
    const memoKey = (part || '') + '\u0000' + body;
    const known = settingsSeen.get(memoKey);
    if (known) return known;
    const found: ModelSetting[] = [];
    for (const match of body.matchAll(/[A-Za-z_$][\w$]*(?:\(\))?(?:\??\.[A-Za-z_$][\w$]*){1,6}/g)) {
      const chain = coreOf(match[0].replace(/\(\)|\?/g, '').split('.').slice(1));
      if (!chain.length) continue;
      const filed = settingsByLast.get(chain[chain.length - 1] as string);
      if (!filed) continue;
      // Filed in the list's order, so found in the order trying every setting gives.
      for (const { setting, core } of filed) {
        if (part && setting.site.part && setting.site.part !== part) continue;
        if (core.length <= chain.length && core.every((key, index) => chain[chain.length - core.length + index] === key) && !found.includes(setting)) found.push(setting);
      }
    }
    // A config value overrides the code default it shares keys with.
    const result = found.filter(setting => setting.source === 'config' || !found.some(other => other.source === 'config' && other.key === setting.key));
    settingsSeen.set(memoKey, result);
    return result;
  };
  // Prompts a body uses: names exported by a prompt kept as code, or files it was found reading.
  const promptNames = new Map<string, string>();
  const PROMPT_NAME = /prompt|system|instruction|template|persona|rubric|skill/i;
  for (const asset of assetList) if (asset.kind === 'prompt' && asset.path && PROMPT_NAME.test(asset.path)) for (const def of graph.files[asset.path]?.defs || []) if (def.name.length >= 4) promptNames.set(def.name, asset.path);
  // The names a body calls, read once per body: name( after anything but a letter, digit, _ or $.
  const calledIn = new Map<string, Set<string>>();
  const namePattern = new Map<string, RegExp>();
  const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
  const callsName = (body: string, name: string) => {
    if (!IDENTIFIER.test(name)) {
      const regex = namePattern.get('call\u0000' + name) ?? new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}\\s*\\(`);
      namePattern.set('call\u0000' + name, regex);
      return regex.test(body);
    }
    let called = calledIn.get(body);
    if (!called) {
      called = new Set<string>();
      for (const match of body.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) called.add(match[1] as string);
      calledIn.set(body, called);
    }
    return called.has(name);
  };
  // A function handed to another call to run (pool.submit(ask, …), Thread(target=ask),
  // executor.map(ask, items)): in the body past its own parameters.
  const signatures = new Map<string, ReturnType<typeof splitSignature>>();
  const handsName = (body: string, name: string) => {
    const signature = signatures.get(body) ?? splitSignature(body);
    signatures.set(body, signature);
    const regex = namePattern.get('hand\u0000' + name) ?? new RegExp(`[(,]\\s*(?:[A-Za-z_$][\\w$]*\\s*=\\s*)?${name.replace(/\$/g, '\\$')}\\s*[,)]`);
    namePattern.set('hand\u0000' + name, regex);
    return !signature.params.includes(name) && regex.test(signature.rest);
  };
  const usesName = (body: string, name: string) => callsName(body, name) || handsName(body, name);
  // Where each prompt kept as code is written: the constant or template function by its name.
  const promptDefs = new Map<string, { path: string; def: { name: string; kind: string; line: number; start?: number; end?: number } }>();
  // Only text and templates: a constant holding long text or built by a small function
  // (toneText = t => `Tone: …`), or a function; never a type or a class.
  for (const [name, path] of promptNames) {
    const def = (graph.files[path]?.defs || []).find(item => item.name === name);
    if (!def || /type|interface|class|enum|struct/.test(def.kind)) continue;
    const from = def.start ?? def.line, to = def.end ?? def.line;
    const head = linesIn(path)[from - 1] || '';
    const text = /function|method/.test(def.kind) || /=>|\bfunction\b|\blambda\b/.test(head) || (longsOf.get(path) || []).some(long => long.start >= from && long.end <= to);
    if (text) promptDefs.set(name, { path, def });
  }
  // Prompt files a program loads by name (load_prompt("blurb") → prompts/agents/blurb.md): repo
  // files in a prompts-like folder or with a prompt extension, by their name without extension.
  const PROMPT_PATH = /(^|\/)(prompts?|system|instructions?|templates?|personas?|agents?|skills?)(\/|$)|\.(prompt|jinja|j2)$/i;
  const promptFilesByName = new Map<string, string[]>();
  for (const file of assetFiles) {
    if (!PROMPT_PATH.test(file) || !/\.(md|txt|prompt|jinja|j2|tmpl|hbs|mustache)$/i.test(file)) continue;
    const name = posix.basename(file).replace(/\.[^.]+$/, '').toLowerCase();
    if (name.length >= 3 && !COMMON_WORDS.has(name)) (promptFilesByName.get(name) ?? promptFilesByName.set(name, []).get(name))?.push(file);
  }
  // Files each function reads or names, for what is pasted into a prompt.
  const assetsBy = new Map<string, Asset[]>();
  for (const asset of assetList) for (const user of [...asset.users, ...asset.readers]) if (user.symbol) {
    const key = `${user.file}#${user.symbol}`;
    const list = assetsBy.get(key) ?? assetsBy.set(key, []).get(key) ?? [];
    if (!list.includes(asset)) list.push(asset);
  }
  const linesOf = (file: string, from: number, to: number) => linesIn(file).slice(from - 1, to).join('\n');
  const PROMPT_EXT = /\.(md|txt|prompt|jinja|j2|tmpl|hbs|mustache)$/i;
  // The slots a prompt's text has, by the names a person reads: ${rules.style.trim()} → style,
  // {topic}, {{ name }}, and <tag>…</tag> blocks that wrap what is pasted in.
  const NOT_SLOT = /^(trim|join|map|filter|slice|toString|toUpperCase|toLowerCase|replace|split|length|format|strip|upper|lower|json|stringify|dumps|value|text|this|self|item|i|j|k|x|r)$/;
  const slotsOf = (text: string): string[] => {
    const out: string[] = [];
    const add = (name: string | undefined) => { if (name && name.length >= 2 && !out.includes(name) && out.length < 12) out.push(name); };
    for (const match of text.matchAll(/\$\{([^}]{1,120})\}/g)) add(((match[1] || '').split(/[(\s,?]/)[0] || '').split('.').filter(word => /^[A-Za-z_$][\w$]*$/.test(word) && !NOT_SLOT.test(word)).pop());
    for (const match of text.matchAll(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g)) add((match[1] || '').split('.').pop());
    for (const match of text.matchAll(/(^|[^{$\w])\{([A-Za-z_]\w*)(?:[!:][^{}\n]{0,20})?\}(?!\})/g)) if (!NOT_SLOT.test(match[2] || '')) add(match[2]);
    for (const match of text.matchAll(/<([a-z][\w-]{1,30})(?:\s[^<>\n]{0,80})?>[\s\S]{0,4000}?<\/\1>/g)) add(match[1]);
    return out;
  };
  const roleOf = (name: string, template: boolean): PromptPiece['role'] => (/system/i.test(name) ? 'system' : template ? 'template' : 'text');
  // What a model is told from these functions of a file: prompts kept as code they name, prompt
  // files they read or load by name, and long text written in them; and the files they read.
  type Def = { name: string; kind?: string; start?: number; end?: number; line: number };
  type Told = { pieces: PromptPiece[]; inputs: string[] };
  // Long text that is not for a model: SQL, HTML or CSS.
  const NOT_PROMPT = /^\s*[a-z]*["'`]{1,3}\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|WITH|PRAGMA)\b|^\s*[a-z]*["'`]{1,3}\s*<(!doctype|html|div|span|style|svg|table)\b|^\s*[a-z]*["'`]{1,3}\s*[.#]?[\w-]+\s*\{[^}]*:[^}]*;/i;
  // Whether a text names a word on its own (\bname\b): one of the text's runs of letters, digits
  // and _ is the name. The runs are listed once per text.
  const wordRuns = new Map<string, Set<string>>();
  const namesWord = (text: string, name: string) => {
    if (!/^\w+$/.test(name)) return new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(text);
    let runs = wordRuns.get(text);
    if (!runs) wordRuns.set(text, (runs = new Set(text.match(/\w+/g) || [])));
    return runs.has(name);
  };
  const toldIn = (file: string, pieceDefs: Def[], inputDefs: Def[], part: string | undefined, via?: string, inline = true): Told => {
    const pieces: PromptPiece[] = [];
    const inputs: string[] = [];
    // A piece inside one already kept is part of it; a bigger one replaces those inside it.
    const holds = (outer: PromptPiece, inner: PromptPiece) => outer.file === inner.file && outer.line <= inner.line && (outer.end === 0 || (inner.end !== 0 && outer.end >= inner.end));
    const add = (piece: PromptPiece) => {
      if (pieces.some(item => holds(item, piece))) return;
      for (let i = pieces.length - 1; i >= 0; i--) if (holds(piece, pieces[i] as PromptPiece)) pieces.splice(i, 1);
      pieces.push(via ? { ...piece, via } : piece);
    };
    // A prompt kept as code, and the long text of its file it names (a template's RULES).
    const addPrompt = (name: string, path: string, where: Def) => {
      const start = where.start ?? where.line, end = where.end ?? where.line;
      const text = linesOf(path, start, end);
      const template = /function|method/.test(where.kind || '') || /=>|\bfunction\b|\blambda\b|\bdef\b/.test(linesOf(path, start, start));
      add({ file: path, line: start, end, symbol: name, role: roleOf(name, template), slots: slotsOf(text) });
      if (!template) return;
      touch(path);
      for (const other of graph.files[path]?.defs || []) {
        const from = other.start ?? other.line, to = other.end ?? other.line;
        if (other.name === name || other.name.length < 3 || !namesWord(text, other.name) || !(longsOf.get(path) || []).some(long => long.start >= from && long.end <= to)) continue;
        add({ file: path, line: from, end: to, symbol: other.name, role: roleOf(other.name, false), slots: slotsOf(linesOf(path, from, to)) });
      }
    };
    // Long text kept in a constant of this same file (SYSTEM_PROMPT = """…""") that a text names.
    const ownConstants = (text: string) => {
      touch(file);
      for (const other of graph.files[file]?.defs || []) {
        if (other.kind !== 'constant' || other.name.length < 3 || promptDefs.has(other.name) || !namesWord(text, other.name)) continue;
        const from = other.start ?? other.line, to = other.end ?? other.line;
        // Long text, or text of any length in a constant its name calls a prompt.
        const long = (longsOf.get(file) || []).some(item => item.start >= from && item.end <= to && !NOT_PROMPT.test(linesOf(file, item.start, item.start)));
        const named = /prompt|system|instruction|template|persona/i.test(other.name) && /["'`][^"'`]{40,}/.test(linesOf(file, from, to));
        if (long || named) add({ file, line: from, end: to, symbol: other.name, role: roleOf(other.name, false), slots: slotsOf(linesOf(file, from, to)) });
      }
    };
    for (const def of pieceDefs) {
      const body = bodyOf(file, def);
      for (const [name, { path, def: where }] of promptDefs) if (namesWord(body, name)) addPrompt(name, path, where);
      ownConstants(body);
      // A prompt file loaded by its name, as the first argument of a call: load_prompt("blurb"),
      // or by a path under the prompts folder: render("stages/propose-change").
      // A module constant holding the name counts as the name (AGENT = "blurb"; load_prompt(AGENT)).
      touch(file);
      const consts = fileConstants.get(file);
      // A quoted name as a call's first argument (load_prompt("blurb")), or in the value of a
      // name that is then passed first to a call (name = {"INTRO": "intro-notes"}.get(…);
      // load_prompt(name)); never a dict key or a compared value.
      const quoted = (text: string) => [...text.matchAll(/["'`]([A-Za-z][\w/-]{2,60})["'`](?!\s*:)/g)].filter(match => !/(==|!=|\bcase|\bin)\s*$/.test(text.slice(Math.max(0, (match.index ?? 0) - 6), match.index))).map(match => match[1] || '');
      const passedFirst = new Set([...body.matchAll(/[\w$]\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g)].map(match => match[1] as string));
      const viaName = body.split('\n').flatMap(line => {
        const assigned = /^\s*(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=(?!=)(.+)$/.exec(line);
        return assigned && passedFirst.has(assigned[1] as string) ? quoted(assigned[2] as string) : [];
      });
      // A name a helper of this file returns, passed first: load_prompt(writer_for(kind)), where
      // writer_for returns "body-writer", or "intro-writer" for the intro (each one it may load).
      const viaHelper = [...body.matchAll(/[\w$]\s*\(\s*([A-Za-z_$][\w$]*)\s*\(/g)].flatMap(match => {
        const helper = defsOf(file).find(def => def.name === match[1]);
        if (!helper || ((helper.end ?? 0) - (helper.start ?? 0)) > 30) return [];
        return quoted(bodyOf(file, helper).split('\n').slice(1).join('\n'));
      });
      const quotedNames = [...[...body.matchAll(/[\w$]\s*\(\s*["'`]([A-Za-z][\w/-]{2,60})["'`]/g)].map(match => match[1] || ''), ...viaName, ...viaHelper];
      const firstArgs = [...quotedNames, ...[...body.matchAll(/[\w$]\s*\(\s*([A-Z_][A-Z0-9_]{2,40})\b/g)].map(match => consts?.get(match[1] || '') || '').filter(value => /^[A-Za-z][\w/-]{2,60}$/.test(value))];
      for (const arg of firstArgs) {
        const named = arg.toLowerCase();
        const candidates = named.includes('/') ? [...promptFilesByName.values()].flat().filter(path => path.toLowerCase().replace(/\.[^.]+$/, '').endsWith('/' + named)) : promptFilesByName.get(named) || [];
        const found = candidates.filter(path => !part || ownerOf(path) === part || !ownerOf(path));
        if (found.length && found.length <= 2) for (const path of found) add({ file: path, line: 1, end: 0, role: /system/i.test(path) ? 'system' : 'file', slots: [] });
      }
      // What an attribute the body sends holds, where it is set (self._system = SystemMessage(…)).
      touch(file);
      const fileText = texts.get(file) || '';
      for (const attr of new Set([...body.matchAll(/\b(?:self|this)\.(_?[A-Za-z]\w{2,40})\b/g)].map(match => match[1] as string))) {
        if (!/prompt|system|message|instruction|template|persona|rules/i.test(attr)) continue;
        fileText.split('\n').forEach((text, index) => {
          if (!new RegExp(`\\b(?:self|this)\\.${attr}\\s*=`).test(text)) return;
          for (const [name, { path, def: where }] of promptDefs) if (namesWord(text, name)) addPrompt(name, path, where);
          ownConstants(text);
          for (const long of longsOf.get(file) || []) if (long.start >= index + 1 && long.start <= index + 4 && !NOT_PROMPT.test(linesOf(file, long.start, long.start))) add({ file, line: long.start, end: long.end, symbol: attr, role: roleOf(attr, false), slots: slotsOf(linesOf(file, long.start, long.end)) });
        });
      }
      if (!inline && !PROMPTISH.test(def.name)) continue;
      const start = def.start ?? def.line, end = def.end ?? def.line;
      for (const long of longsOf.get(file) || []) {
        if (long.start < start || long.end > end || NOT_PROMPT.test(linesOf(file, long.start, long.start))) continue;
        add({ file, line: long.start, end: long.end, symbol: def.name, role: roleOf(long.keys.join('.'), false), slots: slotsOf(linesOf(file, long.start, long.end)) });
      }
    }
    // Files read or named: prompt files are pieces; the rest is what is pasted in.
    for (const def of inputDefs) {
      asking('assets', `${file}#${def.name}`);
      for (const asset of assetsBy.get(`${file}#${def.name}`) || []) {
        const name = asset.path ?? asset.pattern ?? '';
        if (asset.path && PROMPT_EXT.test(asset.path) && (asset.kind === 'prompt' || PROMPT_PATH.test(asset.path) || /prompt|system|instruction|judge|rubric|persona|skill/i.test(posix.basename(asset.path)))) {
          if (pieceDefs.includes(def) || PROMPTISH.test(def.name)) add({ file: asset.path, line: 1, end: 0, role: /system/i.test(asset.path) ? 'system' : 'file', slots: [] });
        } else if (name && !inputs.includes(name) && asset.kind !== 'prompt') inputs.push(name);
      }
    }
    return { pieces, inputs };
  };
  // The names a file calls imported functions by: the original name → its local names.
  const localCache = new Map<string, Map<string, string[]>>();
  const localNames = (file: string) => {
    touch(file);
    if (!localCache.has(file)) {
      const map = new Map<string, string[]>();
      for (const [name, full] of importsOf(texts.get(file) || '')) {
        const original = full.split('.').pop() || name;
        if (original !== name) (map.get(original) ?? map.set(original, [original]).get(original))?.push(name);
      }
      localCache.set(file, map);
    }
    return localCache.get(file) as Map<string, string[]>;
  };
  const merge = (a: Told, b: Told): Told => ({ pieces: [...a.pieces, ...b.pieces.filter(piece => !a.pieces.some(item => item.file === piece.file && item.line === piece.line))], inputs: [...new Set([...a.inputs, ...b.inputs])] });
  // Helpers whose names say they build what a model is told (systemPrompt, guideFor, rulebook).
  const PROMPTISH = /prompt|system|message|instruction|template|rules|rulebook|skill|brief|persona|context|input/i;
  // An answer read as JSON: a JSON mode or schema at the call, or the reply parsed right after.
  const JSON_OUT = /\bjson\s*[:=]\s*(true|True)\b|response_format|json_object|json_schema|tool_choice|structured_output|JSON\.parse\(|json\.loads\(|model_validate_json|parse_raw\(|readJson\(|parseJson\(|parse_json\(/;
  // A file's AI calls depend, between rounds, only on the model helpers it can reach: a round that
  // adds helpers it cannot reach keeps what the round before found in it.
  const roundKept = new Map<string, { key: string; sites: AiSite[] }>();
  // Across reads: what a file's AI calls were worked out from. What everything shares (model
  // settings, prompts kept as code, prompt files by name, the helpers of the round) must be the
  // same; then each file it read must have the same text and parse, and each lookup it made
  // (imports, the part of a file, the files a function reads) must give the same.
  const sharedNow = JSON.stringify([[...promptDefs], [...promptFilesByName], [...promptNames], models, bareModels, [...gatewayFiles]]);
  const fileSig = (file: string) => `${runMemo.files.get(file)?.hash ?? ''}|${graph.files[file]?.hash ?? ''}`;
  const givesNow = (query: string): string => {
    const at = query.indexOf('\u0000');
    const kind = query.slice(0, at), key = query.slice(at + 1);
    if (kind === 'owner') return ownerOf(key) ?? '';
    if (kind === 'edges') return JSON.stringify(edgesFrom.get(key) || []);
    if (kind === 'assets') return JSON.stringify((assetsBy.get(key) || []).map(asset => [asset.path, asset.pattern, asset.kind]));
    return `?${query}`;
  };
  const findSites = (round: number): AiSite[] => {
  const ai: AiSite[] = [];
  const env = `${sharedNow}\u0000${JSON.stringify([...helpers].map(([file, names]) => [file, [...names]]))}`;
  const memoSites = (runMemo.sites ??= new Map());
  if (memoSites.get(round)?.env !== env) memoSites.set(round, { env, files: new Map() });
  const keptSites = memoSites.get(round)?.files as Map<string, { read: [string, string][]; asked: [string, string][]; sites: AiSite[] }>;
  const keepFile = (file: string, sites: AiSite[]) => {
    const made = reading;
    reading = undefined;
    if (made) keptSites.set(file, { read: [...made.files].map(one => [one, fileSig(one)]), asked: [...made.asked].map(one => [one, givesNow(one)]), sites: structuredClone(sites) });
  };
  for (const [file] of texts) {
    // The model helpers this file can reach: its own file's, and the files it imports.
    const reachable = [...(helpers.get(file) || []), ...(edgesFrom.get(file) || []).filter(edge => helpers.has(edge.to)).flatMap(edge => [...(helpers.get(edge.to) || [])])];
    const roundKey = JSON.stringify([[...(helpers.get(file) || [])], reachable]);
    const roundBefore = roundKept.get(file);
    if (roundBefore?.key === roundKey) {
      ai.push(...roundBefore.sites);
      continue;
    }
    // Kept from the read before, when nothing it was worked out from has changed.
    const kept = keptSites.get(file);
    if (kept && kept.read.every(([one, sig]) => fileSig(one) === sig) && kept.asked.every(([one, sig]) => givesNow(one) === sig)) {
      const sites = structuredClone(kept.sites);
      ai.push(...sites);
      roundKept.set(file, { key: roundKey, sites });
      continue;
    }
    reading = { files: new Set([file]), asked: new Set([`edges\u0000${file}`]) };
    const before = ai.length;
    // A file with no model SDK call and none of those helpers' names anywhere in it has no AI
    // call: every body below is a piece of its text.
    const whole = texts.get(file) || '';
    if (!AI_METHODS.test(whole) && !reachable.some(name => whole.includes(name))) {
      roundKept.set(file, { key: roundKey, sites: [] });
      keepFile(file, []);
      continue;
    }
    const defs = defsOf(file);
    for (const def of defs) {
      if (helpers.get(file)?.has(def.name)) continue;
      const body = bodyOf(file, def);
      const running = runs(body), sdk = AI_METHODS.test(running);
      // A helper called by name, or as a method (llm.complete(…), self.client.generate_image(…)),
      // or handed to another call to run (pool.submit(complete, …)).
      const calls = [...new Set(reachable.filter(name => name !== def.name && usesName(running, name)))];
      if (!sdk && !calls.length) continue;
      const output: 'text' | 'image' = calls.some(name => IMAGE_MODEL.test(name)) || /\.images\./.test(body) ? 'image' : 'text';
      // Settings read here or in a helper of this file it calls (staticModelOpts()); when none,
      // in the functions of this file that call this one (the model is passed down).
      // The bodies of this file's functions a body calls, followed three calls deep
      // (createStaticWork → staticModelOpts → readStaticDefault → static.model).
      const helperBodies = (names: string[]) => {
        const seen = new Set<string>(), out: string[] = [];
        let next = names;
        for (let depth = 0; depth < 3 && next.length && out.length < 16; depth++) {
          const found: string[] = [];
          for (const name of next) {
            if (seen.has(name)) continue;
            seen.add(name);
            const other = defs.find(item => item.name === name);
            if (!other) continue;
            const text = bodyOf(file, other);
            out.push(text);
            found.push(...defs.map(item => item.name).filter(callee => callee !== name && !seen.has(callee) && callsName(text, callee)));
          }
          next = found;
        }
        return out;
      };
      const part = ownerOf(file);
      // Settings this body reads itself, else a model named in it (model="…" at the call),
      // else the ones its helpers read.
      let used = settingsIn(body, part);
      // A model written at the call has no setting: its key is empty ("written in the code").
      if (!used.length) used = [...models, ...bareModels].filter(setting => setting.source === 'code' && setting.site.file === file && setting.site.line >= (def.start ?? def.line) && setting.site.line <= (def.end ?? def.line)).map(setting => ({ ...setting, key: '', keys: [] }));
      if (!used.length) used = constantsIn(file, body);
      if (!used.length) used = [...new Set(helperBodies(defs.map(item => item.name).filter(name => name !== def.name && callsName(body, name))).flatMap(text => settingsIn(text, part)))];
      if (!used.length) {
        // The model is passed down: look in the callers, then their callers (same file, not
        // the functions this one is nested in).
        const encloses = (item: { start?: number; end?: number }) => (item.start ?? 0) <= (def.start ?? 0) && (item.end ?? 0) >= (def.end ?? 0);
        let level = [def.name];
        const visited = new Set(level);
        for (let depth = 0; depth < 2 && !used.length && level.length; depth++) {
          const callers = defs.filter(item => !visited.has(item.name) && !encloses(item) && level.some(name => callsName(bodyOf(file, item), name)));
          for (const caller of callers) visited.add(caller.name);
          const around = callers.slice(0, 8).flatMap(caller => { const text = bodyOf(file, caller); return [text, ...helperBodies(defs.map(item => item.name).filter(name => name !== caller.name && callsName(text, name)))]; });
          used = [...new Set(around.flatMap(text => settingsIn(text, part)))];
          level = callers.map(caller => caller.name);
        }
      }
      // Still none: the part's model settings whose names match this function's (a quoted key
      // in the body, or the function's and file's words), marked as only likely.
      let modelsBy: 'code' | 'name' | undefined = used.length ? 'code' : undefined;
      if (!used.length) {
        const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3);
        const quoted = new Set([...body.matchAll(/["'`]([A-Za-z][\w-]{2,40})["'`]/g)].map(match => (match[1] || '').toLowerCase()));
        const mine = new Set([...words(def.name), ...words(posix.basename(file).replace(/\.[^.]+$/, ''))]);
        const near = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b.slice(0, Math.max(4, b.length - 3))) || b.startsWith(a.slice(0, Math.max(4, a.length - 3)))));
        const candidates = models.filter(setting => setting.site.part === part && coreOf(setting.keys).length);
        const byQuote = candidates.filter(setting => quoted.has((coreOf(setting.keys).at(-1) || '').toLowerCase()));
        if (byQuote.length && byQuote.length <= 2) used = byQuote;
        else {
          const scored = candidates.map(setting => {
            const last = words(coreOf(setting.keys).at(-1) || '');
            const hits = last.filter(word => [...mine].some(own => near(own, word))).length;
            return { setting, score: hits && hits === last.length ? hits : 0 };
          }).filter(item => item.score > 0);
          const best = Math.max(0, ...scored.map(item => item.score));
          const top = scored.filter(item => item.score === best).map(item => item.setting);
          if (top.length && top.length <= 2) used = top;
        }
        if (used.length) modelsBy = 'name';
      }
      // A picture call keeps the picture models; a text call the others, when both were found.
      const fitting = used.filter(setting => (output === 'image') === IMAGE_MODEL.test(setting.value));
      if (fitting.length) used = fitting;
      // What it is told: in this function and the ones of this file it calls; when none there,
      // in the functions that call it (a prompt built there and passed in, as an argument).
      const helperDefs = (names: string[]) => {
        const seen = new Set<string>(), out: typeof defs = [];
        let next = names;
        for (let depth = 0; depth < 3 && next.length && out.length < 16; depth++) {
          const found: string[] = [];
          for (const name of next) {
            if (seen.has(name)) continue;
            seen.add(name);
            const other = defs.find(item => item.name === name);
            if (!other) continue;
            out.push(other);
            found.push(...defs.map(item => item.name).filter(callee => callee !== name && !seen.has(callee) && callsName(bodyOf(file, other), callee)));
          }
          next = found;
        }
        return out;
      };
      // A function's own told: its body, the helpers of its file it calls (pieces only from
      // prompt-building ones), and functions it calls from files it imports (a router module).
      const toldFrom = (owner: Def, via?: string): Told => {
        // The body without its own first line, so a function never calls itself by its name.
        const text = bodyOf(file, owner).split('\n').slice(1).join('\n');
        const helpersAll = helperDefs(defs.map(item => item.name).filter(name => name !== owner.name && callsName(text, name)));
        let told = toldIn(file, [owner, ...helpersAll.filter(item => PROMPTISH.test(item.name))], [owner, ...helpersAll], part, via);
        // Functions of imported files it calls, by the name this file gives them
        // (import { route as routeFeedback } → routeFeedback(…) is router's route).
        const local = localNames(file);
        const imported = importEdges(file).filter(edge => edge.to !== file).flatMap(edge => defsOf(edge.to).filter(other => other.name.length >= 4 && !COMMON_WORDS.has(other.name.toLowerCase()) && (local.get(other.name) || [other.name]).some(name => callsName(text, name))).map(other => ({ file: edge.to, def: other }))).slice(0, 6);
        // From another file, long text counts only in a prompt-building function or prompts file;
        // the functions of that file it calls are followed two deep (a helper that asks a model).
        for (const item of imported) {
          const theirs = defsOf(item.file);
          const walk: Def[] = [item.def];
          for (let depth = 0, next = [item.def]; depth < 2 && next.length; depth++) {
            next = theirs.filter(other => !walk.includes(other) && next.some(from => callsName(bodyOf(item.file, from).split('\n').slice(1).join('\n'), other.name))).slice(0, 6);
            walk.push(...next);
          }
          told = merge(told, toldIn(item.file, walk, [item.def], ownerOf(item.file) ?? part, via, PROMPT_NAME.test(item.file)));
        }
        return told;
      };
      let told = toldFrom(def);
      if (!told.pieces.length) {
        // What it is told comes from its callers (each sends its own prompt through it).
        const encloses = (item: { start?: number; end?: number }) => (item.start ?? 0) <= (def.start ?? 0) && (item.end ?? 0) >= (def.end ?? 0);
        let level = [def.name];
        const visited = new Set(level);
        for (let depth = 0; depth < 2 && !told.pieces.length && level.length; depth++) {
          const callers = defs.filter(item => !visited.has(item.name) && !encloses(item) && level.some(name => callsName(bodyOf(file, item), name))).slice(0, 8);
          for (const caller of callers) visited.add(caller.name);
          for (const caller of callers) told = merge(told, toldFrom(caller, callers.length > 1 ? caller.name : undefined));
          level = callers.map(caller => caller.name);
        }
      }
      told.pieces.sort((a, b) => Number(b.role === 'system') - Number(a.role === 'system'));
      told.inputs = told.inputs.slice(0, 12);
      // Prompt files (not the code file the call is in): what the panel and agents name.
      const prompts = [...new Set(told.pieces.filter(piece => piece.file !== file || piece.role === 'file').map(piece => piece.file))];
      // An answer read as JSON, from the lines of the call on.
      const lines = running.split('\n');
      const handed = (line: string, name: string) => new RegExp(`[(,]\\s*(?:[A-Za-z_$][\\w$]*\\s*=\\s*)?${name.replace(/\$/g, '\\$')}\\s*[,)]`).test(line);
      const callAt = lines.findIndex((line, index) => AI_METHODS.test(line) || calls.some(name => callsName(line, name) || (index > 0 && handed(line, name))));
      const json = callAt >= 0 && JSON_OUT.test(lines.slice(Math.max(0, callAt - 2), callAt + 9).join('\n'));
      ai.push({ site: site(file, def.start ?? def.line), via: sdk ? 'sdk' : 'helper', calls: sdk ? ['model API'] : calls, models: used, ...(modelsBy && used.length ? { modelsBy } : {}), prompts, output: output === 'text' && used.length > 0 && used.every(setting => IMAGE_MODEL.test(setting.value)) ? 'image' : output, ...(told.pieces.length ? { pieces: told.pieces } : {}), ...(told.inputs.length ? { inputs: told.inputs } : {}), ...(json ? { json: true as const } : {}) });
    }
    roundKept.set(file, { key: roundKey, sites: ai.slice(before) });
    keepFile(file, ai.slice(before));
  }
  for (const file of keptSites.keys()) if (!texts.has(file)) keptSites.delete(file);
  // A function that only wraps the calls of functions nested in it (a factory) is not one.
  return ai.filter(outer => !ai.some(inner => inner !== outer && inner.site.file === outer.site.file && inner.site.line > outer.site.line && (defsOf(outer.site.file).find(def => def.name === outer.site.symbol)?.end ?? 0) >= inner.site.line));
  };
  let ai = findSites(0);
  // A short wrapper that asks a model for its callers is a model helper too: the functions calling
  // it are where the asking happens, each an AI call of its own. Either other files call it
  // (ask_json around client.chat), or two or more functions call it and choose what it is told:
  // it has no prompt of its own, or it reads a prompt file named by what it is handed
  // (ask_judge(kind) reading judges/<kind>/judge.md). Followed up a few wrappers
  // (judge_tone → ask_judge → chat).
  const wrapperSites = new Map<string, AiSite>();
  for (let round = 0; round < 3; round++) {
    const wrappers = ai.filter(item => {
      const symbol = item.site.symbol;
      const def = defsOf(item.site.file).find(entry => entry.name === symbol);
      if (!def || !symbol || (def.end ?? 0) - (def.start ?? 0) > 80 || symbol.length < 4) return false;
      const users = new Set(importerEdges(item.site.file).filter(edge => edge.from !== item.site.file && callsName(texts.get(edge.from) || '', symbol)).map(edge => edge.from));
      if (users.size >= 2 && round === 0) return true;
      // Past that, only a wrapper whose callers each hand it their own prompt, or name its prompt
      // file, so a call with a prompt of its own (write_summary) stays one AI call however many call it.
      const callers = [item.site.file, ...users].flatMap(file => defsOf(file).filter(other => other.name !== symbol && !((other.start ?? 0) <= (def.start ?? 0) && (other.end ?? 0) >= (def.end ?? 0))).map(other => bodyOf(file, other).split('\n').slice(1).join('\n')).filter(text => callsName(text, symbol)));
      return callers.length >= 2 && promptByCallers(bodyOf(item.site.file, def), callers, symbol, (item.pieces || []).some(piece => !piece.via));
    });
    if (!wrappers.length) break;
    for (const item of wrappers) {
      (helpers.get(item.site.file) ?? helpers.set(item.site.file, new Set()).get(item.site.file))?.add(item.site.symbol as string);
      wrapperSites.set(`${item.site.file}#${item.site.symbol}`, item);
    }
    ai = findSites(round + 1);
  }
  // Each AI call sent through such a wrapper says which, and how many share it.
  for (const wrapper of wrapperSites.values()) {
    const symbol = wrapper.site.symbol as string;
    const users = ai.filter(item => item.via === 'helper' && item.calls.includes(symbol) && (item.site.file === wrapper.site.file || importsFile(item.site.file, wrapper.site.file)));
    if (users.length < 2) continue;
    for (const item of users) if (!item.shared) item.shared = { symbol, file: wrapper.site.file, line: wrapper.site.line, count: users.length, calls: wrapper.calls };
  }
  // Prompt files: their length and slots, read once.
  const promptText = new Map<string, string | undefined>();
  for (const item of ai) for (const piece of item.pieces || []) {
    if (piece.end !== 0) continue;
    if (!promptText.has(piece.file)) promptText.set(piece.file, texts.get(piece.file) ?? (await read(piece.file)));
    const text = promptText.get(piece.file);
    if (text) {
      piece.end = text.split('\n').length;
      piece.slots = slotsOf(text);
    }
  }
  // Saved prompts: files a program writes that keep what it sent a model, by their name
  // (…prompt.md, messages.json) or, for JSON, by a real copy holding a prompt or messages key.
  const PROMPT_LOG = /(^|[^a-z])(prompts?|messages|requests?|reply|replies|completions?|conversations?|transcripts?)([^a-z]|$)/i;
  const savedBy = new Map<string, SavedPrompt>();
  const globOf = (base: string) => new RegExp(`(^|/)${base.replace(/[.+?^$()[\]\\|]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
  const keyOf = new Map<string, { key?: string; example?: string }>();
  // Files written: by datafiles' scanner, and file names in code beside a write (a path built
  // with / or a constant written through a helper the scanner does not know).
  const WRITE_MARK = /write|dump|save|persist|store|open\([^)]*['"][wa]/i;
  const written: { file: string; line: number; pattern: string; near: boolean }[] = [];
  for (const [file, list] of accesses) for (const access of list) if (access.mode === 'write') written.push({ file, line: access.line, pattern: access.pattern, near: true });
  for (const mention of mentions) {
    if (mention.source !== 'code' || !/\.\w{2,8}$/.test(mention.value) || mention.value.length > 160) continue;
    const lines = linesIn(mention.site.file);
    const near = lines.slice(Math.max(0, mention.site.line - 3), mention.site.line + 2).some(line => WRITE_MARK.test(line));
    written.push({ file: mention.site.file, line: mention.site.line, pattern: mention.value, near });
  }
  const writesFiles = new Set([...texts].filter(([file, text]) => tested(file, text, 'writes', () => /writeFile|write_text|writeJson|write_json|json\.dump|\.write\(|fs\.promises\.writeFile|outputFile/.test(text))).map(([file]) => file));
  for (const access of written) {
    const { file } = access;
    const base = posix.basename(access.pattern).replace(/\{[^}]*\}/g, '*').replace(/\*+/g, '*');
    if (!/\.\w+$/.test(base) || /^\*\.\w+$/.test(base) || /\.(png|jpe?g|webp|gif|svg|mp4|wav|mp3|pdf|lock|log|py|ts|js|mjs|tsx)$/i.test(base)) continue;
    let found = keyOf.get(base);
    if (!found) {
      found = {};
      let every = lists.globbed.get(base);
      if (!every) {
        const regex = globOf(base);
        every = all.filter(other => regex.test(other)).slice(0, 3);
        lists.globbed.set(base, every);
      }
      const copies = every;
      if (copies[0]) found.example = copies[0];
      if (!PROMPT_LOG.test(base) && /\.json$/i.test(base)) {
        for (const copy of copies) {
          try {
            const value = JSON.parse((await read(copy)) || 'null');
            const key = value && typeof value === 'object' && !Array.isArray(value) ? ['prompt', 'messages', 'system_prompt', 'request'].find(name => name in value) : undefined;
            if (key) { found.key = key; break; }
          } catch { /* Not JSON: not a saved prompt. */ }
        }
      }
      keyOf.set(base, found);
    }
    // By name only beside a write. By a real copy holding a prompt: beside a write, or named in
    // a module constant that a file of the same program writes through (OUT_FILE = '…').
    // A writer kept in a constant (const writeRecord = (dir, data) => …) goes by that name.
    const place = site(file, access.line);
    const lambda = place.symbol ? undefined : (graph.files[file]?.defs || []).find(def => def.kind === 'constant' && (def.start ?? def.line) <= access.line && (def.end ?? def.line) >= access.line && /=>|\bfunction\b|\blambda\b/.test(linesIn(file)[(def.start ?? def.line) - 1] || ''));
    const at = lambda ? { ...place, symbol: lambda.name } : place;
    const constantWritten = !at.symbol && [file, ...importerEdges(file).map(edge => edge.from)].some(other => writesFiles.has(other) && ownerOf(other) === at.part);
    if (PROMPT_LOG.test(base) ? !access.near : !(found.key && (access.near || constantWritten))) continue;
    const key = `${at.part ?? ''}|${base}`;
    const entry = savedBy.get(key) ?? savedBy.set(key, { pattern: base, ...(at.part ? { part: at.part } : {}), writers: [], ...(found.key ? { key: found.key } : {}), ...(found.example ? { example: found.example } : {}) }).get(key);
    if (entry && !entry.writers.some(item => item.file === at.file && item.line === at.line)) entry.writers.push(at);
  }
  const saved = [...savedBy.values()];
  // Each AI call keeps the saved prompts its own code writes: a writer is the call's function,
  // or one that function or its callers (same file) call.
  for (const item of ai) {
    const def = defsOf(item.site.file).find(entry => entry.name === item.site.symbol);
    if (!def) continue;
    const own = bodyOf(item.site.file, def);
    // Callers, never the function it sits inside (a factory holding every function of the file).
    const callerDefs = defsOf(item.site.file).filter(other => other !== def && !((other.start ?? 0) <= (def.start ?? 0) && (other.end ?? 0) >= (def.end ?? 0)) && callsName(bodyOf(item.site.file, other), def.name)).slice(0, 8);
    const scope = [own, ...callerDefs.map(other => bodyOf(item.site.file, other))].join('\n');
    const mine = saved.filter(entry => entry.part === item.site.part && entry.writers.some(writer => (writer.file === item.site.file && (writer.symbol === item.site.symbol || callerDefs.some(other => other.name === writer.symbol))) || (writer.symbol && writer.symbol.length >= 4 && callsName(scope, writer.symbol))));
    if (mine.length) item.saved = mine.map(entry => entry.pattern);
  }
  clock('ai');
  // 5c. ML models: model classes, library models, their weights, training and answers.
  const ml = findModels({ texts, defsOf: (file: string) => graph.files[file]?.defs || [], site, accesses });
  clock('ml');
  // 5d. The logic in each function: AI calls, ML models, decisions, and what its calls reach.
  const logicTexts = new Map([...texts].filter(([file]) => LOGIC_GRAMMARS.test(grammarOf(file) || '')));
  // How every function builds its values (flows.ts), for lineage: kept beside the wiring, not saved.
  const collect = { fns: new Map(), calls: new Map(), flows: new Map() };
  const logic = await computeLogic({
    collect,
    texts: logicTexts,
    // Functions, and the blocks of top-level code a script runs (train.py's loop).
    defsOf: (file: string) => [...(graph.files[file]?.defs || []), ...((graph.files[file] as { blocks?: { name: string; kind: string; line: number; start?: number; end?: number }[] } | undefined)?.blocks || [])],
    ownerOf,
    importsFrom: (file: string) => importEdges(file).map(edge => edge.to),
    parse: async (file: string, text: string) => { const grammar = grammarOf(file); if (!grammar) return undefined; const { parser } = await indexer.language(grammar); return parser.parse(text); },
    memoOf: (file: string, text: string) => memoFor(file, text),
    ai,
    ml,
    accesses,
  });

  clock('logic');
  // 6. Part to part: one line per pair, with what passes along it.
  const pairs = new Map<string, PartLink>();
  for (const link of links) {
    const targets = link.candidates ?? (link.to.part ? [link.to.part] : []);
    if (!link.from.part || !targets.length) continue;
    for (const to of targets) {
      if (to === link.from.part) continue;
      const key = `${link.from.part}>${to}`;
      const pair = pairs.get(key) ?? { from: link.from.part, to, kinds: [], names: [], count: 0, confidence: 'ambiguous' as const, label: '' };
      pair.count++;
      if (!pair.kinds.includes(link.kind)) pair.kinds.push(link.kind);
      if (!pair.names.includes(link.name) && pair.names.length < 6) pair.names.push(link.name);
      if (link.confidence === 'exact') pair.confidence = 'exact';
      pairs.set(key, pair);
    }
  }
  const verb: Record<WireKind, string> = { tool: 'calls tool', route: 'requests', command: 'runs', topic: 'sends to', import: 'uses code from', file: 'hands over' };
  const partLinks = [...pairs.values()].map(pair => {
    const order: WireKind[] = ['tool', 'command', 'route', 'topic', 'file', 'import'];
    const kind = order.find(item => pair.kinds.includes(item)) as WireKind;
    const names = links.filter(link => link.kind === kind && link.from.part === pair.from && (link.to.part === pair.to || link.candidates?.includes(pair.to))).map(link => link.name);
    const unique = [...new Set(names)];
    const label = kind === 'import' ? verb.import : `${verb[kind]} ${unique.slice(0, 2).join(', ')}${unique.length > 2 ? ` +${unique.length - 2}` : ''}`;
    return { ...pair, label };
  });

  const hash = wiringHash(input, [...configFiles, ...scriptFiles, ...manifestFiles, ...assetFiles]);
  const wiring: Wiring = { version: WIRING_VERSION, hash, offers, links, assets: assetList, partLinks, models, ai, saved, ml, logic };
  Object.defineProperty(wiring, 'facts', { value: collect, enumerable: false });
  // 7. Where each AI call's prompt comes from, traced back through the code.
  // What each function hands back: the calls in its return values, one assignment deep.
  for (const fn of wiring.logic || []) {
    const flow = collect.flows.get(fn.key);
    if (!flow) continue;
    // Hands back nothing (a command that runs one thing and prints it): an empty list.
    if (!flow.returns.length) { fn.returns = []; continue; }
    const names = new Set<string>();
    const visit = (expr: Expr, deep: number) => {
      if (expr.k === 'call') { names.add(expr.callee.split('.').pop() || expr.callee); for (const arg of [...expr.args, ...Object.values(expr.kw)]) visit(arg, deep); if (expr.object) visit(expr.object, deep); }
      else if (expr.k === 'ref' && deep > 0) { const set = flow.assigns.filter((one: Assign) => one.name === expr.name && !one.add).at(-1); if (set) visit(set.expr, deep - 1); }
      else if (expr.k === 'pick' || expr.k === 'merge') for (const part of expr.parts) visit(part, deep);
      else if (expr.k === 'attr') visit(expr.object, deep);
    };
    for (const expr of flow.returns) visit(expr, 1);
    if (names.size) fn.returns = [...names].slice(0, 12);
  }
  // Traces kept from the read before: an edit retraces only the AI calls it reaches.
  wiring.lineage = lineages(wiring, aiId, { kept: (runMemo.lineage ??= new Map()), fileSig: (file: string) => `${runMemo.files.get(file)?.hash ?? ''}|${graph.files[file]?.hash ?? ''}` });
  // The files each call is told, worked out from the code (folders.ts): {templates_dir}/outline.md is
  // in the folder its setting names. Each traced file keeps the one file it names; a call lists every
  // one that is the same file on every run: its instructions' as prompt files, its message's
  // (questions.yaml, a checklist) as files pasted in. A path that fits many files (one per topic)
  // names none.
  // Kept from the read before while the files it read and the definitions of the names it looked
  // up are the same (and the project's files): only a new path or a changed one works them out again.
  let defsByName: Map<string, unknown[]> | undefined;
  const definedAs = (name: string) => {
    if (!defsByName) {
      defsByName = new Map();
      for (const [file, record] of Object.entries(graph.files)) for (const def of record?.defs || []) (defsByName.get(def.name) ?? defsByName.set(def.name, []).get(def.name))?.push([file, def]);
    }
    return JSON.stringify(defsByName.get(name) || []);
  };
  const toldBefore = runMemo.told;
  const toldStill =
    !!toldBefore &&
    toldBefore.key === listKey &&
    toldBefore.read.every(([file, sig]) => `${runMemo.files.get(file)?.hash ?? ''}|${graph.files[file]?.hash ?? ''}` === sig) &&
    toldBefore.names.every(([name, sig]) => definedAs(name) === sig);
  const toldRead = new Set<string>(toldStill ? toldBefore.read.map(([file]) => file) : []);
  const toldNames = new Set<string>(toldStill ? toldBefore.names.map(([name]) => name) : []);
  const toldResults = new Map<string, Resolved>(toldStill ? toldBefore.results : []);
  let toldWorked = false;
  let resolver: ReturnType<typeof folderResolver> | undefined;
  const folders = {
    resolve: (pattern: string, near: string): Resolved => {
      const key = `${pattern}\n${near}`;
      const kept = toldResults.get(key);
      if (kept) return { ...kept, candidates: [...kept.candidates] };
      resolver ??= folderResolver({ graph, files: all, readText: file => (toldRead.add(file), texts.get(file)), onName: name => toldNames.add(name) });
      const made = resolver.resolve(pattern, near);
      toldResults.set(key, { ...made, candidates: [...made.candidates] });
      toldWorked = true;
      return made;
    },
  };
  const PROMPT_FILE = /\.(md|markdown|txt|ya?ml|j2|jinja2?|prompt|tmpl|tpl|hbs|mustache)$/i;
  for (const item of ai) {
    const lineage = wiring.lineage[aiId(item.site)];
    if (!lineage) continue;
    const told = toldFiles(lineage).map(one => ({ ...one, hit: folders.resolve(one.pattern, one.near) }));
    for (const one of told) if (one.source && one.hit.file) one.source.found = one.hit.file;
    const fixed = told.filter(one => one.hit.file && one.hit.pinned && PROMPT_FILE.test(one.hit.file as string)).sort((a, b) => Number(b.system) - Number(a.system));
    for (const one of fixed) {
      const file = one.hit.file as string;
      if (item.prompts.includes(file)) continue;
      if (!one.system) {
        if (!(item.inputs ??= []).includes(file) && item.inputs.length < 12) item.inputs.push(file);
        continue;
      }
      if (item.prompts.length >= 8) break;
      const text = texts.get(file) ?? (await read(file));
      if (text === undefined) continue;
      item.prompts.push(file);
      if ((item.pieces || []).some(piece => piece.file === file)) continue;
      (item.pieces ??= []).push({ file, line: 1, end: text.split('\n').length, role: 'file', slots: slotsOf(text), ...(item.shared ? { via: item.shared.symbol } : {}) });
    }
    // A file pasted in by its bare name (judge.md) that is a file already listed: only when every
    // traced read of that name is that file (a topic's own shorts.md beside agents/shorts.md stays).
    if (item.inputs?.length) {
      const listed = new Set([...item.prompts, ...item.inputs.filter(input => input.includes('/'))]);
      item.inputs = item.inputs.filter(input => {
        if (input.includes('/')) return true;
        // The same read: a path traced to that name (a prompt loaded by its name is another file).
        const named = told.filter(one => one.pattern.split('/').pop() === input || (one.hit.file || '').split('/').pop() === input);
        return !(named.length && named.every(one => one.source && one.hit.file && listed.has(one.hit.file)));
      });
    }
  }
  if (toldWorked || !toldStill)
    runMemo.told = {
      key: listKey,
      read: [...toldRead].map(file => [file, `${runMemo.files.get(file)?.hash ?? ''}|${graph.files[file]?.hash ?? ''}`]),
      names: [...toldNames].map(name => [name, definedAs(name)]),
      results: [...toldResults],
    };
  clock('lineage');
  // What was worked out fresh, kept on disk for the next time the map opens.
  if (runMemo.shards) for (const [file, entry] of madeNow) if (entry.facts) runMemo.shards.put(entry.hash, file, { facts: entry.facts, access: entry.access, logic: entry.logic });
  return wiring;
}

// Its parameters, by name, from the signature at the top of a function's text.
const NOT_PROMPT_PARAM = /^(self|cls|this|settings|config|cfg|client|run|runner|model|options|opts|kwargs|args|ctx|context|log|logger|signal|usage)$/i;
function splitTop(text: string): string[] {
  const out: string[] = [];
  let depth = 0, piece = '', quote = '';
  for (const char of `${text},`) {
    if (quote) { piece += char; if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'" || char === '`') { quote = char; piece += char; continue; }
    if ('([{'.includes(char)) depth++;
    else if (')]}'.includes(char)) depth--;
    if (char === ',' && depth === 0) { out.push(piece.trim()); piece = ''; } else piece += char;
  }
  return out.filter(Boolean);
}
export function paramsOf(body: string): string[] {
  const signature = /^[^(]*\(([\s\S]*?)\)\s*(?:->[^:\n]*)?(?::|\{|=>)/.exec(body.slice(0, 1200));
  if (!signature) return [];
  return splitTop(signature[1] || '').map(piece => /^\*{0,2}([A-Za-z_$][\w$]*)/.exec(piece)?.[1] || '').filter(name => name && name !== '*');
}
// The arguments of each call to `symbol` in a text: positional values, and named ones (key=value).
function callArgs(text: string, symbol: string): { positional: string[]; named: Record<string, string> }[] {
  const out: { positional: string[]; named: Record<string, string> }[] = [];
  const head = new RegExp(`(^|[^\\w$])${symbol.replace(/\$/g, '\\$')}\\s*\\(`, 'g');
  for (const match of text.matchAll(head)) {
    let depth = 1, at = (match.index ?? 0) + match[0].length, quote = '';
    const from = at;
    for (; at < text.length && depth > 0; at++) {
      const char = text[at] as string;
      if (quote) { if (char === quote && text[at - 1] !== '\\') quote = ''; continue; }
      if (char === '"' || char === "'" || char === '`') quote = char;
      else if ('([{'.includes(char)) depth++;
      else if (')]}'.includes(char)) depth--;
    }
    const positional: string[] = [], named: Record<string, string> = {};
    for (const arg of splitTop(text.slice(from, at - 1))) {
      const kw = /^([A-Za-z_$][\w$]*)\s*=(?!=)\s*([\s\S]+)$/.exec(arg);
      if (kw) named[kw[1] as string] = (kw[2] as string).trim();
      else positional.push(arg.replace(/\s+/g, ' '));
    }
    out.push({ positional, named });
  }
  return out;
}
// Parameters that carry instructions by their names (not data such as input or text).
const INSTRUCTION_PARAM = /^(system|system_?prompt|systemInstruction|system_instruction|instructions?|prompt|prompts|template|persona|messages|skill|rubric)$/i;
// A parameter naming a prompt: a path built from it with a prompt file's name
// (dir / name / "judge.md", f"{dir}/{name}.md"), a prompt picked by it (PROMPTS[name]) or loaded
// by it (load_prompt(name)).
const PROMPT_EXT = /\.(md|txt|ya?ml|j2|jinja2?|prompt|tmpl|hbs|mustache)["'`]/i;
const PROMPT_WORDS = 'prompt|template|instruction|system|rubric|skill|persona|guide';
// Reading it, not writing it (a run's own plan.md is written, not told).
const READS = /read|load|open\s*\(|import|render|from_?file|\.get\(|\[/i;
const WRITES = /write|dump|save|mkdir|unlink|append|["']w["']/i;
function namesPrompt(lines: string[], param: string): boolean {
  const name = param.replace(/\$/g, '\\$');
  const word = new RegExp(`(^|[^\\w$])${name}([^\\w$]|$)`);
  const inPath = new RegExp(`/\\s*${name}\\b|\\b${name}\\s*/|\\{${name}\\}|\\$\\{${name}\\}|join\\([^)]*\\b${name}\\b`);
  const picked = new RegExp(`(${PROMPT_WORDS})s?\\w*\\s*(\\[|\\.get\\()\\s*${name}\\b|(${PROMPT_WORDS})\\w*\\s*\\(\\s*${name}\\b`, 'i');
  return lines.some(line => {
    if (!word.test(line) || WRITES.test(line)) return false;
    if (picked.test(line)) return true;
    if (!PROMPT_EXT.test(line) || !inPath.test(line)) return false;
    if (READS.test(line)) return true;
    // path = dir / f"{name}.md", read a line or more later.
    const held = /^\s*(?:const |let |var )?([A-Za-z_$][\w$]*)\s*=(?!=)/.exec(line)?.[1];
    return !!held && lines.some(other => other !== line && new RegExp(`\\b${held}\\b`).test(other) && READS.test(other) && !WRITES.test(other));
  });
}
/** A wrapper whose callers choose what the model is told: a parameter that carries instructions by
 * its name, or names the prompt file, is handed two or more different values by its callers
 * (ask_judge("tone", …) and ask_judge("facts", …); conversation(m, DRAW_SYSTEM) and conversation(m, EDIT_SYSTEM)). */
// ownPrompt: it has instructions of its own, so what a parameter called prompt carries is the
// request (route(m, prompt) with its own system text), not what it is told to do.
export function promptByCallers(body: string, callers: string[], symbol: string, ownPrompt = false): boolean {
  const params = paramsOf(body);
  const offset = /^(self|cls|this)$/.test(params[0] || '') ? 1 : 0;
  const lines = body.split('\n').slice(1);
  const prompted = params.map((name, at) => ({ name, at: at - offset })).filter(({ name, at }) => at >= 0 && !NOT_PROMPT_PARAM.test(name) && ((!ownPrompt && INSTRUCTION_PARAM.test(name)) || namesPrompt(lines, name)));
  if (!prompted.length) return false;
  const calls = callers.flatMap(text => callArgs(text, symbol));
  return prompted.some(({ name, at }) => new Set(calls.map(call => call.named[name] ?? call.positional[at]).filter((value): value is string => value !== undefined && !/^\*/.test(value))).size >= 2);
}

// The files wiring reads besides code: config, scripts, manifests and assets.
function selectFiles(listed: string[]) {
  const all = listed.filter(file => !TOOLING_FILES.test(file));
  return {
    configFiles: all.filter(file => CONFIG_EXTENSIONS.has(posix.extname(file).toLowerCase()) && !/(^|\/)\./.test(file)).slice(0, 400),
    scriptFiles: all.filter(file => SCRIPT_FILE.test(file)).slice(0, 200),
    manifestFiles: all.filter(file => /(^|\/)(package\.json|pyproject\.toml|Cargo\.toml|Procfile|Makefile|GNUmakefile|justfile|Justfile)$/.test(file) || COMPOSE_FILE.test(file) || /(^|\/)cmd\/[^/]+\/main\.go$/.test(file)),
    assetFiles: all.filter(file => ASSET_EXTENSIONS.has(posix.extname(file).toLowerCase()) && !/(^|\/)\./.test(file) && !MANIFEST.test(file)),
  };
}
// What wiring would be made from now, without making it: equal keys, equal wiring.
export function wiringKey(input: Pick<WiringInput, 'root' | 'graph' | 'parts' | 'listFiles'>): string {
  const { configFiles, scriptFiles, manifestFiles, assetFiles } = selectFiles(input.listFiles ? input.listFiles() : []);
  return wiringHash(input, [...configFiles, ...scriptFiles, ...manifestFiles, ...assetFiles]);
}
// What the wiring was made from: code hashes, the config and asset files, and the parts.
export function wiringHash(input: Pick<WiringInput, 'root' | 'graph' | 'parts'>, files: string[] = []): string {
  const hash = crypto.createHash('sha256').update(String(WIRING_VERSION));
  for (const [file, record] of Object.entries(input.graph.files).sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(file + (record.hash || ''));
  for (const file of [...new Set(files)].sort()) {
    try {
      const stat = fs.statSync(path.join(input.root, file));
      hash.update(`${file}:${stat.size}:${stat.mtimeMs}`);
    } catch {
      hash.update(file);
    }
  }
  for (const part of input.parts) hash.update(`${part.id}:${part.folder}:${(part.files || []).length}`);
  return hash.digest('hex').slice(0, 16);
}
