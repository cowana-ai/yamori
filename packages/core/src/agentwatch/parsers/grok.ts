// Grok session logs (~/.grok/sessions/<project folder, URL-encoded>/<session>/updates.jsonl): one
// Agent Client Protocol update per line, {timestamp, method, params: {sessionId, update}}. The
// person's message (user_message_chunk), each reply (agent_message_chunk, a whole message), each
// tool call with its full input (tool_call) and its result (tool_call_update, with the command's exit
// code), and the end of a turn (turn_completed). Its tools are read by name: search_replace and write
// change files, read_file, grep and list_dir read, run_terminal_command runs a command. Pure, never
// throws.
import type { FilePatch, LogParser, ParseContext, ParsedRecord } from '../types.ts';
import { hunkFromContent, hunkFromStrings } from './diff.ts';
import { type Header, headerOf, type Json, readRecord, str, textOf, timeOf } from './record.ts';

// 2: timestamps are seconds (timestamp) and microseconds (timestamp_us), not milliseconds.
export const GROK_PARSER_VERSION = 2;

/** A record's time in ms: Grok writes seconds (timestamp) and microseconds (timestamp_us). */
export function grokTime(record: Json): number | undefined {
  if (typeof record?.timestamp_us === 'number') return Math.floor(record.timestamp_us / 1000);
  if (typeof record?.timestamp === 'number')
    return record.timestamp < 1e12 ? record.timestamp * 1000 : record.timestamp;
  return typeof record?.params?._meta?.agentTimestampMs === 'number' ? record.params._meta.agentTimestampMs : undefined;
}

// Updates that carry nothing Agent Watch uses: read, not unknown.
const SKIPPED = new Set([
  'agent_thought_chunk',
  'hook_execution',
  'hook_annotation',
  'retry_state',
  'available_commands_update',
  'current_mode_update',
  'plan',
  'usage_update',
  'session_info_update',
]);

const READS: Record<string, (input: Json) => { path?: string; query?: string }> = {
  read_file: (input) => ({ path: str(input.target_file) ?? str(input.file_path) ?? str(input.path) }),
  list_dir: (input) => ({ path: str(input.target_directory) ?? str(input.path) }),
  grep: (input) => ({ query: str(input.pattern), path: str(input.path) }),
};

function editCall(name: string, input: Json): FilePatch | undefined {
  const path = str(input.file_path) ?? str(input.target_file) ?? str(input.path);
  if (!path) return undefined;
  if (name === 'search_replace' || name === 'edit_file')
    return {
      path,
      op: 'patch',
      hunks: [hunkFromStrings(str(input.old_string) ?? '', str(input.new_string) ?? '')],
      approx: true,
    };
  if (name === 'write' || name === 'write_file')
    return { path, op: 'write', hunks: [hunkFromContent(str(input.content) ?? '')], approx: true };
  return undefined;
}

// The tool's name: Grok's own (x.ai/tool), else the call's title.
const toolName = (update: Json): string => str(update?._meta?.['x.ai/tool']?.name) ?? str(update?.title) ?? '';

export function parseLine(raw: string, ctx: ParseContext): ParsedRecord[] {
  const record = readRecord(raw, ctx);
  if (!record) return [];
  const line = ctx.line;
  const params = record.params;
  const update = params?.update;
  const kind = str(update?.sessionUpdate);
  if (!kind) {
    ctx.unknown++;
    return [];
  }
  if (SKIPPED.has(kind)) return [];
  const ts = timeOf(grokTime(record), ctx);
  const out: ParsedRecord[] = [];
  if (str(params?.sessionId)) out.push({ t: 'meta', line, ts, sessionId: params.sessionId });
  if (kind === 'user_message_chunk') {
    const text = textOf([update.content].flat());
    if (text.trim()) out.push({ t: 'prompt', line, ts, text });
    return out;
  }
  if (kind === 'agent_message_chunk') {
    const text = textOf([update.content].flat());
    if (text.trim()) out.push({ t: 'text', line, ts, text });
    return out;
  }
  if (kind === 'turn_completed') {
    out.push({ t: 'end', line, ts });
    return out;
  }
  const callId = str(update.toolCallId);
  if (kind === 'tool_call') {
    if (!callId) {
      ctx.missing++;
      return out;
    }
    const name = toolName(update);
    const input = update.rawInput && typeof update.rawInput === 'object' ? update.rawInput : {};
    if (name === 'run_terminal_command' && typeof input.command === 'string') {
      out.push({ t: 'run', line, ts, callId, cmd: input.command, ...(str(input.cwd) ? { cwd: input.cwd } : {}) });
      return out;
    }
    const patch = editCall(name, input);
    if (patch) {
      out.push({ t: 'edit', line, ts, callId, patch, confirmed: false });
      return out;
    }
    const read = READS[name]?.(input);
    if (read && (read.path || read.query))
      out.push({
        t: 'read',
        line,
        ts,
        ...(read.path ? { path: read.path } : {}),
        ...(read.query ? { query: read.query } : {}),
      });
    return out;
  }
  if (kind === 'tool_call_update') {
    const status = str(update.status);
    // Only a finished call has a result; the updates before it say it is running.
    if (!callId || (status !== 'completed' && status !== 'failed')) return out;
    const output = update.rawOutput && typeof update.rawOutput === 'object' ? update.rawOutput : {};
    const exit = typeof output.exit_code === 'number' ? output.exit_code : undefined;
    const text =
      str(output.output) ??
      str(output.error) ??
      textOf((update.content || []).map((part: Json) => part?.content).filter(Boolean));
    const ok = status === 'completed' && (exit === undefined || exit === 0) && output.timed_out !== true;
    out.push({
      t: 'result',
      line,
      ts,
      callId,
      ok,
      // A call refused or stopped has no exit code: it did not finish, so it is not a failure either.
      ...(exit === undefined ? {} : { exit }),
      ...(text ? { output: text } : {}),
      ...(str(output.current_dir) ? { cwd: output.current_dir } : {}),
    });
    return out;
  }
  ctx.unknown++;
  return out;
}

/** Session id and start time from the log's first lines (its folder names the project). */
export function sessionHeader(lines: string[]): Header {
  return headerOf(parseLine, lines);
}

export const grokParser: LogParser = { agent: 'grok', parseLine };
