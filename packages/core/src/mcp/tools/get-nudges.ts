import fs from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import { dbPath, openStageDb } from '../../stages/db.ts';
import { ackNudge, openNudges } from '../../watch/nudges.ts';
import { WatchStore } from '../../watch/store.ts';
import { findNewTest, isTestFile } from '../../watch/tests.ts';
import { defineTool } from '../tool.ts';

// The local agent's nudges (local agent spec §4.3), listed only while its watcher is on.
// One tool for both reading and settling (spec §13 question 4): the 900-token tools/list
// budget holds. ack settles one: useful, dismissed, or (no "as") acknowledged.
const IGNORED = new Set(['node_modules', '.git', '.yamori', '__pycache__', '.venv', 'venv', 'dist', 'build']);
function testFiles(root: string, limit = 4000): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || out.length >= limit) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.github') continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED.has(entry.name)) walk(rel, depth + 1);
      } else if (isTestFile(rel)) out.push(rel);
    }
  };
  walk('', 0);
  return out;
}

export const getNudges = defineTool({
  name: 'get_nudges',
  description: 'Local advice: tests to write, likely breaks. Ack ids you handled.',
  // ack settles one: useful true (it helped), false (dismissed), or left out (acknowledged).
  input: z.strictObject({
    ack: z.number().int().positive().optional(),
    useful: z.boolean().optional(),
  }),
  output: z.object({
    nudges: z.array(
      z.object({
        id: z.number(),
        kind: z.string(),
        title: z.string(),
        bin: z.string(),
        reason: z.string(),
        excerpt: z.string(),
      }),
    ),
    acked: z.object({ id: z.number(), as: z.string(), test: z.string().optional() }).optional(),
  }),
  // MCP's defaults; nothing listed keeps tools/list within its 900 tokens.
  annotations: {},
  run({ root }, args) {
    const store = new WatchStore(root);
    try {
      let acked: { id: number; as: string; test?: string } | undefined;
      if (args.ack) {
        const row = ackNudge(
          store,
          args.ack,
          args.useful === true ? 'useful' : args.useful === false ? 'dismissed' : 'acknowledged',
        );
        if (row) {
          acked = { id: row.id, as: row.ack ?? 'acknowledged' };
          // A test request handled: find the test the agent wrote and tie it to the line,
          // so the test runner (not the model) watches it from now on.
          const line = row.kind === 'test' && row.ack === 'useful' && row.mst_id ? store.mst(row.mst_id) : undefined;
          const test = line ? findNewTest(root, line.path, row.created_at, testFiles(root)) : undefined;
          if (line && test) {
            store.setMstTest(line.id, test);
            acked.test = test;
          }
        }
      }
      // An ack clears the bin's mark: move the map's revision so open maps refresh.
      if (acked)
        try {
          if (fs.existsSync(dbPath(root))) openStageDb(dbPath(root), { source: 'mcp' }).bumpRev();
        } catch {
          /* The mark goes on the map's next look. */
        }
      const nudges = openNudges(store).map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        bin: row.bin_id,
        reason: row.reason,
        excerpt: row.excerpt,
      }));
      return { nudges, ...(acked ? { acked } : {}) };
    } finally {
      store.close();
    }
  },
});
