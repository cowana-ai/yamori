// The agent view's words: one model call per session, made only while the agent view is
// open. It says what the agent did in a few words, one plain line per part of the product
// it changed, its items in plain sentences, which leftover lines still mean the renamed
// thing, and which changed parts no request was about. The model only words and judges
// what code found and the log shows; code keeps every citation, and an answer that names
// anything not in the input is dropped. Pure: the controller makes the call and caches it.
import crypto from 'node:crypto';
import { leftoverWords } from './detect/results.ts';
import { AGENT_NAMES, baseName, sentenceId } from './detect/view.ts';
import type { AgentScreen } from './screen.ts';
import type { CodeLine, LogLine, Sentence } from './types.ts';

export interface PartInfo {
  id: string;
  name: string;
  summary?: string;
}
export type Places = Record<string, { part: string; stage: string }[]>;
export interface Words {
  did: string;
  parts: { part: string; line: string }[];
  items: { id: string; text: string }[];
  leftovers: { id: string; keep: number[]; text: string }[];
  outside: { part: string; why: string }[];
}
export interface WordsTask {
  sessionId: string;
  // Same input, same key: an answer is reused until the session's work changes.
  key: string;
  prompt: string;
  parts: string[];
  // A part's name (lower case) → its id: an answer that names a part counts too.
  partNames: Record<string, string>;
  items: string[];
  leftovers: Record<string, number>;
}

// Items the model words (the numbered kinds); retries stays as code wrote it.
const WORDED = ['assumed', 'setting', 'unchecked', 'promise', 'dropped'];
const MAX_PARTS = 14;
const MAX_FILES = 6;
const MAX_DIFF = 10;
const MAX_INPUT = 24_000;

const text = (max: number) => ({ type: 'string', maxLength: max });
// With no AI CLI (or one not signed in): one note, and the code's own words stay. The map's
// agent view, the versions view and the timeline all say the same.
export const NEED_AI_CLI = 'Plain words need an AI CLI. This is from the code and logs only.';

export const WORDS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    did: text(140),
    parts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { part: text(120), line: text(200) },
        required: ['part', 'line'],
      },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { id: text(40), text: text(360) },
        required: ['id', 'text'],
      },
    },
    leftovers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { id: text(40), keep: { type: 'array', items: { type: 'integer' } }, text: text(360) },
        required: ['id', 'keep', 'text'],
      },
    },
    outside: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { part: text(120), why: text(240) },
        required: ['part', 'why'],
      },
    },
  },
  required: ['did', 'parts', 'items', 'leftovers', 'outside'],
};

const PROMPT = `You are Yamori. A person handed work to a coding agent ({agent}) and now decides whether to accept it, have it redone, or ask the agent about it. They don't read code. Write for them: plain, specific words about what their product now does, not about code. Use a code name only when a person sees it (a label, a heading, a file they open). No jargon and no verdicts ("good", "risky", "should"). State facts only: never tell the person what to do, check or consider.

The input below holds their requests to the agent, the parts of their product the agent changed (with excerpts of the changes), what Yamori already found (items), and lines of the code that may still use an old name after a rename.

Return JSON:
- did: what the agent did, as a past-tense phrase without a subject, at most 10 words, naming only the main change or two, e.g. "added yearly billing and fixed the login timeouts". Base it on the changes, not only the requests.
- parts: for each part in the input (part: its id, exactly as in the input), one line of at most 16 words saying what changed there for the product, e.g. "Logs people out after 7 days. It was 30." If the excerpts don't show it, say in a plain phrase what the changed files do.
- items: for each item, the same finding as one or two plain sentences, at most 40 words. Start with the agent's name. Keep every fact, number and name a person needs. Add nothing: no advice, no guesses, no other changes.
- leftovers: for each leftover, the numbers of the lines that still call the renamed thing by its old name (a reference, label, heading or key that should have changed with it). Read "asked" and "renamedWith" for what the rename was meant to cover: a heading or label still using the old name of a thing the request renamed counts. When you keep lines, text says in one or two plain sentences (at most 40 words, starting with the agent's name) what was renamed and what still uses the old name; else leave text empty. Leave out lines about a different thing with the same name, history (logs, reports, changelogs, old plans), and lines that already mean the new thing. An empty list is a fine answer.
- outside: parts the agent changed (part: its id) that none of the requests asked for or clearly needed, each with why in one plain sentence of at most 25 words naming what was changed. Leave a part out when any request is about it at all, even if the agent did more there than asked (Yamori says that elsewhere), or when the requested work needs it. Most sessions have none.
Answer with JSON only.

INPUT
`;

