// biome-ignore-all lint/suspicious/noExplicitAny: hook input is whatever the agent sends.
// `yamori hook`: Yamori inside the agent's own loop, for Claude Code and Codex hooks
// (both send the same JSON on stdin and read `additionalContext` back).
//   UserPromptSubmit  (opt-in) the question's best functions from the code index, before
//                     the agent's first step; off by default, since it guesses before the
//                     agent has shown what it is after
//   PostToolUse       after a grep (Claude's Grep tool, or rg/grep/git grep in a shell):
//                     the functions the matches are in, the likeliest ones whole; after a
//                     read (Claude's Read, or sed -n/cat/head/tail/nl in a shell): who
//                     calls what was read and what it calls, short callees whole
// The agent's own tool call says what it is after, so Yamori answers then, with what it
// would look up next; code it has already read or been sent is never sent again. Prints nothing when it has nothing to add, and never
// fails the agent's step: errors go to stderr, exit code 0.
import fs from 'node:fs';
import path from 'node:path';
import type { ReadRange } from '../codeindex/annotate.ts';

const PROMPT_BUDGET = 1500;
const BRIEF_BUDGET = 350;
const GREP_BUDGET_CHARS = 5000;
const GREP_COMMAND = /(^|[\s;|&(])(rg|grep|egrep|ag|ack|git\s+grep)\s/;
const READ_COMMAND = /(^|[\s;|&(])(sed|cat|head|tail|nl|bat|less)\s/;
const READ_BUDGET_CHARS = 3000;

async function readStdin(): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

// The text a tool produced, whatever shape the agent reports it in.
function responseText(response: any): string {
  if (typeof response === 'string') return response;
  if (!response || typeof response !== 'object') return '';
  for (const key of ['content', 'stdout', 'output', 'aggregated_output', 'formatted_output', 'text'])
    if (typeof response[key] === 'string') return response[key];
  if (Array.isArray(response.content))
    return response.content.map((item: any) => (typeof item?.text === 'string' ? item.text : '')).join('\n');
  return '';
}

// A shell command's search pattern, roughly: the first argument after rg/grep that isn't
// a flag (quotes stripped). Only used when the output has no line numbers.
function patternOf(command: string): { pattern?: string; ignoreCase: boolean } {
  const tail = command.slice(command.search(GREP_COMMAND) + 1);
  const args = tail.match(/'[^']*'|"(?:\\.|[^"])*"|\S+/g) || [];
  let ignoreCase = false;
  for (const arg of args.slice(1)) {
    if (/^-[a-zA-Z]*i/.test(arg) || arg === '--ignore-case') ignoreCase = true;
    if (arg.startsWith('-')) continue;
    return { pattern: arg.replace(/^['"]|['"]$/g, ''), ignoreCase };
  }
  return { ignoreCase };
}

// Arguments of a shell command that are files on disk.
function filesNamed(command: string, cwd: string): string[] {
  const args = command.match(/'[^']*'|"(?:\\.|[^"])*"|\S+/g) || [];
  return args
    .map((arg) => arg.replace(/^['"]|['"]$/g, ''))
    .filter((arg) => !arg.startsWith('-') && /\.[A-Za-z0-9]{1,8}$/.test(arg))
    .filter((arg) => {
      try {
        return fs.statSync(path.resolve(cwd, arg)).isFile();
      } catch {
        return false;
      }
    });
}

function sessionStore(home: string, id: unknown) {
  const safe = typeof id === 'string' && /^[\w-]{1,100}$/.test(id) ? id : undefined;
  const dir = path.join(home, 'cache', 'hook-sessions');
  const file = safe ? path.join(dir, `${safe}.json`) : undefined;
  let sent = new Map<string, string>();
  if (file)
    try {
      sent = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8'))));
    } catch {
      /* new session */
    }
  return {
    sent,
    save() {
      if (!file) return;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, JSON.stringify(Object.fromEntries(sent)), { mode: 0o600 });
        // Sessions older than a day are dropped.
        for (const name of fs.readdirSync(dir)) {
          const other = path.join(dir, name);
          if (Date.now() - fs.statSync(other).mtimeMs > 86_400_000) fs.rmSync(other, { force: true });
        }
      } catch {
        /* best effort */
      }
    },
  };
}

const reply = (event: string, context: string) =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } })}\n`;

export async function hookCommand(): Promise<number> {
  let input: any;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return 0;
  }
  const event = String(input?.hook_event_name || '');
  // YAMORI_HOOK_LOG=<file>: one line per call (event, tool, how much was added), for
  // checking hooks in a benchmark.
  const log = (added: number, note = '') => {
    const file = process.env.YAMORI_HOOK_LOG;
    if (!file) return;
    try {
      fs.appendFileSync(
        file,
        `${JSON.stringify({ at: new Date().toISOString(), event, tool: input?.tool_name, command: String(input?.tool_input?.command ?? input?.tool_input?.pattern ?? '').slice(0, 120), response: typeof input?.tool_response === 'string' ? 'string' : Object.keys(input?.tool_response || {}).join(','), added, note })}\n`,
      );
    } catch {
      /* best effort */
    }
  };
  const cwd = typeof input?.cwd === 'string' && fs.existsSync(input.cwd) ? input.cwd : process.cwd();
  // Leave early, before loading anything, when there is nothing for Yamori here.
  if (event === 'PostToolUse') {
    const tool = String(input.tool_name || '');
    const command = String(input.tool_input?.command ?? '');
    const shell = tool === 'Bash' && (GREP_COMMAND.test(` ${command}`) || READ_COMMAND.test(` ${command}`));
    if (!(tool === 'Grep' || tool === 'Read' || shell)) {
      log(0, 'not a search or read');
      return 0;
    }
  } else if (event === 'UserPromptSubmit') {
    const prompt = String(input.prompt || '').trim();
    if (!prompt || prompt.startsWith('/') || prompt.split(/\s+/).length < 2) return 0;
  } else return 0;

  try {
    const { findRoot } = await import('./project.ts');
    const root = await findRoot(undefined, cwd);
    const { openYamori } = await import('../api.ts');
    const { createNodeHost } = await import('../host/node-host.ts');
    const { homeDir } = await import('../paths.ts');
    const yamori = await openYamori({ root, source: 'cli', host: createNodeHost() });
    const session = sessionStore(homeDir(), input.session_id);
    try {
      const before = JSON.stringify([...session.sent]);
      let text = '';
      if (event === 'UserPromptSubmit') text = await promptContext(yamori, input, session.sent);
      else {
        // Reads first: what the agent has just read counts as seen before a grep hint.
        const tool = String(input.tool_name || '');
        const command = ` ${String(input.tool_input?.command ?? '')}`;
        const parts: string[] = [];
        if (tool === 'Read' || (tool === 'Bash' && READ_COMMAND.test(command)))
          parts.push(await readContext(yamori, input, { root, cwd, sent: session.sent }));
        if (tool === 'Grep' || (tool === 'Bash' && GREP_COMMAND.test(command)))
          parts.push(await grepContext(yamori, input, { root, cwd, sent: session.sent }));
        text = parts.filter(Boolean).join('\n\n');
      }
      log(text.length);
      if (text) process.stdout.write(reply(event, text));
      if (text || JSON.stringify([...session.sent]) !== before) session.save();
    } finally {
      await yamori.close();
    }
  } catch (error) {
    log(0, `error: ${(error as Error)?.message ?? error}`);
    process.stderr.write(`yamori hook: ${(error as Error)?.message ?? error}\n`);
  }
  return 0;
}

async function promptContext(yamori: any, input: any, sent: Map<string, string>): Promise<string> {
  const { fitFind, markRepeats, recordSent } = await import('../mcp/tools/find.ts');
  const question = String(input.prompt).slice(0, 200);
  const answer = await yamori.project.find(question, { limit: 4, code: true });
  if (!answer.hits.length) return '';
  // Sure: the code. Unsure: where to look, in a few lines.
  if (answer.confidence !== 'high') {
    const brief = await yamori.project.find(question, { limit: 4, code: false });
    return `Yamori's code index, likely places for this (unsure; current code):\n${fitFind(brief, BRIEF_BUDGET)}`;
  }
  markRepeats(answer, sent);
  const text = fitFind(answer, PROMPT_BUDGET);
  recordSent(answer, text, sent);
  return `Yamori's code index found these for this question (current code, read just now; "complete" means the whole function is here, no need to re-read it):\n${text}`;
}

