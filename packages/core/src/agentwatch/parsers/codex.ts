// Codex session logs (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl): {timestamp, type,
// payload} per line. Current Codex runs tools from a script ("exec"), and reports each
// finished command and file change as an `item_completed` event with its result in the
// same record; that is what this reads. The older per-call events (exec_command_end,
// patch_apply_begin/end, user_message, agent_message) are read too. Pure, never throws.
import type { FilePatch, LogParser, ParseContext, ParsedRecord } from '../types.ts';
import { hunkFromContent, parseUnifiedDiff } from './diff.ts';
import { type Header, headerOf, type Json, readRecord, str, textOf, timeOf } from './record.ts';

// 2: logs read again so Yamori's chat-panel prompts keep only the person's question.
export const CODEX_PARSER_VERSION = 2;

// Top-level records and event_msg payloads that carry nothing Agent Watch uses.
const SKIPPED_TYPES = new Set(['response_item', 'token_usage_record', 'world_state', 'compacted', 'retained_context']);
const SKIPPED_EVENTS = new Set([
  'token_count',
  'task_started',
  'thread_settings_applied',
  'turn_aborted',
  'agent_reasoning',
  'agent_reasoning_raw_content',
  'agent_reasoning_section_break',
  'exec_command_begin',
  'exec_command_output_delta',
  'mcp_tool_call_begin',
  'mcp_tool_call_end',
  'web_search_begin',
  'web_search_end',
  'turn_diff',
  'plan_update',
  'entered_review_mode',
  'exited_review_mode',
  'item_started',
  'item_updated',
  'background_event',
  'stream_error',
  'error',
]);
const SKIPPED_ITEMS = new Set([
  'Reasoning',
  'Extension',
  'McpToolCall',
  'ImageView',
  'ContextCompaction',
  'Plan',
  'WebSearch',
  'TodoList',
]);

