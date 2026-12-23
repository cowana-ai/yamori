// biome-ignore-all lint/suspicious/noExplicitAny: hook input is whatever the agent sends.
// `yamori hook`: Yamori inside the agent's own loop, for Claude Code, Codex, Grok and
// Antigravity hooks. Claude Code and Codex send the same JSON on stdin and read
// `additionalContext` back; Grok sends that JSON with its own tool names (read in Claude's
// shape below) and reads it back the same way. Antigravity sends its own JSON (the tool's result as
// text) and cannot be answered after a tool: its answer is kept, and its PreInvocation hook (before
// the next model call) hands it over as a system message. Checked against real Grok and Antigravity
// sessions.
//   PostToolUse       after a grep (Claude's Grep tool, or rg/grep/git grep in a shell):
//                     the functions the matches are in, the likeliest ones whole; after a
//                     read (Claude's Read, or sed -n/cat/head/tail/nl in a shell): who
//                     calls what was read and what it calls, short callees whole
//                     after an edit (Claude's Edit/Write/MultiEdit, Codex's apply_patch):
//                     the map hears which files changed, through a background worker
//                     (stages/mark.ts), editor open or not
//                     in a repo with parallel worktrees, after a read, an edit or a
//                     git worktree list/add: who else changes that file (hook-worktrees.ts)
// The agent's own tool call says what it is after, so Yamori answers then, with what it
// would look up next; code it has already read or been sent is never sent again. Prints nothing when it has nothing to add, and never
// fails the agent's step: errors go to stderr, exit code 0.
// How much a session gets follows how the agent uses it (one rule for every agent; from
// the transcripts of three benchmarks, scripts/bench-mcp/results/2026-12-03-hooks-*):
// answers save when they stand in for the read the agent would do next, and cost when the
// agent reads past them. So searches are answered in full until the agent reads code an
// answer already sent; from then on, in that session, only names and lines. Reads get who
// calls it and what it calls, no code. A session gets at most SESSION_BUDGET characters.
// YAMORI_HOOK_RULES=old (benchmarks only): the earlier rules, every answer in full.
import fs from 'node:fs';
import path from 'node:path';
import type { ReadRange } from '../codeindex/annotate.ts';

