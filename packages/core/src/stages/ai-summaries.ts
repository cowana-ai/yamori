// A short summary of what one AI call is told, by the map's cheap model (the user's AI CLI):
// 3 to 6 points in plain words, each pointing at the lines of the instructions it comes from.
// Asked when a card opens, only in a trusted folder; kept outside the repo by the text of the
// instructions, so the same instructions are never asked about twice. The model only sums up
// what the instructions say: a point whose lines are not in them is dropped. Nothing here
// names a project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoId } from '../history/capture.ts';
import { homeDir } from '../paths.ts';
import type { CardPiece } from './ai-cards.ts';
import { FRIENDLY } from './friendly.ts';

export type SummaryPoint = { text: string; lines: { piece: number; from: number; to: number }[] };
type Ask = (prompt: string, schema: object) => Promise<string>;
type Card = { symbol: string; does?: string; output: 'text' | 'image'; json?: true; models: { value: string }[]; pieceList: CardPiece[] };

const PER_PIECE = 160;
const MAX_LINES = 900;

export const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['points'],
  properties: {
    points: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'lines'],
        properties: { text: { type: 'string', maxLength: 220 }, lines: { type: 'array', maxItems: 8, items: { type: 'integer' } } },
      },
    },
  },
} as const;

const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);

/** The model's task: the instructions, every non-empty line numbered, piece by piece. */
export function summaryTask(card: Card): { prompt: string; schema: typeof SUMMARY_SCHEMA; numbering: { piece: number; line: number }[] } {
  const numbering: { piece: number; line: number }[] = [];
  const blocks: string[] = [];
  card.pieceList.forEach((piece, index) => {
    if (numbering.length >= MAX_LINES) return;
    const who = [piece.role, piece.symbol, piece.via ? `sent by ${piece.via}` : '', path.posix.basename(piece.file)].filter(Boolean).join(', ');
    const rows = [`--- Piece ${index + 1} (${who})`];
    piece.text.split('\n').slice(0, PER_PIECE).forEach((line, at) => {
      if (!line.trim() || numbering.length >= MAX_LINES) return;
      numbering.push({ piece: index, line: at + 1 });
      rows.push(`[${numbering.length}] ${line}`);
    });
    blocks.push(rows.join('\n'));
  });
  const answer = card.output === 'image' ? 'a picture' : card.json ? 'JSON' : 'text';
  const prompt = `You read what one AI call in a program is told: its instructions, piece by piece, in the order they are sent. Slots filled in when it is sent are shown as ⟨name⟩.

${FRIENDLY}

Write 3 to 6 short points that tell a person what the model is asked to do and the rules it is given: what it gets, what it must do, what it must never do, and what it must answer with. Say what the instructions say, not whether they are good. One sentence each, under 30 words, no markdown.
Each point gives the numbers of the lines it comes from (lines), at most 8.

Reply with JSON only: {"points": [{"text": "...", "lines": [3, 4]}]}

The call: ${card.symbol}${card.does ? ` (${card.does})` : ''}. Model: ${card.models.map(model => model.value).join(', ') || 'depends on the setup'}. It answers with ${answer}.

${blocks.join('\n\n')}`;
  return { prompt, schema: SUMMARY_SCHEMA, numbering };
}

/** The model's points, keeping only lines that exist, as ranges within each piece. */
export function parseSummary(raw: string, numbering: { piece: number; line: number }[]): SummaryPoint[] | undefined {
  let value: any;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const points: SummaryPoint[] = [];
  for (const item of Array.isArray(value?.points) ? value.points : []) {
    // Markdown marks only: names like facts_exact keep their underscores.
    const text = String(item?.text ?? '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const numbers = [...new Set((Array.isArray(item?.lines) ? item.lines : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= numbering.length))].slice(0, 8) as number[];
    if (!text || !numbers.length) continue;
    const lines: SummaryPoint['lines'] = [];
    for (const n of numbers.sort((a, b) => a - b)) {
      const at = numbering[n - 1] as { piece: number; line: number };
      const last = lines.at(-1);
      if (last && last.piece === at.piece && at.line - last.to <= 2) last.to = at.line;
      else lines.push({ piece: at.piece, from: at.line, to: at.line });
    }
    points.push({ text, lines });
    if (points.length === 6) break;
  }
  return points.length ? points : undefined;
}

/** The summaries, outside the repo, by the hash of their task. */
export class SummaryStore {
  private readonly file: string;
  constructor(root: string, options: { home?: string } = {}) {
    this.file = path.join(options.home ?? homeDir(), 'ai-calls', `${repoId(root)}.json`);
  }
  private all(): Record<string, { at: number; points: SummaryPoint[] }> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'))?.summaries ?? {};
    } catch {
      return {};
    }
  }
  get(key: string): SummaryPoint[] | undefined {
    const found = this.all()[key];
    return Array.isArray(found?.points) ? found.points : undefined;
  }
  set(key: string, points: SummaryPoint[]): void {
    const all = this.all();
    all[key] = { at: Date.now(), points };
    const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 300));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify({ summaries: kept }, null, 2)}\n`);
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the model took too long')), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A summary written before for these instructions (no model). */
export function cachedSummary(root: string, card: Card, home?: string): SummaryPoint[] | undefined {
  if (!card.pieceList.length) return undefined;
  return new SummaryStore(root, home ? { home } : {}).get(sha(summaryTask(card).prompt));
}

/** The summary: cached for the same instructions, else asked of the model when given. Kept only
 * when the model answered with points that point at real lines. */
export async function aiSummary({ root, card, ask, home, timeoutMs = 90_000 }: { root: string; card: Card; ask?: Ask; home?: string; timeoutMs?: number }): Promise<SummaryPoint[] | undefined> {
  if (!card.pieceList.length) return undefined;
  const task = summaryTask(card);
  const key = sha(task.prompt);
  const store = new SummaryStore(root, home ? { home } : {});
  const cached = store.get(key);
  if (cached || !ask) return cached;
  let points: SummaryPoint[] | undefined;
  try {
    points = parseSummary(await withTimeout(ask(task.prompt, task.schema), timeoutMs), task.numbering);
  } catch {
    return undefined;
  }
  if (points) store.set(key, points);
  return points;
}