// "file:///repo" or "/repo".
function pathOf(value: unknown): string | undefined {
  const text = str(value);
  if (!text) return undefined;
  if (!text.startsWith('file://')) return text;
  try {
    return decodeURIComponent(new URL(text).pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
  } catch {
    return text.slice('file://'.length);
  }
}

// ["/bin/zsh", "-lc", "<cmd>"] is the command the agent wrote; anything else is argv.
function commandOf(command: unknown): string | undefined {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command) || !command.length) return undefined;
  const parts = command.map(String);
  if (parts.length === 3 && /(?:^|\/)(?:ba|z|da)?sh$/.test(parts[0] ?? '') && /^-l?c$/.test(parts[1] ?? ''))
    return parts[2];
  return parts.map((part) => (/^[\w./:=@%+-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`)).join(' ');
}

// One FileChange / patch_apply_begin `changes` map: {path: change}.
function changePatches(changes: unknown): FilePatch[] {
  if (!changes || typeof changes !== 'object') return [];
  return Object.entries(changes as Record<string, Json>).flatMap(([path, change]): FilePatch[] => {
    if (!change || typeof change !== 'object') return [];
    // Newer: {type, unified_diff, move_path, content}. Older: {add: {content}} etc.
    const kind = str(change.type) ?? Object.keys(change).find((key) => ['add', 'delete', 'update'].includes(key));
    const body = change.type ? change : (change[kind ?? ''] ?? {});
    if (kind === 'add') return [{ path, op: 'write', hunks: [hunkFromContent(str(body.content) ?? '')] }];
    if (kind === 'delete') {
      const removed = hunkFromContent(str(body.content) ?? '');
      return [
        {
          path,
          op: 'delete',
          hunks: removed.added.length
            ? [
                {
                  oldStart: 1,
                  oldLines: removed.added.length,
                  newStart: 0,
                  newLines: 0,
                  removed: removed.added,
                  added: [],
                },
              ]
            : [],
        },
      ];
    }
    if (kind === 'update') {
      const to = str(body.move_path);
      return [
        {
          path,
          op: to ? 'rename' : 'patch',
          hunks: parseUnifiedDiff(str(body.unified_diff) ?? ''),
          ...(to ? { to } : {}),
        },
      ];
    }
    return [];
  });
}

function item(payload: Json, line: number, ts: number, ctx: ParseContext): ParsedRecord[] {
  const it = payload.item;
  const type = str(it?.type);
  if (!type) {
    ctx.missing++;
    return [];
  }
  if (type === 'UserMessage') {
    const text = textOf(it.content, new Set(['text']));
    return text.trim() ? [{ t: 'prompt', line, ts, text }] : [];
  }
  if (type === 'AgentMessage') {
    const text = textOf(it.content);
    return text.trim() ? [{ t: 'text', line, ts, text }] : [];
  }
  if (type === 'CommandExecution') {
    const cmd = commandOf(it.command);
    if (!cmd) {
      ctx.missing++;
      return [];
    }
    const cwd = pathOf(it.cwd);
    return [
      {
        t: 'run',
        line,
        ts,
        cmd,
        done: true,
        ...(typeof it.exit_code === 'number' ? { exit: it.exit_code } : {}),
        ...(str(it.aggregated_output) ? { output: it.aggregated_output } : {}),
        ...(cwd ? { cwd } : {}),
      },
    ];
  }
  if (type === 'FileChange') {
    if (it.status !== 'completed') return [];
    return changePatches(it.changes).map((patch) => ({ t: 'edit', line, ts, patch, confirmed: true }));
  }
  if (!SKIPPED_ITEMS.has(type)) ctx.unknown++;
  return [];
}

export function parseLine(raw: string, ctx: ParseContext): ParsedRecord[] {
  const record = readRecord(raw, ctx);
  if (!record) return [];
  const line = ctx.line;
  const type = str(record.type);
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : undefined;
  if (type === 'session_meta' && payload) {
    const ts = timeOf(payload.timestamp ?? record.timestamp, ctx);
    const sessionId = str(payload.id) ?? str(payload.session_id);
    const cwd = pathOf(payload.cwd);
    if (!sessionId || !cwd) ctx.missing++;
    return [
      {
        t: 'meta',
        line,
        ts,
        ...(sessionId ? { sessionId } : {}),
        ...(cwd ? { cwd } : {}),
        ...(str(payload.git?.branch) ? { branch: payload.git.branch } : {}),
      },
    ];
  }
  if (type === 'turn_context' && payload) {
    const cwd = pathOf(payload.cwd);
    return cwd ? [{ t: 'meta', line, cwd }] : [];
  }
  if (type && SKIPPED_TYPES.has(type)) return [];
  if (type !== 'event_msg' || !payload) {
    ctx.unknown++;
    return [];
  }
  const kind = str(payload.type) ?? '';
  const ts = timeOf(record.timestamp, ctx);
  if (kind === 'item_completed') return item(payload, line, ts, ctx);
  if (kind === 'task_complete') return [{ t: 'end', line, ts }];
  if (kind === 'user_message') {
    const text = str(payload.message) ?? '';
    return text.trim() ? [{ t: 'prompt', line, ts, text }] : [];
  }
  if (kind === 'agent_message') {
    const text = str(payload.message) ?? '';
    return text.trim() ? [{ t: 'text', line, ts, text }] : [];
  }
  if (kind === 'exec_command_end') {
    const cmd = commandOf(payload.command);
    if (!cmd) {
      ctx.missing++;
      return [];
    }
    const output =
      str(payload.aggregated_output) ??
      [payload.stdout, payload.stderr].filter((part) => typeof part === 'string' && part).join('\n');
    const cwd = pathOf(payload.cwd);
    return [
      {
        t: 'run',
        line,
        ts,
        cmd,
        done: true,
        ...(str(payload.call_id) ? { callId: payload.call_id } : {}),
        ...(typeof payload.exit_code === 'number' ? { exit: payload.exit_code } : {}),
        ...(output ? { output } : {}),
        ...(cwd ? { cwd } : {}),
      },
    ];
  }
  if (kind === 'patch_apply_begin') {
    const callId = str(payload.call_id);
    if (!callId) {
      ctx.missing++;
      return [];
    }
    return changePatches(payload.changes).map((patch) => ({ t: 'edit', line, ts, callId, patch, confirmed: false }));
  }
  if (kind === 'patch_apply_end') {
    const callId = str(payload.call_id);
    if (!callId) {
      ctx.missing++;
      return [];
    }
    return [{ t: 'result', line, ts, callId, ok: payload.success === true }];
  }
  if (!SKIPPED_EVENTS.has(kind)) ctx.unknown++;
  return [];
}

/** Session id, cwd, branch and start time from the log's first lines. */
export function sessionHeader(lines: string[]): Header {
  return headerOf(parseLine, lines);
}

export const codexParser: LogParser = { agent: 'codex', parseLine };