// A project file's lines, read once per hook call; nothing outside the root.
function reader(root: string) {
  const lines = new Map<string, string[] | undefined>();
  return (file: string) => {
    if (!lines.has(file)) {
      let text: string[] | undefined;
      try {
        const real = fs.realpathSync(path.join(root, file));
        if (!path.relative(root, real).startsWith('..') && fs.statSync(real).size < 1_000_000)
          text = fs.readFileSync(real, 'utf8').split('\n');
      } catch {
        text = undefined;
      }
      lines.set(file, text);
    }
    return lines.get(file);
  };
}

// The files and lines a read showed: Claude's Read (file_path, offset, limit), or a
// shell's sed -n 'a,bp', head -n, tail -n, cat and nl, one command at a time.
export function readRanges(input: any, root: string, cwd: string, lengthOf: (file: string) => number): ReadRange[] {
  const rel = (file: string) => {
    const relative = path.relative(root, path.resolve(cwd, file));
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative)
      ? relative.split(path.sep).join('/')
      : undefined;
  };
  const out: ReadRange[] = [];
  if (input.tool_name === 'Read') {
    const file = rel(String(input.tool_input?.file_path || ''));
    if (!file) return out;
    const offset = Math.max(1, Number(input.tool_input?.offset) || 1);
    const limit = Number(input.tool_input?.limit) || 2000;
    return [{ file, from: offset, to: offset + limit - 1 }];
  }
  for (const segment of String(input.tool_input?.command || '').split(/;|&&|\|\||\n/)) {
    if (!READ_COMMAND.test(` ${segment}`) || GREP_COMMAND.test(` ${segment}`)) continue;
    const files = filesNamed(segment, cwd)
      .map(rel)
      .filter((file): file is string => !!file);
    if (!files.length) continue;
    const spans = [...segment.matchAll(/(\d+),(\d+)p/g)].map((match) => [Number(match[1]), Number(match[2])] as const);
    const head = /\bhead\s+(?:-n\s*)?-?(\d+)/.exec(segment);
    const tail = /\btail\s+(?:-n\s*)?-?(\d+)/.exec(segment);
    for (const file of files) {
      const length = lengthOf(file);
      if (spans.length) for (const [from, to] of spans) out.push({ file, from, to: Math.min(to, length) });
      else if (head) out.push({ file, from: 1, to: Math.min(Number(head[1]), length) });
      else if (tail) out.push({ file, from: Math.max(1, length - Number(tail[1]) + 1), to: length });
      else out.push({ file, from: 1, to: length });
    }
  }
  return out;
}

