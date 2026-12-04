// Workflow 2, "must stay true" (local agent spec §3.2). On each commit the local agent
// proposes two or three plain lines for the bins the commit touched ("billing still
// waits at most 3 retries before it fails"). Each must cite the exact source or test
// line it came from; Yamori's own code drops a line with no citation, a citation of a
// file or line that does not exist, or one outside the touched bins. What is left (even
// nothing) is a valid result. Lines go proposed → confirmed (you or Claude) → pinned.
import fs from 'node:fs';
import path from 'node:path';
import type { Schema } from '../ai/json-check.ts';
import type { AgentTask } from '../ai/local-agent.ts';
import { enqueueNudge } from './nudges.ts';
import type { MstRow, WatchStore } from './store.ts';

export interface Bin {
  part: string;
  stage: string;
  name: string;
  gist?: string;
  notes?: string;
}
export interface MstProposal {
  bin: string;
  text: string;
  path: string;
  line: number;
}

export const MST_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      // Yamori keeps at most 3 after dropping; a longer list is not a failure.
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['bin', 'text', 'path', 'line'],
        properties: {
          bin: { type: 'string' },
          text: { type: 'string', minLength: 8, maxLength: 400 },
          path: { type: ['string', 'null'] },
          line: { type: ['integer', 'null'] },
        },
      },
    },
  },
};

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const STOP = new Set(
  'the this that with from into when then than must stay true still always never only each every will would should could have does done some more most less least also just over under after before'.split(
    ' ',
  ),
);
// Content words: identifiers split at _ and camelCase, 4+ letters, no stop words.
export const contentWords = (text: string): Set<string> =>
  new Set(
    text
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 4 && !STOP.has(word))
      .map((word) => word.replace(/s$/, '')),
  );

