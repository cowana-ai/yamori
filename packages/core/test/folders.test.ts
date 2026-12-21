// The folders a program's code names, worked out with no model (stages/folders.ts): a property,
// constant or __file__ expression is read and worked out; failing that, a folder named like the
// gap; a path that fits many files (one per topic) names none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { folderResolver, folderWord } from '../src/stages/folders.ts';

const FILES: Record<string, string> = {
  'app/src/__init__.py': '',
  'app/src/config/settings.py': [
    'import os',
    'from pathlib import Path',
    '',
    'PACKAGE_DIR = Path(__file__).resolve().parents[1]',
    'HERE = os.path.dirname(os.path.abspath(__file__))',
    'NOTES_DIR = os.path.join(HERE, "..", "notes")',
    '',
    '',
    'class Settings:',
    '    checklist_root: Path',
    '',
    '    @property',
    '    def templates_dir(self) -> Path:',
    '        """Templates for each kind of work."""',
    '        return PACKAGE_DIR / "templates"',
    '',
    '    @property',
    '    def checklists_dir(self) -> Path:',
    '        return self.checklist_root / "checklists"',
    '',
  ].join('\n'),
  'app/src/templates/script.md': 'Judge the whole script.\n',
  'app/src/notes/tone.md': 'Warm.\n',
  'web/prompts.js':
    "const path = require('node:path');\nconst PROMPTS_DIR = path.join(__dirname, '..', 'web', 'prompts');\nmodule.exports = { PROMPTS_DIR };\n",
  'web/prompts/plan.md': 'Plan it.\n',
  'assets/checklists/review.yaml': 'checks: []\n',
  'assets/topics/tides/script.md': 'A script about tides.\n',
  'assets/topics/tides/notes.md': 'Notes.\n',
  'assets/topics/moons/notes.md': 'Notes.\n',
};

async function resolver() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-folders-')));
  for (const [rel, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  // The topic's script is the newest: a newest guess would pick it.
  fs.utimesSync(path.join(root, 'assets/topics/tides/script.md'), new Date(), new Date(Date.now() + 60_000));
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const files = Object.keys(FILES);
  const resolve = folderResolver({ graph, files, readText: (file) => FILES[file] });
  return { ...resolve, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("a folder a property returns, worked out from the code: PACKAGE_DIR / 'templates' from __file__'s parents", async () => {
  const folders = await resolver();
  try {
    const near = 'app/src/nodes/judge.py';
    assert.equal(folders.folder('templates_dir', near), 'app/src/templates');
    assert.deepEqual(folders.resolve('{templates_dir}/script.md', near), {
      pattern: 'app/src/templates/script.md',
      file: 'app/src/templates/script.md',
      candidates: ['app/src/templates/script.md'],
      pinned: true,
    });
    // os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "notes"), through a constant.
    assert.equal(folders.folder('NOTES_DIR', near), 'app/src/notes');
    // JavaScript: path.join(__dirname, '..', 'web', 'prompts').
    assert.equal(folders.folder('PROMPTS_DIR', 'web/plan.js'), 'web/prompts');
  } finally {
    folders.cleanup();
  }
});

test('a folder the code cannot work out is found by its name; a path that fits one file per topic names none', async () => {
  const folders = await resolver();
  try {
    const near = 'app/src/nodes/judge.py';
    // checklists_dir is self.checklist_root / "checklists", and checklist_root comes from config.
    assert.equal(folders.folder('checklists_dir', near), undefined);
    assert.deepEqual(folders.resolve('{checklists_dir}/review.yaml', near), {
      pattern: '{checklists_dir}/review.yaml',
      file: 'assets/checklists/review.yaml',
      candidates: ['assets/checklists/review.yaml'],
      pinned: true,
    });
    // One per topic: no file, and not the same on every run.
    const notes = folders.resolve('{topic_dir}/notes.md', near);
    assert.equal(notes.file, undefined);
    assert.equal(notes.candidates.length, 2);
    // One topic has a script: that file is found, but a run may read another topic's.
    const script = folders.resolve('{topic_dir}/script.md', 'assets/x.py');
    assert.equal(script.pinned, false);
  } finally {
    folders.cleanup();
  }
});

test('the word a folder setting names', () => {
  assert.deepEqual(['templates_dir', 'notesDir', 'STYLE_ROOT', 'checklist_path', 'base'].map(folderWord), [
    'templates',
    'notes',
    'style',
    'checklist',
    'base',
  ]);
});
