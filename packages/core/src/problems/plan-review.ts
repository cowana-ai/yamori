// What a plan from an agent's own plan mode decided, and why the agent says so: the commit's
// "You asked / It decided" (assumptions.ts, timeline/digest.ts) for a plan, before any code.
// Read from the session log the plan came from (Claude Code's ExitPlanMode, Codex's
// <proposed_plan>): what you asked before it, what the agent reasoned and said on the way
// (Claude's thinking text and messages, Codex's reasoning summaries and messages), and the plan.
//
// The model ONLY lists: behaviour the plan commits to that the request did not specify (with
// what the request said, one plan line, and the agent's own words), and why the agent says it
// chose a line (one plan line and its own words). Code keeps an item only when its plan line is
// in the plan and its quote in the agent's own words; a quote not found is dropped. With no
// model, the agent's own "I'll assume …" sentences stand alone. Facts only, no verdicts.
//
// One model call per plan, cached outside the repo by the plan's hash
// (~/.yamori/problems/<repo-id>-plans.json): asked once, read many times.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../history/capture.ts';

export interface PlanDecision {
  // What the change will do differently, in plain words.
  behaviour: string;
  // What the request said about it ("You asked for …"), or empty.
  asked: string;
  // The plan's own line that commits to it.
  line: string;
  // The agent's own words about it, or empty.
  quote: string;
}
export interface PlanReason {
  line: string;
  quote: string;
}
export interface PlanReview {
  // Your last request before the plan, short.
  asked: string;
  decided: PlanDecision[];
  reasons: PlanReason[];
  // With no model: the agent's own "I'll assume …" sentences.
  said: string[];
  // Whether a model listed these (false: the code's readings only).
  model: boolean;
}

export interface PlanSession {
  requests: string[];
  reasoning: string[];
  plan: string;
}

// The same hash as the plan reader's (vscode src/project/native-plans.js hashOf).
export const planHash = (text: string) =>
  crypto.createHash('sha256').update(String(text).trim()).digest('hex').slice(0, 16);

const TAIL = 8 * 1024 * 1024;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const proposed = (text: string) => {
  const all = [...String(text || '').matchAll(/<proposed_plan>\s*\n([\s\S]*?)\n\s*<\/proposed_plan>/g)];
  return all.length ? all[all.length - 1]?.[1]?.trim() : undefined;
};
const texts = (content: unknown, kinds: string[]) =>
  Array.isArray(content)
    ? content
        .filter((part) => kinds.includes(part?.type) && typeof part.text === 'string')
        .map((part) => String(part.text))
    : [];

interface Row {
  kind: 'request' | 'reasoning' | 'plan';
  text: string;
}
// A Claude Code log's rows: your prompts, its thinking text and messages, its plans.
function claudeRows(record: any): Row[] {
  const content = record?.message?.content;
  if (record?.type === 'user') {
    if (typeof content === 'string') return content.trim() ? [{ kind: 'request', text: content }] : [];
    // Tool results come back as user records: not a request.
    if (Array.isArray(content) && content.some((part) => part?.type === 'tool_result')) return [];
    return texts(content, ['text']).map((text) => ({ kind: 'request' as const, text }));
  }
  if (record?.type !== 'assistant' || !Array.isArray(content)) return [];
  const rows: Row[] = [];
  for (const part of content) {
    if (part?.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim())
      rows.push({ kind: 'reasoning', text: part.thinking });
    else if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim())
      rows.push({ kind: 'reasoning', text: part.text });
    else if (part?.type === 'tool_use' && part.name === 'ExitPlanMode' && typeof part.input?.plan === 'string')
      rows.push({ kind: 'plan', text: part.input.plan.trim() });
  }
  return rows;
}
// A Codex log's rows: your messages, its reasoning summaries and messages, its plans.
function codexRows(record: any): Row[] {
  const payload = record?.payload ?? {};
  if (record?.type === 'event_msg' && payload.type === 'user_message' && typeof payload.message === 'string')
    return [{ kind: 'request', text: payload.message }];
  if (record?.type !== 'response_item') {
    if (payload.type === 'agent_message' && typeof payload.message === 'string') {
      const plan = proposed(payload.message);
      return plan ? [{ kind: 'plan', text: plan }] : [{ kind: 'reasoning', text: payload.message }];
    }
    return [];
  }
  if (payload.type === 'reasoning')
    return texts(payload.summary, ['summary_text']).map((text) => ({ kind: 'reasoning' as const, text }));
  if (payload.type === 'message') {
    const text = texts(payload.content, ['input_text', 'output_text', 'text']).join('\n');
    if (!text.trim()) return [];
    if (payload.role === 'user')
      return /^<(environment_context|user_instructions)/.test(text.trim()) ? [] : [{ kind: 'request', text }];
    const plan = proposed(text);
    return plan ? [{ kind: 'plan', text: plan }] : payload.role === 'assistant' ? [{ kind: 'reasoning', text }] : [];
  }
  return [];
}

