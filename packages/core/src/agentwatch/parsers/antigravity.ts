// Antigravity conversation logs, from the editor (~/.gemini/antigravity) and its CLI
// (~/.gemini/antigravity-cli): brain/<conversation>/.system_generated/logs/transcript_full.jsonl, one
// step per line, {step_index, type, status, created_at, …}. USER_INPUT is the person's message (the
// words inside <USER_REQUEST>); PLANNER_RESPONSE is the model's turn, its reply (content) and its tool
// calls ({name, args}); each GENERIC after it is the result of one of those calls, in order (it names
// no call, so the calls wait in line), with the command's exit code when it ran one. edit_file and
// write_file change files, read_file reads, run_command runs a command. Pure apart from that line of
// waiting calls, kept per read of the log; never throws.
import type { FilePatch, LogParser, ParseContext, ParsedRecord } from '../types.ts';
import { hunkFromContent, hunkFromStrings } from './diff.ts';
import { type Header, headerOf, type Json, readRecord, str, timeOf } from './record.ts';

export const ANTIGRAVITY_PARSER_VERSION = 1;

// Steps that carry nothing Agent Watch uses: read, not unknown.
const SKIPPED = new Set([
  'CHECKPOINT',
  'SYSTEM_MESSAGE',
  'ERROR_MESSAGE',
  'EPHEMERAL_MESSAGE',
  'CONVERSATION_HISTORY',
  'KNOWLEDGE_ARTIFACTS',
  'MEMORY',
]);

// The calls of the last turn still waiting for their result, by the read of the log they belong to.
const waiting = new WeakMap<ParseContext, string[]>();

const pathOf = (args: Json): string | undefined =>
  str(args.Path) ?? str(args.AbsolutePath) ?? str(args.TargetFile) ?? str(args.FilePath);

function editCall(name: string, args: Json): FilePatch | undefined {
  const path = pathOf(args);
  if (!path) return undefined;
  if (name === 'edit_file' || name === 'replace_file_content' || name === 'multi_replace_file_content') {
    // One change (Target → Replacement), or several (ReplacementChunks).
    const chunks: Json[] = Array.isArray(args.ReplacementChunks)
      ? args.ReplacementChunks
      : [
          {
            TargetContent: args.Target ?? args.TargetContent,
            ReplacementContent: args.Replacement ?? args.ReplacementContent,
          },
        ];
    return {
      path,
      op: 'patch',
      hunks: chunks.map((chunk) =>
        hunkFromStrings(str(chunk?.TargetContent) ?? '', str(chunk?.ReplacementContent) ?? ''),
      ),
      approx: true,
    };
  }
  if (name === 'write_file' || name === 'write_to_file')
    return {
      path,
      op: 'write',
      hunks: [hunkFromContent(str(args.Content) ?? str(args.CodeContent) ?? '')],
      approx: true,
    };
  return undefined;
}

// The person's words: what <USER_REQUEST> holds, without the editor's added metadata.
function request(content: string): string {
  const inside = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content)?.[1];
  return (inside ?? content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')).trim();
}

export function parseLine(raw: string, ctx: ParseContext): ParsedRecord[] {
  const record = readRecord(raw, ctx);
  if (!record) return [];
  const line = ctx.line;
  const type = str(record.type);
  if (!type) {
    ctx.unknown++;
    return [];
  }
  if (SKIPPED.has(type)) return [];
  const ts = timeOf(record.created_at, ctx);
  if (type === 'USER_INPUT') {
    waiting.set(ctx, []);
    const text = request(str(record.content) ?? '');
    return text ? [{ t: 'prompt', line, ts, text }] : [];
  }
  if (type === 'PLANNER_RESPONSE') {
    const out: ParsedRecord[] = [];
    const content = str(record.content);
    if (content?.trim()) out.push({ t: 'text', line, ts, text: content });
    const calls: Json[] = Array.isArray(record.tool_calls) ? record.tool_calls : [];
    const queue: string[] = [];
    calls.forEach((call, index) => {
      const name = str(call?.name) ?? '';
      const args = call?.args && typeof call.args === 'object' ? call.args : {};
      const callId = `${record.step_index ?? line}:${index}`;
      queue.push(callId);
      if (name === 'run_command' && typeof args.CommandLine === 'string') {
        out.push({ t: 'run', line, ts, callId, cmd: args.CommandLine, ...(str(args.Cwd) ? { cwd: args.Cwd } : {}) });
        return;
      }
      const patch = editCall(name, args);
      if (patch) {
        out.push({ t: 'edit', line, ts, callId, patch, confirmed: false });
        return;
      }
      if (name === 'read_file' || name === 'view_file') {
        const path = pathOf(args);
        if (path) out.push({ t: 'read', line, ts, path });
        return;
      }
      if (name === 'grep_search' || name === 'find_by_name') {
        const query = str(args.Query) ?? str(args.Pattern);
        if (query) out.push({ t: 'read', line, ts, query, ...(str(args.SearchPath) ? { path: args.SearchPath } : {}) });
      }
    });
    waiting.set(ctx, queue);
    // A reply with no tool calls hands the turn back to the person.
    if (!calls.length && content?.trim()) out.push({ t: 'end', line, ts });
    return out;
  }
  if (type === 'GENERIC') {
    const callId = waiting.get(ctx)?.shift();
    // A result whose call was read before a restart has no call to go with: it is left out.
    if (!callId) return [];
    const exit = typeof record.exit_code === 'number' ? record.exit_code : undefined;
    const status = str(record.status);
    const output = str(record.content);
    return [
      {
        t: 'result',
        line,
        ts,
        callId,
        ok: status === 'DONE' && (exit === undefined || exit === 0) && !record.error,
        ...(exit === undefined ? {} : { exit }),
        ...(output ? { output } : {}),
      },
    ];
  }
  ctx.unknown++;
  return [];
}

/** Session start time from the log's first lines (the conversation list names its project). */
export function sessionHeader(lines: string[]): Header {
  return headerOf(parseLine, lines);
}

export const antigravityParser: LogParser = { agent: 'antigravity', parseLine };
