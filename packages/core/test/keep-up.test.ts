// The map keeps up with edits without reading everything again: after each edit, the wiring kept up
// from the read before (its memo: files' facts, each file's AI calls and each AI call's trace,
// kept while what they came from is unchanged) is the same as a fresh read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { EXCLUDED_DIRS } from '../src/shared/constants.ts';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { computeWiring, newWiringMemo } from '../src/stages/wiring.ts';
import { makeProject } from './helpers/made-up-project.ts';

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
        )
      : value;
// What the map shows: everything but the hash and the facts kept beside it.
const shown = (wiring: { hash: string } & Record<string, unknown>) => {
  const { hash: _hash, ...rest } = wiring;
  return JSON.stringify(sorted(rest));
};

test('the wiring kept up across edits is the same as a fresh read after each one', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-keep-up-'));
  try {
    makeProject(root, 120);
    // Edits go to an overlay, as an editor's unsaved text would; null is a deleted file.
    const overlay = new Map<string, string | null>();
    const readText = (file: string) => {
      if (overlay.has(file)) {
        const text = overlay.get(file);
        if (text === null) throw new Error('gone');
        return text as string;
      }
      return fs.readFileSync(path.join(root, file), 'utf8');
    };
    const indexer = new project.Indexer();
    const rels: string[] = await project.listSourceFiles(root);
    const scanned = await project.scanFiles(
      rels.map((rel) => ({ rel, read: async () => readText(rel) })),
      undefined,
      indexer,
    );
    let graph = { ...project.buildGraph(scanned.records, {}), root: `file://${root}` };
    const folders = [...new Set(rels.filter((rel) => rel.includes('/')).map((rel) => rel.split('/')[0] as string))];
    const parts = folders.map((folder) => ({
      id: folder,
      folder,
      files: rels.filter((rel) => rel.startsWith(`${folder}/`)),
    }));
    let files = listProjectFiles(root, { skip: [...EXCLUDED_DIRS, '.yamori'] });
    const memo = newWiringMemo();
    const read = (kept: boolean) =>
      computeWiring({
        root,
        graph,
        parts,
        indexer,
        listFiles: () => files.filter((file: string) => overlay.get(file) !== null),
        readText: async (file: string) => readText(file),
        ...(kept ? { memo } : {}),
      });
    const before = await read(true);
    assert.ok(before.ai.length >= 8, 'the made-up project has AI calls');

    const change = (file: string, edit: (text: string) => string) => overlay.set(file, edit(readText(file)));
    const edits: [string, () => string[]][] = [
      [
        'a function added that calls another',
        () => (change('app0/m1.py', (text) => `${text}\n\ndef extra(v):\n    return step1(v)\n`), ['app0/m1.py']),
      ],
      ['lines shifted above an AI call', () => (change('app0/m0.py', (text) => `# note\n\n${text}`), ['app0/m0.py'])],
      [
        'a prompt file rewritten',
        () => (change('prompts/app0/m0.md', (text) => `${text}\nAnswer in one line.\n`), ['prompts/app0/m0.md']),
      ],
      [
        'the shared helper’s model changed',
        () => (
          change('shared/llm.py', (text) => text.replace('model="gpt-5"', 'model="gpt-5-mini"')), ['shared/llm.py']
        ),
      ],
      [
        'the prompts folder moved',
        () => (
          change('shared/settings.py', (text) => text.replace('ROOT / "prompts"', 'ROOT / "prompts" / "v2"')),
          ['shared/settings.py']
        ),
      ],
      [
        'the folder moved back',
        () => (
          change('shared/settings.py', (text) => text.replace('ROOT / "prompts" / "v2"', 'ROOT / "prompts"')),
          ['shared/settings.py']
        ),
      ],
      [
        'an AI call’s function renamed',
        () => (change('app0/m4.py', (text) => text.replaceAll('step4', 'step4_renamed')), ['app0/m4.py']),
      ],
      [
        'a caller follows the rename',
        () => (change('app0/m3.py', (text) => text.replaceAll('step4', 'step4_renamed')), ['app0/m3.py']),
      ],
      [
        'an AI call written into a TypeScript file',
        () => (
          change(
            'app0/m5.ts',
            (text) =>
              `${text}\nexport async function summary(client: any, notes: string) {\n  return client.responses.create({ model: "gpt-5-mini", input: \`Sum up:\\n\${notes}\` });\n}\n`,
          ),
          ['app0/m5.ts']
        ),
      ],
      [
        'an AI call removed',
        () => (
          change('app0/m12.py', (text) =>
            text.replace(/\n {4}system = [^\n]*\n {4}answer = ask\([^\n]*\n/, '\n    answer = "\\n".join(parts)\n'),
          ),
          ['app0/m12.py']
        ),
      ],
      [
        'a function deleted',
        () => (
          change('app1/m1.py', (text) => text.replace(/def helper1_2\(items[\s\S]*?return out\n\n/, '')), ['app1/m1.py']
        ),
      ],
      [
        'a new prompt file and the call that reads it',
        () => {
          overlay.set('prompts/app1/extra.md', '# Extra\nList the risks in plain words.\n');
          files = [...files, 'prompts/app1/extra.md'];
          change(
            'app1/m0.py',
            (text) =>
              `${text}\n\ndef risks(notes):\n    system = (PROMPTS / "app1" / "extra.md").read_text()\n    return ask(system, notes)\n`,
          );
          return ['app1/m0.py'];
        },
      ],
      ['a file deleted', () => (overlay.set('app1/m2.ts', null), ['app1/m2.ts'])],
    ];
    for (const [name, edit] of edits) {
      const touched = edit();
      // The map's code graph follows the edit, as a save's rescan does.
      graph = await project.includeSourceFiles(root, graph, touched, indexer, async (rel: string) => readText(rel));
      const kept = await read(true);
      const fresh = await read(false);
      assert.equal(shown(kept), shown(fresh), `after: ${name}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