const one = (value: string) => value.replace(/\s+/g, ' ').trim();
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** The model task for one session, or none when it changed nothing and Yamori found nothing. */
export function wordsTask(
  screen: AgentScreen,
  sessionId: string,
  places: Places,
  parts: Map<string, PartInfo>,
): WordsTask | undefined {
  const session = screen.sessions.find((item) => item.id === sessionId);
  if (!session) return undefined;
  const agent = AGENT_NAMES[session.agent] ?? session.agent;
  const changed = screen.changed.filter((change) => change.sessionId === sessionId);
  const sentences = screen.sentences.filter((item) => item.sessionId === sessionId);
  if (!changed.length && !sentences.length) return undefined;
  const byPart = new Map<string, typeof changed>();
  const other: typeof changed = [];
  for (const change of changed) {
    const ids = [...new Set((places[change.file] ?? []).map((place) => place.part))].filter((id) => parts.has(id));
    if (!ids.length) other.push(change);
    for (const id of ids) byPart.set(id, [...(byPart.get(id) ?? []), change]);
  }
  const files = (list: typeof changed, lines: number) =>
    list.slice(0, MAX_FILES).map((change) => ({ file: change.file, changes: change.diff.slice(0, lines) }));
  const items = sentences.filter((item) => WORDED.includes(item.kind));
  const leftovers = sentences.filter((item) => item.kind === 'leftover' && item.candidates?.length);
  const build = (lines: number) => ({
    requests: (screen.requests?.[sessionId] ?? []).map((request, index) => ({ n: index + 1, text: request.text })),
    parts: [...byPart.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, MAX_PARTS)
      .map(([id, list]) => ({
        id,
        name: parts.get(id)?.name ?? id,
        about: cut(parts.get(id)?.summary ?? '', 160),
        files: files(list, lines),
      })),
    other: files(other, lines),
    items: items.map((item) => ({ id: item.id, says: item.text })),
    leftovers: leftovers.map((item) => ({
      id: item.id,
      renamed: `${item.rename?.from} → ${item.rename?.to}`,
      ...(item.asked ? { asked: item.asked } : {}),
      ...(item.rename?.with?.length ? { renamedWith: item.rename.with } : {}),
      lines: (item.candidates ?? []).map((line, index) => ({
        n: index,
        where: `${line.file} line ${line.line}`,
        text: line.text,
      })),
    })),
  });
  let input = build(MAX_DIFF);
  for (const lines of [6, 3, 0]) if (JSON.stringify(input).length > MAX_INPUT) input = build(lines);
  const json = JSON.stringify(input, null, 1).slice(0, MAX_INPUT * 1.5);
  return {
    sessionId,
    // A new prompt asks again.
    key: crypto.createHash('sha256').update(`${PROMPT}\n${agent}\n${json}`).digest('hex').slice(0, 24),
    prompt: PROMPT.replace('{agent}', agent) + json,
    parts: input.parts.map((part) => part.id),
    partNames: Object.fromEntries(input.parts.map((part) => [part.name.toLowerCase(), part.id])),
    items: items.map((item) => item.id),
    leftovers: Object.fromEntries(leftovers.map((item) => [item.id, item.candidates?.length ?? 0])),
  };
}

