// Claude Code session logs (~/.claude/projects/<dir>/<session>.jsonl): one JSON record
// per line, one content block per assistant record. Pure: no fs, never throws.
// docs/specs/agent-watch/NOTES.md lists the record shapes this reads.
import type { FilePatch, LogParser, ParseContext, ParsedRecord } from '../types.ts';
import { hunkFromContent, hunkFromStrings, hunksFromStructuredPatch } from './diff.ts';
import { type Header, headerOf, type Json, readRecord, str, textOf, timeOf } from './record.ts';

// Records Claude Code writes that carry nothing Agent Watch uses. They count as read,
// not unknown, so a session full of them is not marked partial.
const SKIPPED = new Set([
  'system',
  'file-history-snapshot',
  'file-history-delta',
  'queue-operation',
  'last-prompt',
  'agent-name',
  'relocated',
  'atis-latch',
  'attachment',
  'api-request',
  'api-request-blob',
  'api-request-shape',
  'tools-used',
  'cost-state',
  'progress',
  'permission-mode',
  'mode',
  'tag',
  'pr-link',
]);
// Tools that read: their input names a file or a search.
const READS: Record<string, (input: Json) => { path?: string; query?: string }> = {
  Read: (input) => ({ path: str(input.file_path) }),
  NotebookRead: (input) => ({ path: str(input.notebook_path) }),
  LS: (input) => ({ path: str(input.path) }),
  Grep: (input) => ({ query: str(input.pattern), path: str(input.path) }),
  Glob: (input) => ({ query: str(input.pattern), path: str(input.path) }),
};
// User turns that are Claude Code's own output, not the person's words.
const NOT_A_PROMPT =
  /^\s*<(?:local-command-stdout|local-command-stderr|command-message|system-reminder|bash-stdout|bash-stderr)>/;

// 2: logs read again so Yamori's chat-panel prompts keep only the person's question.
export const CLAUDE_PARSER_VERSION = 2;

function editCall(name: string, input: Json): FilePatch | undefined {
  if (name === 'Edit') {
    const path = str(input.file_path);
    return path
      ? {
          path,
          op: 'patch',
          hunks: [hunkFromStrings(str(input.old_string) ?? '', str(input.new_string) ?? '')],
          approx: true,
        }
      : undefined;
  }
  if (name === 'MultiEdit') {
    const path = str(input.file_path);
    const edits: Json[] = Array.isArray(input.edits) ? input.edits : [];
    return path
      ? {
          path,
          op: 'patch',
          hunks: edits.map((edit) => hunkFromStrings(str(edit?.old_string) ?? '', str(edit?.new_string) ?? '')),
          approx: true,
        }
      : undefined;
  }
  if (name === 'Write') {
    const path = str(input.file_path);
    return path ? { path, op: 'write', hunks: [hunkFromContent(str(input.content) ?? '')], approx: true } : undefined;
  }
  if (name === 'NotebookEdit') {
    const path = str(input.notebook_path);
    return path
      ? {
          path,
          op: input.edit_mode === 'delete' ? 'delete' : 'patch',
          hunks: [hunkFromContent(str(input.new_source) ?? '')],
          approx: true,
        }
      : undefined;
  }
  return undefined;
}

// The exact change a finished Edit or Write reports (toolUseResult).
function resultPatch(result: Json): FilePatch | undefined {
  const path = str(result?.filePath);
  if (!path) return undefined;
  const hunks = hunksFromStructuredPatch(result.structuredPatch);
  if (result.type === 'create' && typeof result.content === 'string')
    return { path, op: 'write', hunks: [hunkFromContent(result.content)] };
  if (hunks?.length) return { path, op: 'patch', hunks };
  return undefined;
}

// Files a shell command changed, as Claude Code diffed them (toolUseResult.bashEditDiff).
function shellChanges(result: Json): FilePatch[] {
  const files: Json[] = Array.isArray(result?.bashEditDiff?.files) ? result.bashEditDiff.files : [];
  return files.flatMap((file) => {
    const path = str(file?.filePath);
    const hunks = hunksFromStructuredPatch(file?.hunks);
    return path && hunks ? [{ path, op: 'patch' as const, hunks }] : [];
  });
}

