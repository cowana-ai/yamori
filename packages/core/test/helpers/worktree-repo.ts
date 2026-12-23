// biome-ignore-all lint/suspicious/noExplicitAny: a made-up repo, its rows and records known here.
// A made-up shop on git with a map in the main checkout and two linked worktrees that both
// change src/price.ts: `cheaper` (committed) and `students` (not committed yet, plus a new file).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentStore } from '../../src/agentwatch/store.ts';
import type { AgentEvent } from '../../src/agentwatch/types.ts';
import { closeStageDb, dbPath, openStageDb } from '../../src/stages/db.ts';

export const PRICE = `import { loadPlan } from './plans';

export function priceOf(plan, months) {
  const base = loadPlan(plan).monthly * months;
  return withDiscount(base, months);
}

export function withDiscount(amount, months) {
  if (months >= 12) return amount * 0.9;
  return amount;
}
`;
const FILES: Record<string, string> = {
  '.gitignore': '.yamori/\n',
  'src/price.ts': PRICE,
  'src/plans.ts': `export function loadPlan(id) {\n  return { id, monthly: id === 'pro' ? 20 : 10 };\n}\n`,
  'src/mail.ts': `export function sendReceipt(to, amount) {\n  return { to, body: 'You paid ' + amount };\n}\n`,
  'test/price.test.ts': `import { priceOf } from '../src/price';\n`,
};

// No config of this computer's. A file that is not there, not os.devNull: git on Windows cannot open \\.\nul.
const NO_CONFIG = path.join(os.tmpdir(), 'yamori-no-such-gitconfig');

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Mina',
      GIT_AUTHOR_EMAIL: 'mina@example.com',
      GIT_COMMITTER_NAME: 'Mina',
      GIT_COMMITTER_EMAIL: 'mina@example.com',
      GIT_CONFIG_GLOBAL: NO_CONFIG,
      GIT_CONFIG_NOSYSTEM: '1',
    },
  }).trim();
}
export function write(root: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

export interface WorktreeRepo {
  base: string;
  root: string;
  cheaper: string;
  students: string;
  done(): void;
}
export function worktreeRepo(): WorktreeRepo {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-worktrees-')));
  const root = path.join(base, 'shop');
  fs.mkdirSync(root);
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'core.autocrlf', 'false');
  // No background maintenance: it writes to .git while a test compares it.
  sh(root, 'config', 'maintenance.auto', 'false');
  sh(root, 'config', 'gc.auto', '0');
  for (const [file, text] of Object.entries(FILES)) write(root, file, text);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'A shop with plans');
  const db: any = openStageDb(dbPath(root), { source: 'cli' });
  db.db.exec(`
    INSERT INTO workflows (id, name, summary, entry_file, entry_symbol, generated_at) VALUES ('shop', 'Shop', 'Sells plans', 'src/price.ts', 'priceOf', '2026-12-01T09:00:00.000Z');
    INSERT INTO stages (workflow_id, id, position, name, gist) VALUES
      ('shop', 'pricing', 0, 'Work out the price', 'Turns a plan and months into an amount'),
      ('shop', 'receipt', 1, 'Send the receipt', 'Mails what was paid');
    INSERT INTO steps (workflow_id, stage_id, position, file, symbol, what, line_start, line_end) VALUES
      ('shop', 'pricing', 0, 'src/price.ts', 'priceOf', 'Works out the price for some months', 3, 6),
      ('shop', 'pricing', 1, 'src/price.ts', 'withDiscount', 'Takes 10% off a full year', 8, 11),
      ('shop', 'receipt', 0, 'src/mail.ts', 'sendReceipt', 'Mails the receipt', 1, 3);
  `);
  closeStageDb(dbPath(root));
  const cheaper = path.join(base, 'shop-cheaper');
  const students = path.join(root, '.claude', 'worktrees', 'students');
  sh(root, 'worktree', 'add', '-q', '-b', 'feat/cheaper', cheaper);
  sh(root, 'worktree', 'add', '-q', '-b', 'feat/students', students);
  write(cheaper, 'src/price.ts', PRICE.replace('0.9', '0.8'));
  sh(cheaper, 'commit', '-q', '-am', 'Yearly plans cost less');
  write(students, 'src/price.ts', PRICE.replace('  return amount;', '  return amount * 0.95;'));
  write(students, 'src/students.ts', `export function isStudent(mail) {\n  return mail.endsWith('.edu');\n}\n`);
  return {
    base,
    root,
    cheaper,
    students,
    done: () => {
      closeStageDb(dbPath(root));
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

/** One agent session saved in the main checkout's store, as the agent watch does. */
export function saveSession(
  root: string,
  { id, agent = 'claude', cwd, at, events }: { id: string; agent?: 'claude' | 'codex' | 'grok'; cwd: string; at: number; events: Partial<AgentEvent>[] },
): void {
  const store = new AgentStore(root, dbPath(root));
  const list = events.map(
    (extra, seq): AgentEvent => ({
      id: `${id}:${seq}`,
      sessionId: id,
      seq,
      ts: at + seq * 1000,
      agent,
      kind: 'note',
      logRef: { file: `/logs/${id}.jsonl`, line: seq + 1 },
      ...extra,
    }),
  );
  store.saveLog({
    id,
    agent,
    logPath: `/logs/${id}.jsonl`,
    cwd,
    title: String(events.find((one) => one.kind === 'prompt')?.text ?? id),
    startedAt: at,
    lastEventAt: at + events.length * 1000,
    state: 'done',
    partial: false,
    unreadLines: 0,
    parserVersion: 1,
    offset: 0,
    size: 0,
    inode: 0,
  });
  store.putEvents(id, list);
  store.close();
}