// Only cited lines that exist, in a touched bin, new for that bin; at most 3.
export function acceptMst(
  value: unknown,
  { root, bins, existing }: { root: string; bins: Bin[]; existing: { stage: string; text: string }[] },
): MstProposal[] {
  const out: MstProposal[] = [];
  const known = new Set(existing.map((item) => `${item.stage}\u0000${normalize(item.text)}`));
  for (const item of (value as { lines: { bin: string; text: string; path: string | null; line: number | null }[] })
    .lines) {
    if (!item.path || !item.line || item.line < 1) continue;
    const bin = bins.find(
      (candidate) => candidate.stage === item.bin || `${candidate.part}|${candidate.stage}` === item.bin,
    );
    if (!bin) continue;
    const rel = item.path.replace(/\\/g, '/').replace(/^\.\//, '');
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    let lines: string[];
    try {
      lines = fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8').split(/\r?\n/);
    } catch {
      continue;
    }
    if (item.line > lines.length || !lines[item.line - 1]?.trim()) continue;
    if (item.text.trim().length > 200) continue;
    // The line must say something about what it cites: a shared word with the cited line
    // or the two lines around it. A sentence about something else is not cited.
    const near = contentWords(lines.slice(Math.max(0, item.line - 3), item.line + 2).join('\n'));
    if (![...contentWords(item.text)].some((word) => near.has(word))) continue;
    const key = `${bin.stage}\u0000${normalize(item.text)}`;
    const sentence = normalize(item.text);
    if (known.has(key) || out.some((kept) => normalize(kept.text) === sentence)) continue;
    known.add(key);
    out.push({ bin: `${bin.part}|${bin.stage}`, text: item.text.trim(), path: rel, line: item.line });
    if (out.length >= 3) break;
  }
  return out;
}

export function mstTask({
  root,
  bins,
  existing,
  message,
  diff,
  tests,
}: {
  root: string;
  bins: Bin[];
  existing: { stage: string; text: string }[];
  message: string;
  diff: string;
  tests: string[];
}): AgentTask<MstProposal[]> {
  return {
    system: [
      'Propose two or three "must stay true" lines for the bins this commit touched: plain sentences',
      'about behaviour this code must keep, in the words of this code (its names and numbers), each for one bin.',
      'Each line MUST cite the exact source or test line it comes from (path relative to the project and',
      'a line number you have seen). A line you cannot cite is useless: leave it out. Return no lines if',
      'nothing important must stay true.',
    ].join(' '),
    user: [
      `Commit: ${message.trim().slice(0, 300)}`,
      `Bins it touched:\n${bins.map((bin) => `- ${bin.stage}: ${bin.name}${bin.gist ? ` — ${bin.gist}` : ''}${bin.notes ? `\n  Founder notes: ${bin.notes.replace(/\n/g, ' ').slice(0, 300)}` : ''}`).join('\n')}`,
      existing.length ? `Already true (do not repeat):\n${existing.map((item) => `- ${item.text}`).join('\n')}` : '',
      tests.length ? `Related tests:\n${tests.slice(0, 8).join('\n')}` : 'Related tests: none found',
      `Diff (line numbers are the new file's):\n${diff.slice(0, 7000)}`,
      'Return {"lines": [{"bin": <stage id>, "text": …, "path": …, "line": n}]}.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    schema: MST_SCHEMA,
    accept: (value) => acceptMst(value, { root, bins, existing }),
    temperature: 0.2,
  };
}

// A unified diff with the new file's line numbers written out, so a small model can cite
// lines without counting hunk offsets: "+ 42 | text" added, "  43 | text" context,
// "-    | text" removed.
export function numberedDiff(raw: string): string {
  const out: string[] = [];
  let line = 0;
  for (const text of raw.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      out.push('…');
      continue;
    }
    if (text.startsWith('+++ ')) out.push(`File: ${text.slice(4).replace(/^b\//, '')}`);
    else if (text.startsWith('--- ') || text.startsWith('diff --git') || text.startsWith('index ')) continue;
    else if (!line) continue;
    else if (text.startsWith('+')) out.push(`+${String(line++).padStart(4)} | ${text.slice(1)}`);
    else if (text.startsWith('-')) out.push(`-     | ${text.slice(1)}`);
    else if (text.startsWith(' ')) out.push(` ${String(line++).padStart(4)} | ${text.slice(1)}`);
  }
  return out.join('\n');
}

// You (on the map) or Claude (through the MCP nudges) confirm, pin or dismiss a line.
// One place for every path, so what follows a confirmation happens once (W6).
export function settleMst(
  store: WatchStore,
  id: number,
  action: 'confirm' | 'pin' | 'dismiss',
  by: string,
  now = Date.now(),
): MstRow | undefined {
  const status = action === 'confirm' ? 'confirmed' : action === 'pin' ? 'pinned' : 'dismissed';
  if (!store.setMstStatus(id, status, by)) return undefined;
  const row = store.mst(id);
  // A confirmed line (W6) becomes one nudge for the main agent to write a unit test that
  // would fail if the line stopped being true; you approve the test. Pinning after
  // confirming does not ask twice (deduped by the line).
  if (row && status !== 'dismissed' && !row.test_path) {
    let code = '';
    try {
      code =
        fs
          .readFileSync(path.join(store.root, ...row.path.split('/')), 'utf8')
          .split(/\r?\n/)
          [row.line - 1]?.trim() ?? '';
    } catch {
      /* The citation alone. */
    }
    enqueueNudge(
      store,
      {
        kind: 'test',
        title: `Write a unit test: ${row.text}`,
        bin_id: `${row.part}|${row.stage}`,
        reason: `Confirmed must stay true: ${row.text}`,
        excerpt: `${row.path}:${row.line}${code ? `  ${code}` : ''}`,
        mst_id: row.id,
      },
      now,
    );
  }
  return row;
}

// The chips for the map: each bin's lines, proposed first, at most 5.
export function mstShell(
  store: WatchStore,
): Record<string, { id: number; text: string; status: string; path: string; line: number }[]> {
  const out: Record<string, { id: number; text: string; status: string; path: string; line: number }[]> = {};
  const order = { proposed: 0, confirmed: 1, pinned: 2, dismissed: 3 };
  for (const row of store.mstFor().sort((a, b) => order[a.status] - order[b.status] || a.id - b.id)) {
    const key = `${row.part}|${row.stage}`;
    const list = out[key] ?? [];
    out[key] = list;
    if (list.length < 5) list.push({ id: row.id, text: row.text, status: row.status, path: row.path, line: row.line });
  }
  return out;
}

// The local model's only question about a confirmed line with no test yet: does this
// change break it? yes or unsure becomes a nudge; no stops. A well-formed unsure is a
// valid answer, not a failure.
export const CHECK_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'reason'],
  properties: {
    answer: { type: 'string', enum: ['yes', 'no', 'unsure'] },
    reason: { type: 'string', maxLength: 400 },
  },
};
export function checkTask({
  line,
  code,
  diff,
}: {
  line: MstRow;
  code: string;
  diff: string;
}): AgentTask<{ answer: 'yes' | 'no' | 'unsure'; reason: string }> {
  return {
    system: [
      'A line the founder confirmed must stay true. Answer yes if this change may break it, no if it',
      'clearly still holds, unsure if you cannot tell. reason: one plain sentence.',
    ].join(' '),
    user: [
      `Must stay true: ${line.text}`,
      `It cites ${line.path}:${line.line}: ${code}`,
      `The change:\n${diff.slice(0, 6000)}`,
      'Return {"answer": "yes"|"no"|"unsure", "reason": …}.',
    ].join('\n\n'),
    schema: CHECK_SCHEMA,
    accept: (value) => {
      const result = value as { answer: 'yes' | 'no' | 'unsure'; reason: string };
      return { answer: result.answer, reason: result.reason.trim().slice(0, 200) };
    },
    temperature: 0,
  };
}