function toolResult(record: Json, block: Json, ts: number, ctx: ParseContext): ParsedRecord | undefined {
  const callId = str(block.tool_use_id);
  if (!callId) {
    ctx.missing++;
    return undefined;
  }
  const result = record.toolUseResult;
  const content = textOf(block.content);
  const isError = block.is_error === true;
  // A failed command: "Exit code 2" (Bash puts the code first). A refused or interrupted
  // call has no exit code: it did not finish, so it is not a failure either.
  const code = /^(?:Error: )?Exit code (\d+)/.exec(content)?.[1];
  const interrupted = result && typeof result === 'object' && result.interrupted === true;
  const exit = isError ? (code === undefined ? undefined : Number(code)) : interrupted ? undefined : 0;
  const output =
    result && typeof result === 'object' && (typeof result.stdout === 'string' || typeof result.stderr === 'string')
      ? [result.stdout, result.stderr].filter((part) => typeof part === 'string' && part).join('\n')
      : content;
  const patch = !isError && result && typeof result === 'object' ? resultPatch(result) : undefined;
  const also = !isError && result && typeof result === 'object' ? shellChanges(result) : [];
  return {
    t: 'result',
    line: ctx.line,
    ts,
    callId,
    ok: !isError && !interrupted,
    ...(exit === undefined ? {} : { exit }),
    ...(output ? { output } : {}),
    ...(patch ? { patches: [patch] } : {}),
    ...(also.length ? { alsoChanged: also } : {}),
    ...(str(record.cwd) ? { cwd: record.cwd } : {}),
  };
}

export function parseLine(raw: string, ctx: ParseContext): ParsedRecord[] {
  const record = readRecord(raw, ctx);
  if (!record) return [];
  const line = ctx.line;
  const type = str(record.type);
  if (type === 'custom-title' || type === 'summary') {
    const title = str(record.customTitle) ?? str(record.summary);
    return title ? [{ t: 'meta', line, title }] : [];
  }
  if (type && SKIPPED.has(type)) return [];
  if (type !== 'user' && type !== 'assistant') {
    ctx.unknown++;
    return [];
  }
  const ts = timeOf(record.timestamp, ctx);
  const out: ParsedRecord[] = [];
  const cwd = str(record.cwd);
  if (str(record.sessionId) || cwd)
    out.push({
      t: 'meta',
      line,
      ts,
      ...(str(record.sessionId) ? { sessionId: record.sessionId } : {}),
      ...(cwd ? { cwd } : {}),
      ...(str(record.gitBranch) ? { branch: record.gitBranch } : {}),
    });
  const content = record.message?.content;
  if (type === 'user') {
    if (record.isMeta === true || record.isCompactSummary === true) return out;
    if (typeof content === 'string') {
      if (!NOT_A_PROMPT.test(content) && content.trim()) out.push({ t: 'prompt', line, ts, text: content });
      return out;
    }
    if (!Array.isArray(content)) {
      ctx.missing++;
      return out;
    }
    const results = content.filter((block) => block?.type === 'tool_result');
    for (const block of results) {
      const parsed = toolResult(record, block, ts, ctx);
      if (parsed) out.push(parsed);
    }
    if (!results.length) {
      const text = textOf(content, new Set(['text']));
      if (text.trim() && !NOT_A_PROMPT.test(text)) out.push({ t: 'prompt', line, ts, text });
    }
    return out;
  }
  if (!Array.isArray(content)) {
    ctx.missing++;
    return out;
  }
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim())
      out.push({ t: 'text', line, ts, text: block.text });
    if (block?.type !== 'tool_use') continue;
    const callId = str(block.id);
    const name = str(block.name) ?? '';
    const input = block.input && typeof block.input === 'object' ? block.input : {};
    if (!callId) {
      ctx.missing++;
      continue;
    }
    if (name === 'Bash' && typeof input.command === 'string') {
      out.push({ t: 'run', line, ts, callId, cmd: input.command, ...(cwd ? { cwd } : {}) });
      continue;
    }
    const patch = editCall(name, input);
    if (patch) {
      out.push({ t: 'edit', line, ts, callId, patch, confirmed: false, ...(cwd ? { cwd } : {}) });
      continue;
    }
    const read = READS[name]?.(input);
    if (read && (read.path || read.query))
      out.push({
        t: 'read',
        line,
        ts,
        ...(read.path ? { path: read.path } : {}),
        ...(read.query ? { query: read.query } : {}),
        ...(cwd ? { cwd } : {}),
      });
  }
  // Its reply ended the turn (as Codex's task_complete): it stopped and handed back to you.
  if (record.message?.stop_reason === 'end_turn') out.push({ t: 'end', line, ts });
  return out;
}

/** Session id, cwd, branch and start time from the log's first lines. */
export function sessionHeader(lines: string[]): Header {
  return headerOf(parseLine, lines);
}

export const claudeParser: LogParser = { agent: 'claude', parseLine };