// A Grok log's rows (updates.jsonl): your messages, its thoughts and replies, and its plan when it
// presents one (exit_plan_mode), whose text is the session's plan.md beside the log.
// biome-ignore lint/suspicious/noExplicitAny: a log record is untyped JSON, read field by field.
function grokRows(record: any, planText: () => string | undefined): Row[] {
  const update = record?.params?.update ?? {};
  // biome-ignore lint/suspicious/noExplicitAny: a log record is untyped JSON, read field by field.
  const text = (value: any) => (typeof value?.text === 'string' ? value.text : '');
  if (update.sessionUpdate === 'user_message_chunk')
    return text(update.content).trim() ? [{ kind: 'request', text: text(update.content) }] : [];
  if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')
    return text(update.content).trim() ? [{ kind: 'reasoning', text: text(update.content) }] : [];
  if (update.sessionUpdate === 'tool_call_update' && update.rawInput?.variant === 'ExitPlanMode') {
    const plan = planText();
    return plan?.trim() ? [{ kind: 'plan', text: plan.trim() }] : [];
  }
  return [];
}
// An Antigravity transcript's rows: your request (inside <USER_REQUEST>), its thinking and replies,
// and the implementation plan it wrote for your review.
// biome-ignore lint/suspicious/noExplicitAny: a log record is untyped JSON, read field by field.
function antigravityRows(record: any): Row[] {
  if (record?.type === 'USER_INPUT' && typeof record.content === 'string') {
    const text = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(record.content)?.[1] ?? record.content;
    return text.trim() ? [{ kind: 'request', text }] : [];
  }
  if (record?.type !== 'PLANNER_RESPONSE') return [];
  const rows: Row[] = [];
  for (const value of [record.thinking, record.content])
    if (typeof value === 'string' && value.trim()) rows.push({ kind: 'reasoning', text: value });
  for (const call of Array.isArray(record.tool_calls) ? record.tool_calls : []) {
    const args = call?.args ?? {};
    if (
      /write/.test(String(call?.name)) &&
      /implementation_plan\.md$/.test(String(args.Path ?? args.TargetFile ?? '')) &&
      typeof args.Content === 'string'
    )
      rows.push({ kind: 'plan', text: args.Content.trim() });
  }
  return rows;
}

export type PlanAgent = 'claude' | 'codex' | 'grok' | 'antigravity';

/** The plan's session as read from its log: the requests before it and the reasoning on the way. */
export function planSession(file: string, agent: PlanAgent, hash: string): PlanSession | undefined {
  let raw: string;
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    try {
      const length = Math.min(size, TAIL);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      raw = buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  const rows: Row[] = [];
  // Grok keeps the plan's text in plan.md beside its log, read once.
  let plan: string | undefined | null = null;
  const planFile = () => {
    if (plan === null) {
      try {
        plan = fs.readFileSync(path.join(path.dirname(file), 'plan.md'), 'utf8');
      } catch {
        plan = undefined;
      }
    }
    return plan;
  };
  for (const line of raw.split('\n')) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    rows.push(
      ...(agent === 'codex'
        ? codexRows(record)
        : agent === 'grok'
          ? grokRows(record, planFile)
          : agent === 'antigravity'
            ? antigravityRows(record)
            : claudeRows(record)),
    );
  }
  const at = rows.findIndex((row) => row.kind === 'plan' && planHash(row.text) === hash);
  if (at < 0) return undefined;
  // Since the plan before it (a session can plan more than once).
  let from = at - 1;
  while (from >= 0 && rows[from]?.kind !== 'plan') from--;
  const before = rows.slice(from + 1, at);
  const lastRequest = before.map((row) => row.kind).lastIndexOf('request');
  return {
    requests: before
      .filter((row) => row.kind === 'request')
      .slice(-4)
      .map((row) => clip(row.text.trim(), 1500)),
    // The agent's words after your last request, up to the plan.
    reasoning: before
      .slice(lastRequest + 1)
      .filter((row) => row.kind === 'reasoning')
      .slice(-12)
      .map((row) => clip(row.text.trim(), 2000)),
    plan: rows[at]?.text ?? '',
  };
}

