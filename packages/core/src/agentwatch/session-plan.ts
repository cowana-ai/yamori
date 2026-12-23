// An agent's own plan for a session, read from its log with no model: the task list it keeps as it
// works (each step pending, in progress or done, by its own account) and the plan it wrote in its
// plan mode, when it made one.
//
//   Claude Code   TodoWrite (the whole list each time), TaskCreate and TaskUpdate, or a host's
//                 update_plan tool (a list, then "advance", "done" and "start"); ExitPlanMode's plan
//   Codex         the update_plan call ({ plan: [{ step, status }] }); a <proposed_plan> block
//   Grok          a "plan" update or a todo call with its todos; plan.md beside the log
//   Antigravity   task.md's checkboxes beside the conversation ([x], [/], [ ]); implementation_plan.md
//
// Only the log's last megabytes are read, and a log that has not changed is not read again. When a
// step was done is the time of the record that said so. Nothing here writes anything.
import fs from 'node:fs';
import path from 'node:path';

export interface PlanStep {
  text: string;
  status: 'done' | 'now' | 'left';
  // When the log first said it was done (ms).
  at?: number;
}
export interface SessionPlan {
  steps: PlanStep[];
  // When the list last changed (ms); 0 with no list.
  at: number;
  // The plan it wrote in its plan mode, as it wrote it.
  text?: string;
}

const TAIL = 8 * 1024 * 1024;
const STEPS = 40;
const TEXT = 12_000;
type Json = Record<string, any>;
interface Item {
  id?: string;
  text: string;
  status: PlanStep['status'];
  at?: number;
}

const statusOf = (raw: unknown): PlanStep['status'] => {
  const said = String(raw ?? '').toLowerCase();
  if (/^(completed|complete|done|x)$/.test(said)) return 'done';
  if (/^(in_progress|in-progress|inprogress|active|doing|now|\/)$/.test(said)) return 'now';
  return 'left';
};
const words = (raw: unknown) =>
  String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

function tailOf(file: string): string {
  const size = fs.statSync(file).size;
  const from = Math.max(0, size - TAIL);
  const handle = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(size - from);
    fs.readSync(handle, buffer, 0, buffer.length, from);
    const text = buffer.toString('utf8');
    // A tail starts inside a line: that line is dropped.
    return from ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    fs.closeSync(handle);
  }
}

class List {
  items: Item[] = [];
  at = 0;
  // A step keeps the time it was done across rewrites of the list, by its words.
  private readonly doneAt = new Map<string, number>();
  private stamp(ts: number): void {
    for (const item of this.items) {
      if (item.status !== 'done') {
        delete item.at;
        continue;
      }
      const known = this.doneAt.get(item.text) ?? ts;
      this.doneAt.set(item.text, known);
      if (known) item.at = known;
    }
    this.at = ts || this.at;
  }
  set(rows: unknown, ts: number, text: (row: Json) => unknown): void {
    if (!Array.isArray(rows)) return;
    const next = rows
      .filter((row) => row && typeof row === 'object')
      .map((row: Json) => ({
        ...(row.id != null ? { id: String(row.id) } : {}),
        text: words(text(row)),
        status: statusOf(row.status),
      }))
      .filter((item) => item.text);
    if (!next.length) return;
    this.items = next.slice(0, STEPS);
    this.stamp(ts);
  }
  // A host's "advance": the step in progress is done, the next one left starts.
  advance(ts: number): void {
    if (!this.items.length) return;
    const now = this.items.find((item) => item.status === 'now');
    if (now) now.status = 'done';
    const next = this.items.find((item) => item.status === 'left');
    if (next) next.status = 'now';
    this.stamp(ts);
  }
  mark(index: number, status: PlanStep['status'], ts: number): void {
    const item = this.items[index];
    if (!item) return;
    if (status === 'now') for (const other of this.items) if (other.status === 'now') other.status = 'done';
    item.status = status;
    this.stamp(ts);
  }
  add(text: string, ts: number): void {
    if (!text || this.items.length >= STEPS) return;
    this.items.push({ id: String(this.items.length + 1), text, status: 'left' });
    this.stamp(ts);
  }
  update(id: string, status: unknown, text: unknown, ts: number): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    if (String(status) === 'deleted') this.items.splice(index, 1);
    else {
      const item = this.items[index] as Item;
      if (words(text)) item.text = words(text);
      if (status != null) item.status = statusOf(status);
    }
    this.stamp(ts);
  }
}

const timeOf = (row: Json): number => {
  const raw = row.timestamp ?? row.params?._meta?.agentTimestampMs;
  if (typeof row.timestamp_us === 'number') return Math.floor(row.timestamp_us / 1000);
  if (typeof raw === 'number') return raw < 1e12 ? raw * 1000 : raw;
  return Date.parse(String(raw ?? '')) || 0;
};
const parsed = (raw: unknown): Json => {
  if (raw && typeof raw === 'object') return raw as Json;
  try {
    return JSON.parse(String(raw ?? '')) ?? {};
  } catch {
    return {};
  }
};
const block = (text: string): string => /<proposed_plan>\s*([\s\S]*?)\s*<\/proposed_plan>/.exec(text)?.[1] ?? '';
const fileText = (file: string): string => {
  try {
    return fs.statSync(file).size <= 2 * TAIL ? fs.readFileSync(file, 'utf8').trim() : '';
  } catch {
    return '';
  }
};