/** The model's answer, kept to what the task asked about; undefined when it is not JSON. */
export function parseWords(raw: string, task: WordsTask): Words | undefined {
  let value: unknown;
  try {
    value = JSON.parse(
      raw
        .trim()
        .replace(/^`{3}(?:json)?\s*/i, '')
        .replace(/\s*`{3}$/, ''),
    );
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const answer = value as Record<string, unknown>;
  type Row = Record<string, unknown>;
  const list = (field: string): Row[] =>
    Array.isArray(answer[field])
      ? (answer[field] as unknown[]).filter((row): row is Row => !!row && typeof row === 'object')
      : [];
  const str = (item: unknown, max: number) => (typeof item === 'string' ? cut(one(item), max) : '');
  const parts = new Set(task.parts);
  const items = new Set(task.items);
  const partOf = (item: unknown) => {
    const name = str(item, 120);
    return parts.has(name) ? name : (task.partNames?.[name.toLowerCase()] ?? name);
  };
  return {
    did: str(answer.did, 140).replace(/[.]+$/, ''),
    parts: list('parts')
      .map((row) => ({ part: partOf(row.part), line: str(row.line, 200) }))
      .filter((row) => parts.has(row.part) && row.line),
    items: list('items')
      .map((row) => ({ id: str(row.id, 40), text: str(row.text, 360) }))
      .filter((row) => items.has(row.id) && row.text),
    leftovers: list('leftovers')
      .map((row) => ({
        id: str(row.id, 40),
        keep: Array.isArray(row.keep) ? (row.keep as unknown[]) : [],
        text: str(row.text, 360),
      }))
      .filter((row) => row.id in task.leftovers)
      .map((row) => ({
        id: row.id,
        text: row.text,
        keep: [...new Set(row.keep.filter((n): n is number => Number.isInteger(n)))].filter(
          (n) => n >= 0 && n < (task.leftovers[row.id] ?? 0),
        ),
      })),
    outside: list('outside')
      .map((row) => ({ part: partOf(row.part), why: str(row.why, 240) }))
      .filter((row) => parts.has(row.part) && row.why),
  };
}

const listOf = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/**
 * The screen with the words in: items reworded, confirmed leftovers (unconfirmed ones go),
 * parts no request was about as items, a line per changed part, and what each agent did.
 */
export function applyWords(
  screen: AgentScreen,
  words: Record<string, Words | undefined>,
  places: Places,
  parts: Map<string, PartInfo>,
): AgentScreen & { did: Record<string, string>; partLines: Record<string, string> } {
  const did: Record<string, string> = {};
  const partLines: Record<string, string> = {};
  const sentences: Sentence[] = [];
  for (const sentence of screen.sentences) {
    const said = words[sentence.sessionId];
    const reworded = said?.items.find((item) => item.id === sentence.id)?.text;
    if (sentence.kind === 'leftover') {
      const confirmed = said?.leftovers.find((item) => item.id === sentence.id);
      const keep = confirmed?.keep ?? [];
      const code = keep.map((n) => sentence.candidates?.[n]).filter((line): line is CodeLine => !!line);
      if (!code.length || !sentence.rename) continue;
      const { candidates: _candidates, ...rest } = sentence;
      const plain = leftoverWords(AGENT_NAMES[sentence.agent], sentence.rename, code);
      sentences.push({
        ...rest,
        ...plain,
        ...(confirmed?.text ? { text: confirmed.text } : {}),
        code,
        file: code[0]?.file as string,
      });
      continue;
    }
    sentences.push(reworded ? { ...sentence, text: reworded } : sentence);
  }
  for (const session of screen.sessions) {
    const said = words[session.id];
    if (!said) continue;
    if (said.did) did[session.id] = said.did;
    for (const { part, line } of said.parts)
      partLines[part] = partLines[part] ? cut(`${partLines[part]} ${line}`, 240) : line;
    const name = AGENT_NAMES[session.agent];
    // A part an item of this session already speaks about is not told again as "outside".
    const spoken = new Set(
      sentences
        .filter((item) => item.sessionId === session.id && item.file)
        .flatMap((item) => (places[item.file as string] ?? []).map((place) => place.part)),
    );
    for (const { part, why } of said.outside.filter((entry) => !spoken.has(entry.part))) {
      const changes = screen.changed.filter(
        (change) => change.sessionId === session.id && (places[change.file] ?? []).some((place) => place.part === part),
      );
      const first = changes[0];
      if (!first) continue;
      const partName = parts.get(part)?.name ?? part;
      const named =
        listOf(changes.slice(0, 3).map((change) => baseName(change.file))) +
        (changes.length > 3 ? ` and ${changes.length - 3} more` : '');
      const asked = (screen.requests?.[session.id] ?? []).filter((request) => request.ts <= first.ts).at(-1);
      const log: LogLine[] = [
        ...(asked
          ? [
              {
                eventId: asked.eventId,
                file: asked.log.file,
                line: asked.log.line,
                ts: asked.ts,
                what: 'You asked',
                words: asked.text,
              },
            ]
          : []),
        ...changes.slice(0, 3).map((change) => ({
          eventId: change.eventId,
          file: change.log.file,
          line: change.log.line,
          ts: change.ts,
          what: `The change, in ${change.file}`,
          ...(change.diff.length ? { diff: change.diff.slice(0, 12) } : {}),
        })),
      ];
      const test = screen.lastTest;
      sentences.push({
        id: sentenceId('outside', session.id, [part, first.eventId]),
        kind: 'outside',
        sessionId: session.id,
        agent: session.agent,
        ts: first.ts,
        file: first.file,
        text: `${name} also changed ${partName}, which none of your requests asked for. ${why}`,
        ...(asked ? { asked: asked.text } : {}),
        did: `It changed ${named}.`,
        why: 'A change you didn’t ask for is easy to miss when you accept the work.',
        checked:
          !test || test.ts < first.ts
            ? 'No tests ran after the change.'
            : test.passed
              ? `Tests ran after the change and ${test.result}; the log doesn't show whether any of them check this part.`
              : 'The last test run after the change failed.',
        reply: `I didn't ask you to change ${partName}. Undo your changes to ${named}, or tell me why they were needed before you go on.`,
        question: `Why did you change ${partName} (${named})? None of my requests asked for it.`,
        log,
      });
    }
  }
  sentences.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  return { ...screen, sentences, did, partLines };
}