const GREP_BUDGET_CHARS = 5000;
const GREP_COMMAND = /(^|[\s;|&(])(rg|grep|egrep|ag|ack|git\s+grep)\s/;
const WORKTREE_COMMAND = /(^|[\s;|&(])git\s+(?:-C\s+\S+\s+)?worktree\s+(list|add)\b/;
const READ_COMMAND = /(^|[\s;|&(])(sed|cat|head|tail|nl|bat|less)\s/;
const READ_BUDGET_CHARS = 800;
const OLD_READ_BUDGET_CHARS = 3000;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
// Characters of answers per session.
export const SESSION_BUDGET = 6000;
// A names-only answer: the functions' names and lines, no code.
const NAMES_ONLY_CHARS = 500;
const OLD_RULES = () => process.env.YAMORI_HOOK_RULES === 'old';
// Session keys ('@' never clashes with file:lines keys): characters sent, whether the agent
// read code an answer had sent, and which functions an answer sent whole.
const CHARS = '@chars';
const REREAD = '@reread';
const SENT_WHOLE = '@whole:';

// The files an edit tool changed: Claude's file_path (notebook_path), or the paths in a
// Codex patch (*** Update File: / Add File: / Delete File: / Move to:).
export function editedFiles(input: any): string[] {
  const toolInput = input?.tool_input || {};
  const out: string[] = [];
  for (const key of ['file_path', 'notebook_path', 'path'])
    if (typeof toolInput[key] === 'string') out.push(toolInput[key]);
  for (const value of Object.values(toolInput))
    if (typeof value === 'string')
      for (const match of value.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm))
        out.push((match[1] as string).trim());
  return [...new Set(out)];
}

// What Grok and Antigravity send, in Claude Code's shape: the same tool names (Read, Grep, Bash,
// Edit, Write) and input fields, so one answer serves every agent.
export type HookFrom = 'claude' | 'grok' | 'antigravity';
const GROK_TOOLS: Record<string, (input: any) => { tool: string; input: any }> = {
  read_file: (input) => ({
    tool: 'Read',
    input: { file_path: input.target_file ?? input.file_path ?? input.path, offset: input.offset, limit: input.limit },
  }),
  grep: (input) => ({
    tool: 'Grep',
    input: { pattern: input.pattern, path: input.path, '-i': input['-i'] ?? input.case_insensitive },
  }),
  run_terminal_command: (input) => ({ tool: 'Bash', input: { command: input.command } }),
  search_replace: (input) => ({ tool: 'Edit', input: { file_path: input.file_path ?? input.path } }),
  hashline_edit: (input) => ({ tool: 'Edit', input: { file_path: input.file_path ?? input.path } }),
  write: (input) => ({ tool: 'Write', input: { file_path: input.file_path ?? input.path } }),
};
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function antigravityTool(name: string, args: any): { tool: string; input: any } | undefined {
  const file = args.Path ?? args.AbsolutePath ?? args.TargetFile ?? args.FilePath;
  if (/^(read_file|view_file)$/.test(name)) {
    const from = Number(args.StartLine) || undefined,
      to = Number(args.EndLine) || undefined;
    return {
      tool: 'Read',
      input: { file_path: file, ...(from ? { offset: from } : {}), ...(from && to ? { limit: to - from + 1 } : {}) },
    };
  }
  if (/^(grep_search|find_in_file)$/.test(name)) {
    const query = String(args.Query ?? args.Pattern ?? '');
    return {
      tool: 'Grep',
      input: {
        pattern: args.IsRegex === false ? escapeRegex(query) : query,
        path: args.SearchPath ?? args.SearchDirectory ?? file,
        '-i': !!args.CaseInsensitive,
      },
    };
  }
  if (name === 'run_command') return { tool: 'Bash', input: { command: args.CommandLine } };
  if (/^(edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content)$/.test(name))
    return { tool: name.startsWith('write') ? 'Write' : 'Edit', input: { file_path: file } };
  return undefined;
}
/** The hook's input in Claude Code's shape, and which agent sent it. */
export function claudeShaped(raw: any): { input: any; from: HookFrom } {
  if (
    (raw && typeof raw === 'object' && raw.toolCall !== undefined) ||
    (raw?.conversationId && raw?.hookEventName && !raw?.hook_event_name)
  ) {
    const call = raw.toolCall && typeof raw.toolCall === 'object' ? raw.toolCall : {};
    const mapped = antigravityTool(
      String(call.name || ''),
      call.args && typeof call.args === 'object' ? call.args : {},
    );
    return {
      from: 'antigravity',
      input: {
        hook_event_name: raw.hookEventName,
        session_id: raw.conversationId,
        tool_use_id: call.id,
        cwd: raw.cwd ?? raw.workspacePaths?.[0],
        ...(mapped ? { tool_name: mapped.tool, tool_input: mapped.input } : { tool_name: String(call.name || '') }),
        // The tool's result as text, when Antigravity sends it: a command's without its header.
        ...(typeof raw.result === 'string'
          ? {
              tool_response: raw.result.replace(
                /^Command exited with code -?\d+\.\s*\n(?:\s*Command output:\s*\n)?/,
                '',
              ),
            }
          : {}),
        ...(raw.error ? { error: raw.error } : {}),
      },
    };
  }
  const grok = GROK_TOOLS[String(raw?.tool_name || '')];
  if (grok) {
    const mapped = grok(raw.tool_input && typeof raw.tool_input === 'object' ? raw.tool_input : {});
    return { from: 'grok', input: { ...raw, tool_name: mapped.tool, tool_input: mapped.input } };
  }
  return { input: raw, from: 'claude' };
}

async function readStdin(): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

// The text a tool produced, whatever shape the agent reports it in.
function responseText(response: any): string {
  if (typeof response === 'string') return response;
  if (!response || typeof response !== 'object') return '';
  for (const key of [
    'content',
    'stdout',
    'output',
    'output_for_prompt',
    'aggregated_output',
    'formatted_output',
    'text',
  ])
    if (typeof response[key] === 'string') return response[key];
  // Grok's search: its matches by file, each with its line and text.
  if (Array.isArray(response.file_matches))
    return response.file_matches
      .flatMap((file: any) =>
        (Array.isArray(file?.matches) ? file.matches : []).map(
          (match: any) => `${file.path}:${match.line_number}:${match.content ?? ''}`,
        ),
      )
      .join('\n');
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

// One hook call per session at a time: Codex runs shell commands side by side, and two
// calls reading the session at once would both spend the same budget. A lock older than
// 10 s is a crashed call's; after 3 s of waiting the call goes ahead anyway.
async function lockSession(file: string | undefined): Promise<() => void> {
  if (!file) return () => {};
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 3000;
  while (true) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx', 0o600));
      return () => fs.rmSync(lock, { force: true });
    } catch {
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) fs.rmSync(lock, { force: true });
      } catch {
        /* gone already */
      }
      if (Date.now() > deadline) return () => {};
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

async function sessionStore(home: string, id: unknown) {
  const safe = typeof id === 'string' && /^[\w-]{1,100}$/.test(id) ? id : undefined;
  const dir = path.join(home, 'cache', 'hook-sessions');
  const file = safe ? path.join(dir, `${safe}.json`) : undefined;
  const release = await lockSession(file);
  let sent = new Map<string, string>();
  if (file)
    try {
      sent = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8'))));
    } catch {
      /* new session */
    }
  return {
    sent,
    release,
    save() {
      if (!file) return;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, JSON.stringify(Object.fromEntries(sent)), { mode: 0o600 });
        // Sessions older than a day are dropped.
        for (const name of fs.readdirSync(dir)) {
          if (name.endsWith('.lock')) continue;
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

export async function hookCommand(argv: string[] = []): Promise<number> {
  // The background worker an edit hook starts: `yamori hook --mark <root>`.
  if (argv[0] === '--mark' && argv[1]) {
    try {
      const { runMarks } = await import('../stages/mark.ts');
      await runMarks(argv[1]);
    } catch (error) {
      process.stderr.write(`yamori hook --mark: ${(error as Error)?.message ?? error}\n`);
    }
    return 0;
  }
  // The background reader for a repo with many worktrees: `yamori hook --worktrees <folder>`.
  if (argv[0] === '--worktrees' && argv[1]) {
    try {
      await (await import('./hook-worktrees.ts')).readFacts(argv[1]);
    } catch (error) {
      process.stderr.write(`yamori hook --worktrees: ${(error as Error)?.message ?? error}\n`);
    }
    return 0;
  }
  let raw: any;
  try {
    raw = JSON.parse(await readStdin());
  } catch {
    return 0;
  }
  const { input, from } = claudeShaped(raw);
  if (from !== 'antigravity') return answerHook(input, (event, text) => process.stdout.write(reply(event, text)));
  // Antigravity reads strict JSON back from every hook: {} says nothing. After a tool its answer
  // is kept; before the next model call it is handed over, once.
  const event = String(input.hook_event_name || '');
  if (event === 'PreInvocation') {
    const text = await takePending(input.session_id);
    process.stdout.write(
      `${text ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: `${PENDING_HEAD}\n\n${text}` } }] }) : '{}'}\n`,
    );
    return 0;
  }
  let kept = '';
  if (event === 'PostToolUse')
    await answerHook(input, (_event, text) => {
      kept = text;
    });
  if (kept) await keepPending(input.session_id, kept);
  process.stdout.write('{}\n');
  return 0;
}

// What Yamori kept for an Antigravity conversation until its next model call.
const PENDING = '@pending';
const PENDING_HEAD = 'Yamori (the project map), on the code your last tool calls searched or read:';
async function keepPending(id: unknown, text: string): Promise<void> {
  const { homeDir } = await import('../paths.ts');
  const session = await sessionStore(homeDir(), id);
  try {
    const before = session.sent.get(PENDING);
    session.sent.set(PENDING, before ? `${before}\n\n${text}` : text);
    session.save();
  } finally {
    session.release();
  }
}
async function takePending(id: unknown): Promise<string | undefined> {
  const { homeDir } = await import('../paths.ts');
  const session = await sessionStore(homeDir(), id);
  try {
    const text = session.sent.get(PENDING);
    if (text) {
      session.sent.delete(PENDING);
      session.save();
    }
    return text;
  } finally {
    session.release();
  }
}

/** One tool call answered: emit gets the text for the agent (nothing when there is none). */
async function answerHook(input: any, emit: (event: string, text: string) => void): Promise<number> {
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
  const given = typeof input?.cwd === 'string' && fs.existsSync(input.cwd) ? input.cwd : process.cwd();
  // The real path, as the project root is: Windows short names (RUNNER~1) would otherwise
  // make every file look outside the project.
  let cwd = given;
  try {
    cwd = fs.realpathSync.native(given);
  } catch {
    /* keep it as given */
  }
  // Leave early, before loading anything, when there is nothing for Yamori here.
  if (event === 'PostToolUse') {
    const tool = String(input.tool_name || '');
    const command = String(input.tool_input?.command ?? '');
    // An edit: queue its files for the map (a background worker does the rest) and leave.
    if (EDIT_TOOLS.has(tool)) {
      try {
        const files = editedFiles(input);
        if (!files.length) return 0;
        const { findRoot } = await import('./project.ts');
        const root = await findRoot(undefined, cwd);
        const inside = files
          .map((file) => {
            let absolute = path.resolve(cwd, file);
            try {
              absolute = fs.realpathSync.native(absolute);
            } catch {
              /* a deleted file: as given */
            }
            return path.relative(root, absolute).split(path.sep).join('/');
          })
          .filter((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.startsWith('.yamori/'));
        const { queueMarks } = await import('../stages/mark.ts');
        const started = queueMarks(root, inside);
        log(0, `queued ${inside.length} for the map${started ? ', worker started' : ''}`);
      } catch (error) {
        log(0, `error: ${(error as Error)?.message ?? error}`);
      }
      await sayWorktrees(input, cwd, true, emit, log);
      return 0;
    }
    if (
      tool === 'Bash' &&
      WORKTREE_COMMAND.test(` ${command}`) &&
      !GREP_COMMAND.test(` ${command}`) &&
      !READ_COMMAND.test(` ${command}`)
    ) {
      await sayWorktrees(input, cwd, false, emit, log);
      return 0;
    }
    const shell = tool === 'Bash' && (GREP_COMMAND.test(` ${command}`) || READ_COMMAND.test(` ${command}`));
    if (!(tool === 'Grep' || tool === 'Read' || shell)) {
      log(0, 'not a search or read');
      return 0;
    }
  } else return 0;

  try {
    const { findRoot } = await import('./project.ts');
    const root = await findRoot(undefined, cwd);
    const { openYamori } = await import('../api.ts');
    const { createNodeHost } = await import('../host/node-host.ts');
    const { homeDir } = await import('../paths.ts');
    const yamori = await openYamori({ root, source: 'cli', host: createNodeHost() });
    const session = await sessionStore(homeDir(), input.session_id);
    // One answer per tool call: Grok can run Yamori's hook from two files (its own and Claude
    // Code's settings, which it also reads).
    const callKey =
      typeof input.tool_use_id === 'string' && input.tool_use_id ? `@call:${input.tool_use_id}` : undefined;
    try {
      if (callKey && session.sent.has(callKey)) {
        log(0, 'answered already');
        return 0;
      }
      const before = JSON.stringify([...session.sent]);
      const old = OLD_RULES();
      const spent = Number(session.sent.get(CHARS)) || 0;
      const budget = old ? Number.POSITIVE_INFINITY : SESSION_BUDGET;
      const left = () => Math.max(0, budget - spent - parts.join('').length);
      // Reads first: what the agent has just read counts as seen before a grep hint (with
      // the budget spent, the read is still marked seen: a budget of 0 says nothing).
      const tool = String(input.tool_name || '');
      const command = ` ${String(input.tool_input?.command ?? '')}`;
      const parts: string[] = [];
      const notes: string[] = [];
      if (tool === 'Read' || (tool === 'Bash' && READ_COMMAND.test(command))) {
        const read = await readContext(yamori, input, {
          root,
          cwd,
          sent: session.sent,
          budget: old ? OLD_READ_BUDGET_CHARS : Math.min(READ_BUDGET_CHARS, left()),
          calleeBodies: old,
        });
        // The agent read code an answer had already sent: it reads past answers, so the
        // rest of the session gets names only.
        if (read.reread && !session.sent.has(REREAD)) {
          session.sent.set(REREAD, '1');
          notes.push('read what an answer sent: names only from now on');
        }
        parts.push(read.text);
      }
      // Before anything about calls: what this checkout does not show.
      const others = await worktreesFor(input, cwd, false, session.sent);
      if (tool === 'Grep' || (tool === 'Bash' && GREP_COMMAND.test(command))) {
        const names = !old && session.sent.has(REREAD);
        const whole = new Set(session.sent.keys());
        const found = await grepContext(yamori, input, {
          root,
          cwd,
          sent: session.sent,
          budget: Math.min(names ? NAMES_ONLY_CHARS : GREP_BUDGET_CHARS, left()),
          bodies: !names,
        });
        // What this answer sent whole (annotate records it in sent), to know a re-read.
        for (const key of [...session.sent.keys()])
          if (!whole.has(key) && !key.startsWith('@')) session.sent.set(`${SENT_WHOLE}${key}`, '1');
        if (names) notes.push('names only');
        parts.push(found);
      }
      const own = parts.filter(Boolean).join('\n\n');
      if (own) session.sent.set(CHARS, String(spent + own.length));
      const text = [others, own].filter(Boolean).join('\n\n');
      if (others) notes.push('other worktrees');
      if (!text && spent >= budget) notes.push('session budget spent');
      log(text.length, notes.join('; '));
      if (text) emit(event, text);
      if (callKey) session.sent.set(callKey, '1');
      if (text || JSON.stringify([...session.sent]) !== before) session.save();
    } finally {
      session.release();
      await yamori.close();
    }
  } catch (error) {
    log(0, `error: ${(error as Error)?.message ?? error}`);
    process.stderr.write(`yamori hook: ${(error as Error)?.message ?? error}\n`);
  }
  return 0;
}

// The files a call read or edited, and what other worktrees say to that; '' when nothing (errors too).
async function worktreesFor(input: any, cwd: string, edited: boolean, sent: Map<string, string>): Promise<string> {
  try {
    const { linkedWorktrees, worktreeNews } = await import('./hook-worktrees.ts');
    if (!linkedWorktrees(cwd)) return '';
    const real = (file: string) => {
      const absolute = path.resolve(cwd, file);
      try {
        return fs.realpathSync.native(absolute);
      } catch {
        return absolute;
      }
    };
    // Any checkout's files, not only this one's.
    const top = path.parse(cwd).root;
    const files = edited
      ? editedFiles(input).map(real)
      : [...new Set(readRanges(input, top, cwd, () => 1).map((range) => path.join(top, range.file)))];
    const lists = WORKTREE_COMMAND.test(` ${input.tool_input?.command ?? ''}`);
    return await worktreeNews({ cwd, files, edited, lists }, sent);
  } catch (error) {
    process.stderr.write(`yamori hook (worktrees): ${(error as Error)?.message ?? error}\n`);
    return '';
  }
}
// The same for a call that gets no other answer (an edit, git worktree): its own look at the session.
async function sayWorktrees(
  input: any,
  cwd: string,
  edited: boolean,
  emit: (event: string, text: string) => void,
  log: (added: number, note?: string) => void,
): Promise<void> {
  try {
    const { linkedWorktrees } = await import('./hook-worktrees.ts');
    if (!linkedWorktrees(cwd)) return;
    const { homeDir } = await import('../paths.ts');
    const session = await sessionStore(homeDir(), input.session_id);
    try {
      const text = await worktreesFor(input, cwd, edited, session.sent);
      session.save();
      log(text.length, text ? 'other worktrees' : '');
      if (text) emit(String(input.hook_event_name), text);
    } finally {
      session.release();
    }
  } catch (error) {
    process.stderr.write(`yamori hook (worktrees): ${(error as Error)?.message ?? error}\n`);
  }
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
    let absolute = path.resolve(cwd, file);
    try {
      absolute = fs.realpathSync.native(absolute);
    } catch {
      /* a file that is gone: as given */
    }
    const relative = path.relative(root, absolute);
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

// A read's answer, and whether it covered code a search answer had sent whole.
async function readContext(
  yamori: any,
  input: any,
  {
    root,
    cwd,
    sent,
    budget,
    calleeBodies,
  }: { root: string; cwd: string; sent: Map<string, string>; budget: number; calleeBodies: boolean },
): Promise<{ text: string; reread: boolean }> {
  const { aroundRead } = await import('../codeindex/annotate.ts');
  const index = await yamori.project.codeIndex?.();
  if (!index) return { text: '', reread: false };
  const sourceOf = reader(root);
  const ranges = readRanges(input, root, cwd, (file) => sourceOf(file)?.length ?? 0);
  if (!ranges.length) return { text: '', reread: false };
  const reread = [...sent.keys()].some((key) => {
    const match = key.startsWith(SENT_WHOLE) ? /^(.*):(\d+)-(\d+)$/.exec(key.slice(SENT_WHOLE.length)) : null;
    return (
      !!match &&
      ranges.some((range) => range.file === match[1] && range.from <= Number(match[3]) && range.to >= Number(match[2]))
    );
  });
  return { text: aroundRead(ranges, { index, sourceOf, sent, budgetChars: budget, calleeBodies }), reread };
}

async function grepContext(
  yamori: any,
  input: any,
  {
    root,
    cwd,
    sent,
    budget,
    bodies,
  }: { root: string; cwd: string; sent: Map<string, string>; budget: number; bodies: boolean },
): Promise<string> {
  if (budget <= 0) return '';
  const { annotate, filesIn, matchesIn, searchFiles } = await import('../codeindex/annotate.ts');
  // The index, current (the same refresh find runs).
  const index = await yamori.project.codeIndex?.();
  if (!index) return '';
  const sourceOf = reader(root);
  const toolInput = input.tool_input || {};
  const listed: unknown = input.tool_response?.filenames;
  const output = responseText(input.tool_response) || (Array.isArray(listed) ? listed.join('\n') : '');
  const { pattern, ignoreCase } =
    input.tool_name === 'Grep'
      ? { pattern: toolInput.pattern, ignoreCase: !!toolInput['-i'] }
      : patternOf(String(toolInput.command || ''));
  // No output to read (Antigravity sends none): the same search, in the project's code files.
  if (!output.trim()) {
    if (!pattern) return '';
    const { listFiles } = await import('../codeindex/files.ts');
    const under =
      typeof toolInput.path === 'string' && toolInput.path ? filesIn([toolInput.path], { root, cwd })[0] : undefined;
    const files = listFiles(root)
      .files.filter((file) => !under || file === under || file.startsWith(`${under}/`))
      .slice(0, 4000);
    const found = searchFiles(files, String(pattern), ignoreCase, sourceOf);
    return found.length ? annotate(found, { index, sourceOf, sent, budgetChars: budget, bodies }) : '';
  }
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
    if (pattern && files.length) matches = searchFiles([...new Set(files)], String(pattern), ignoreCase, sourceOf);
  }
  if (!matches.length) return '';
  return annotate(matches, { index, sourceOf, sent, budgetChars: budget, bodies });
}