function fromLines(agent: string, lines: string[], logPath: string): SessionPlan {
  const list = new List();
  let text = '';
  for (const line of lines) {
    if (!/Todo|Task|plan|todo/.test(line)) continue;
    let row: Json;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = timeOf(row);
    if (agent === 'codex') {
      const payload: Json = row.payload ?? {};
      if (payload.type === 'function_call' && payload.name === 'update_plan')
        list.set(parsed(payload.arguments).plan, ts, (one) => one.step ?? one.content);
      const said =
        payload.type === 'message' && payload.role === 'assistant'
          ? (Array.isArray(payload.content) ? payload.content : []).map((part: Json) => part?.text ?? '').join('\n')
          : payload.type === 'agent_message'
            ? String(payload.message ?? '')
            : '';
      if (said.includes('proposed_plan>')) text = block(said) || text;
      continue;
    }
    if (agent === 'grok') {
      const update: Json = row.params?.update ?? {};
      if (update.sessionUpdate === 'plan') list.set(update.entries, ts, (one) => one.content ?? one.title);
      else if (Array.isArray(update.rawInput?.todos))
        list.set(update.rawInput.todos, ts, (one) => one.content ?? one.title ?? one.text);
      continue;
    }
    // Claude Code, and hosts that give it their own task list tool.
    if (row.type !== 'assistant') continue;
    for (const part of Array.isArray(row.message?.content) ? row.message.content : []) {
      if (part?.type !== 'tool_use' || typeof part.name !== 'string') continue;
      const input: Json = part.input ?? {};
      if (part.name === 'TodoWrite') list.set(input.todos, ts, (one) => one.content ?? one.subject);
      else if (/(^|_)update_plan$/.test(part.name)) {
        if (Array.isArray(input.items)) list.set(input.items, ts, (one) => one.content ?? one.step);
        else if (Array.isArray(input.plan)) list.set(input.plan, ts, (one) => one.step ?? one.content);
        if (input.advance === true) list.advance(ts);
        for (const index of Array.isArray(input.done) ? input.done : []) list.mark(Number(index) - 1, 'done', ts);
        if (Number.isInteger(input.start)) list.mark(Number(input.start) - 1, 'now', ts);
      } else if (part.name === 'TaskCreate') list.add(words(input.subject ?? input.description), ts);
      else if (part.name === 'TaskUpdate')
        list.update(String(input.taskId ?? input.id ?? ''), input.status, input.subject, ts);
      else if (part.name === 'ExitPlanMode' && typeof input.plan === 'string' && input.plan.trim())
        text = input.plan.trim();
    }
  }
  if (agent === 'grok') text = fileText(path.join(path.dirname(logPath), 'plan.md'));
  return {
    steps: list.items.map(({ text: said, status, at }) => ({ text: said, status, ...(at ? { at } : {}) })),
    at: list.at,
    ...(text ? { text: text.slice(0, TEXT) } : {}),
  };
}

// Antigravity keeps the list as a file beside the conversation, not in its log.
function fromBrain(logPath: string): SessionPlan | undefined {
  const at = logPath.split(path.sep).lastIndexOf('brain');
  if (at < 0) return undefined;
  const folder = logPath
    .split(path.sep)
    .slice(0, at + 2)
    .join(path.sep);
  const file = path.join(folder, 'task.md');
  const steps: PlanStep[] = [];
  let changed = 0;
  try {
    changed = fs.statSync(file).mtimeMs;
    for (const line of fileText(file).split('\n')) {
      const found = /^\s*[-*] \[(.)\] (.+)$/.exec(line);
      if (found && steps.length < STEPS)
        steps.push({ text: words(found[2]), status: statusOf(found[1] === ' ' ? '' : found[1]) });
    }
  } catch {
    changed = 0;
  }
  const text = fileText(path.join(folder, 'implementation_plan.md'));
  return steps.length || text
    ? { steps, at: steps.length ? changed : 0, ...(text ? { text: text.slice(0, TEXT) } : {}) }
    : undefined;
}

const KNOWN = new Map<string, { size: number; mtime: number; plan: SessionPlan | undefined }>();

/** The session's task list and plan, or undefined when its log holds neither (or cannot be read). */
export function sessionPlan(agent: string, logPath: string | undefined): SessionPlan | undefined {
  if (!logPath) return undefined;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(logPath);
  } catch {
    return agent === 'antigravity' ? fromBrain(logPath) : undefined;
  }
  // Antigravity's files change apart from its log, so they are read each time (they are small).
  if (agent === 'antigravity') return fromBrain(logPath);
  const known = KNOWN.get(logPath);
  if (known && known.size === stat.size && known.mtime === stat.mtimeMs) return known.plan;
  let plan: SessionPlan | undefined;
  try {
    const found = fromLines(agent, tailOf(logPath).split('\n'), logPath);
    plan = found.steps.length || found.text ? found : undefined;
  } catch {
    plan = undefined;
  }
  if (KNOWN.size > 200) KNOWN.clear();
  KNOWN.set(logPath, { size: stat.size, mtime: stat.mtimeMs, plan });
  return plan;
}