export const PLAN_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['decided', 'reasons'],
  properties: {
    decided: {
      type: 'array',
      maxItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['behaviour', 'asked', 'line', 'quote'],
        properties: {
          behaviour: { type: 'string', maxLength: 220 },
          asked: { type: 'string', maxLength: 160 },
          line: { type: 'string', maxLength: 300 },
          quote: { type: 'string', maxLength: 300 },
        },
      },
    },
    reasons: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['line', 'quote'],
        properties: { line: { type: 'string', maxLength: 300 }, quote: { type: 'string', maxLength: 300 } },
      },
    },
  },
} as const;

/** The model's task: list what the plan decided on its own and the agent's reasons, nothing else. */
export function planReviewTask(session: PlanSession): { prompt: string; schema: typeof PLAN_REVIEW_SCHEMA } {
  return {
    prompt: `A coding agent made a plan for a developer's request, before writing any code. ONLY list two things.
1. decided: behaviour the plan commits to that the request did not specify, that the agent assumed or chose, which would change what the product does (who can do what, prices, limits, defaults, timings, what users see, what happens on errors, what gets removed or kept). Do not list what the request asked for, how the code is organised, file names, refactors, tests or logging. Do not judge whether a decision is good.
   - behaviour: one plain sentence on what the change will do differently, for someone who does not read code. No file names, function names or code.
   - asked: what the request said on this, as "You asked for …" in a few words; empty when it said nothing about it.
   - line: the plan's own line that commits to it, copied exactly from THE PLAN.
   - quote: the agent's own words about this choice, copied exactly from WHAT THE AGENT SAID; empty when it said nothing about it.
2. reasons: why the agent says it chose something in the plan, in its own words: line copied exactly from THE PLAN, quote copied exactly from WHAT THE AGENT SAID. Only reasons it actually gave.
At most 4 decided and 3 reasons. Empty lists are the right answer when there is nothing.

THE REQUEST:
${clip(session.requests.join('\n---\n'), 2500)}

WHAT THE AGENT SAID:
${clip(session.reasoning.join('\n---\n'), 4000)}

THE PLAN:
${clip(session.plan, 4000)}`,
    schema: PLAN_REVIEW_SCHEMA,
  };
}

