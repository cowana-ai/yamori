// biome-ignore-all lint/suspicious/noExplicitAny: hook input is whatever Claude Code sends.
// `yamori hook history`: Yamori history's snapshots from Claude Code's own hooks, off unless
// the user installs them (`yamori hook install claude --history`):
//   PostToolUse on Edit, Write, MultiEdit, NotebookEdit and Bash: a snapshot after the tool,
//               unless the tree is the session's last one
//   Stop        the turn's end: a snapshot, unless the tree is the session's last one
// The same capture entry point as the log tailer (History.snapshot), and the same refs: the
// session id is Claude Code's, as in its log's file name. A session the hooks capture is
// theirs; the tailer skips it. The first call in a session takes the "before" first: after
// an Edit or Write, with the file's original text (Claude Code sends it), else the tree as
// it is. Only folders Yamori already keeps a history for are captured: installing the hooks
// never starts a history anywhere new. Prints nothing; errors go to stderr; exit code 0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { History, repoId } from './capture.ts';

const TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash']);

export interface HookResult {
  // What happened, for tests and the log: no history here, a tool it ignores, or the refs made.
  skipped?: 'no-history' | 'not-a-capture' | 'no-project';
  refs?: string[];
}

// The lines of the transcript so far: the turn's log range.
function lineCount(file: string): number {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  } catch {
    return 0;
  }
}

/** One hook call: Claude Code's PostToolUse or Stop input, as parsed JSON. */
export async function historyHook(
  input: any,
  options: { home?: string; env?: NodeJS.ProcessEnv; now?: () => number } = {},
): Promise<HookResult> {
  const env = options.env ?? process.env;
  const event = String(input?.hook_event_name ?? '');
  const tool = String(input?.tool_name ?? '');
  if (!(event === 'Stop' || (event === 'PostToolUse' && TOOLS.has(tool)))) return { skipped: 'not-a-capture' };
  const session = typeof input?.session_id === 'string' ? input.session_id : '';
  const folder = env.CLAUDE_PROJECT_DIR || (typeof input?.cwd === 'string' ? input.cwd : '');
  if (!session || !folder || !fs.existsSync(folder)) return { skipped: 'no-project' };
  const home = options.home || env.YAMORI_HOME || path.join(os.homedir(), '.yamori');
  const id = repoId(folder);
  const dir = path.join(home, 'history');
  if (!['.git', '.journal.jsonl', '.fast.journal.jsonl'].some((end) => fs.existsSync(path.join(dir, `${id}${end}`))))
    return { skipped: 'no-history' };
  const history = new History(folder, { home, ...(options.now ? { now: options.now } : {}) });
  await history.open();
  const project = history.project;
  const transcript = typeof input?.transcript_path === 'string' ? input.transcript_path : '';
  const to = transcript ? lineCount(transcript) : 0;
  const mine = history.journal().filter((snapshot) => snapshot.agent === 'claude' && snapshot.session === session);
  const refs: string[] = [];
  if (!mine.length) {
    // The "before": the edited file as it was, when Claude Code says so.
    const response = input?.tool_response ?? {};
    const file = typeof input?.tool_input?.file_path === 'string' ? input.tool_input.file_path : '';
    const relative = file ? path.relative(project, path.resolve(project, file)).split(path.sep).join('/') : '';
    const inside = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    const original = 'originalFile' in response ? response.originalFile : undefined;
    const override =
      inside && (typeof original === 'string' || (original === null && response.type === 'create'))
        ? [{ file: relative, text: original as string | null }]
        : undefined;
    const before = await history.snapshot({
      agent: 'claude',
      session,
      turn: 0,
      source: 'hook',
      ...(transcript ? { log: { path: transcript, from: Math.max(1, to), to: Math.max(1, to) } } : {}),
      ...(override ? { override } : {}),
    });
    refs.push(before.ref);
  }
  const from = Number(/:(\d+)-(\d+)$/.exec(mine.at(-1)?.log ?? '')?.[2] ?? 0) + 1;
  const after = await history.snapshot({
    agent: 'claude',
    session,
    source: 'hook',
    skipSame: true,
    ...(transcript && to ? { log: { path: transcript, from: Math.min(from, to), to } } : {}),
  });
  if (!refs.includes(after.ref) && !mine.some((snapshot) => snapshot.ref === after.ref)) refs.push(after.ref);
  return { refs };
}

/** `yamori hook history`: reads the hook's JSON on stdin; never fails the agent's step. */
export async function historyHookCommand(): Promise<number> {
  try {
    let text = '';
    for await (const chunk of process.stdin) text += chunk;
    await historyHook(JSON.parse(text || '{}'));
  } catch (error) {
    process.stderr.write(`yamori hook history: ${(error as Error).message}\n`);
  }
  return 0;
}