async function readContext(
  yamori: any,
  input: any,
  { root, cwd, sent }: { root: string; cwd: string; sent: Map<string, string> },
): Promise<string> {
  const { aroundRead } = await import('../codeindex/annotate.ts');
  const index = await yamori.project.codeIndex?.();
  if (!index) return '';
  const sourceOf = reader(root);
  const ranges = readRanges(input, root, cwd, (file) => sourceOf(file)?.length ?? 0);
  if (!ranges.length) return '';
  return aroundRead(ranges, { index, sourceOf, sent, budgetChars: READ_BUDGET_CHARS });
}

async function grepContext(
  yamori: any,
  input: any,
  { root, cwd, sent }: { root: string; cwd: string; sent: Map<string, string> },
): Promise<string> {
  const { annotate, filesIn, matchesIn, searchFiles } = await import('../codeindex/annotate.ts');
  // The index, current (the same refresh find runs).
  const index = await yamori.project.codeIndex?.();
  if (!index) return '';
  const sourceOf = reader(root);
  const toolInput = input.tool_input || {};
  const listed: unknown = input.tool_response?.filenames;
  const output = responseText(input.tool_response) || (Array.isArray(listed) ? listed.join('\n') : '');
  if (!output.trim()) return '';
  // A search in one file prints line:text: the file is Grep's path, or the one file a
  // shell command names.
  const named =
    input.tool_name === 'Grep'
      ? [toolInput.path].filter((item) => typeof item === 'string' && /\.[A-Za-z0-9]{1,8}$/.test(item))
      : filesNamed(String(toolInput.command || ''), cwd);
  const single = named.length === 1 ? named[0] : undefined;
  let matches = matchesIn(output, { root, cwd, ...(single ? { defaultFile: single } : {}) });
  if (!matches.length) {
    // Files only (Grep's files_with_matches, rg -l, rg without -n): search them here.
    const files = filesIn(
      Array.isArray(listed)
        ? listed
        : output
            .split('\n')
            .map((line) => line.split(':')[0] || '')
            .filter((line) => /\.[A-Za-z0-9]{1,8}$/.test(line)),
      { root, cwd },
    );
    const { pattern, ignoreCase } =
      input.tool_name === 'Grep'
        ? { pattern: toolInput.pattern, ignoreCase: !!toolInput['-i'] }
        : patternOf(String(toolInput.command || ''));
    if (pattern && files.length) matches = searchFiles([...new Set(files)], String(pattern), ignoreCase, sourceOf);
  }
  if (!matches.length) return '';
  return annotate(matches, { index, sourceOf, sent, budgetChars: GREP_BUDGET_CHARS });
}