// Copied text, compared without markdown, spacing or case.
const plain = (text: string) =>
  String(text || '')
    .replace(/[`*_>#]/g, '')
    .replace(/^\s*(?:[-+]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
const one = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
// A full stop, unless it ends in one already (also inside closing quotes: "… closed.").
const sentence = (text: string) => (text && !/[.!?…]["”’')]*$/.test(text) ? `${text}.` : text);
// A plan line as read: without its list number or Markdown marks.
const tidy = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();

/** The model's answer, checked: a plan line must be in the plan, a quote in the agent's words. */
export function parsePlanReview(raw: string, session: PlanSession): Pick<PlanReview, 'decided' | 'reasons'> {
  const plan = plain(session.plan);
  const said = plain(session.reasoning.join('\n'));
  const inPlan = (line: string) => line.length >= 8 && plan.includes(plain(line));
  const inSaid = (quote: string) => quote.length >= 8 && said.includes(plain(quote));
  try {
    const value = JSON.parse(raw);
    const decided: PlanDecision[] = (Array.isArray(value?.decided) ? value.decided : [])
      .map((item: Record<string, unknown>) => {
        const quote = one(item?.quote, 300);
        return {
          behaviour: sentence(one(item?.behaviour, 220)),
          asked: sentence(one(item?.asked, 160)),
          line: one(item?.line, 300),
          quote: inSaid(quote) ? quote : '',
        };
      })
      .filter((item: PlanDecision) => item.behaviour && inPlan(item.line))
      .map((item: PlanDecision) => ({ ...item, line: tidy(item.line) }))
      .slice(0, 4);
    // A reason already shown with a decision (the same words, or part of them) is not said twice.
    const shown = decided.map((item) => plain(item.quote)).filter(Boolean);
    const repeated = (quote: string) =>
      shown.some((text) => text.includes(plain(quote)) || plain(quote).includes(text));
    const reasons: PlanReason[] = (Array.isArray(value?.reasons) ? value.reasons : [])
      .map((item: Record<string, unknown>) => ({ line: one(item?.line, 300), quote: one(item?.quote, 300) }))
      .filter((item: PlanReason) => inPlan(item.line) && inSaid(item.quote) && !repeated(item.quote))
      .map((item: PlanReason) => ({ ...item, line: tidy(item.line) }))
      .slice(0, 3);
    return { decided, reasons };
  } catch {
    return { decided: [], reasons: [] };
  }
}

// With no model: the agent's own words that say it assumed or chose something.
const CUE =
  /\b(?:I(?:'ll| will)? assume|assuming|I(?:'ll| will) default|by default,? I|I(?:'ll| will)? go with|I chose|I'm choosing|(?:the user|you) (?:didn't|did not) (?:say|specify|mention))\b/i;
export function readPlanSaid(session: PlanSession): string[] {
  const out: string[] = [];
  for (const text of session.reasoning)
    for (const piece of text.split(/(?<=[.!?])\s+|\n+/)) {
      const words = piece.replace(/\s+/g, ' ').trim();
      if (words.length >= 12 && words.length <= 300 && CUE.test(words) && !out.includes(words)) out.push(words);
    }
  return out.slice(0, 3);
}

/** What each plan's review listed (by the plan's hash), outside the repo. */
export class PlanReviewStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    const home = options.home ?? process.env.YAMORI_HOME ?? path.join(os.homedir(), '.yamori');
    this.file = path.join(home, 'problems', `${repoId(root)}-plans.json`);
  }
  private all(): Record<string, PlanReview> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      return {};
    }
  }
  get(hash: string): PlanReview | undefined {
    return this.all()[hash];
  }
  set(hash: string, review: PlanReview): void {
    const data = this.all();
    data[hash] = review;
    const keys = Object.keys(data);
    for (const old of keys.slice(0, Math.max(0, keys.length - 100))) delete data[old];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`);
  }
}

/**
 * A plan's review: cached by its hash; else read from its session log, the model's checked
 * list when `ask` is given (the map's own AI CLI), else the code's readings only. Undefined
 * when the plan's log cannot be read.
 */
export async function reviewPlan({
  root,
  native,
  ask,
  home,
}: {
  root: string;
  native: { agent: PlanAgent; hash: string; file?: string };
  ask?: (prompt: string, schema: object) => Promise<string>;
  home?: string;
}): Promise<PlanReview | undefined> {
  const store = new PlanReviewStore(root, home ? { home } : {});
  const cached = store.get(native.hash);
  if (cached) return cached;
  if (!native.file) return undefined;
  const session = planSession(native.file, native.agent, native.hash);
  if (!session) return undefined;
  const asked = clip((session.requests.at(-1) ?? '').replace(/\s+/g, ' ').trim(), 300);
  const said = readPlanSaid(session);
  let found: Pick<PlanReview, 'decided' | 'reasons'> = { decided: [], reasons: [] };
  let model = false;
  if (ask) {
    try {
      const task = planReviewTask(session);
      found = parsePlanReview(await ask(task.prompt, task.schema), session);
      model = true;
    } catch {
      /* The code's readings stand alone (not cached: the model is asked again next time). */
    }
  }
  const review: PlanReview = { asked, ...found, said, model };
  // Only a model's list is kept: the code's readings are read again (the model may come later).
  if (model) store.set(native.hash, review);
  return review;
}
