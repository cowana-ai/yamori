// How fast the map keeps up as a project grows: made-up projects of several sizes, timed on a
// first read (cold), a read with nothing changed (warm) and a read after one edit.
//
//   npm run bench                       sizes 500 and 4000 code files
//   npm run bench -- --files 500,8000   other sizes
//   npm run bench -- --check            fail when a step grows much faster than the project
//
// --check compares each size with the smallest: work that grows with the project's size is
// fine; work that grows with its square (every function against every function) is not. The
// ratio, not the time, is checked, so a slow machine does not fail it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import project from '../src/project/graph.cjs';
import { EXCLUDED_DIRS } from '../src/shared/constants.ts';
import { listProjectFiles } from '../src/stages/datafiles.ts';
import { computeWiring, newWiringMemo } from '../src/stages/wiring.ts';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const sizes = (option('files') || '500,4000')
  .split(',')
  .map(Number)
  .filter((n) => n > 0)
  .sort((a, b) => a - b);

// A made-up project: apps of modules that call one another, a shared model helper, prompt files
// under a settings folder, model calls through the helper and straight through an SDK, objects
// whose fields a prompt reads, and choices on a value.
function makeProject(root: string, files: number) {
  fs.rmSync(root, { recursive: true, force: true });
  const write = (rel: string, text: string) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(
    'shared/llm.py',
    'from openai import OpenAI\nclient = OpenAI()\n\ndef ask(system, user, model="gpt-5"):\n    reply = client.chat.completions.create(model=model, messages=[{"role": "system", "content": system}, {"role": "user", "content": user}])\n    return reply.choices[0].message.content\n',
  );
  write(
    'shared/settings.py',
    'from pathlib import Path\nROOT = Path(__file__).resolve().parents[1]\nPROMPTS = ROOT / "prompts"\n',
  );
  const apps = Math.max(2, Math.round(files / 150));
  const per = Math.ceil(files / apps);
  let made = 0;
  for (let a = 0; a < apps && made < files; a++) {
    const app = `app${a}`;
    write(
      `${app}/main.py`,
      `from ${app}.m0 import step0\n\ndef main():\n    return step0("start")\n\nif __name__ == "__main__":\n    main()\n`,
    );
    made++;
    for (let m = 0; m < per - 1 && made < files; m++, made++) {
      const next = m + 1 < per - 1 && (m + 1) % 3 !== 2 ? m + 1 : undefined;
      if (m % 3 === 2) {
        let body = 'import OpenAI from "openai";\nconst client = new OpenAI();\n\n';
        for (let f = 0; f < 6; f++)
          body += `export function tool${m}_${f}(rows: string[], limit = ${f + 2}): string[] {\n  const out: string[] = [];\n  for (const row of rows) {\n    if (row.length > limit) out.push(row.trim());\n    else if (row.startsWith("#")) continue;\n  }\n  return out;\n}\n\n`;
        body += `export async function run${m}(text: string, mode: string) {\n  const rows = tool${m}_0(text.split("\\n"));\n  if (mode === "short") return rows.slice(0, 3).join("\\n");\n`;
        body +=
          m % 5 === 2
            ? // biome-ignore lint/suspicious/noTemplateCurlyInString: the made-up project's own TypeScript, written out.
              '  const res = await client.responses.create({ model: "gpt-5-mini", input: `Sort these rows by how urgent they are:\\n${rows.join("\\n")}` });\n  return res.output_text;\n}\n'
            : '  return rows.join("\\n");\n}\n';
        write(`${app}/m${m}.ts`, body);
        continue;
      }
      let body = `from shared.llm import ask\nfrom shared.settings import PROMPTS\n${next !== undefined ? `from ${app}.m${next} import step${next}\n` : ''}\n`;
      body += `class Job${m}:\n    def __init__(self, notes):\n        self.notes = notes\n        self.limit = ${(m % 7) + 2}\n\n`;
      for (let f = 0; f < 6; f++)
        body += `def helper${m}_${f}(items, limit=${f + 2}):\n    out = []\n    for item in items:\n        if len(item) > limit:\n            out.append(item.strip())\n        elif item.startswith("#"):\n            continue\n    return out\n\n`;
      body += `def step${m}(text):\n    job = Job${m}(text)\n    parts = helper${m}_0(job.notes.split("\\n"))\n`;
      if (m % 4 === 0) {
        write(`prompts/${app}/m${m}.md`, `# Task ${m}\nSummarise the text in plain words.\n`);
        body += `    system = (PROMPTS / "${app}" / "m${m}.md").read_text()\n    answer = ask(system, "\\n".join(parts))\n`;
      } else body += '    answer = "\\n".join(parts)\n';
      body += next !== undefined ? `    return step${next}(answer)\n` : '    return answer\n';
      write(`${app}/m${m}.py`, body);
    }
  }
  return made;
}

type Row = {
  files: number;
  scanCold: number;
  scanAgain: number;
  cold: number;
  warm: number;
  edit: number;
  ai: number;
  heapMb: number;
};
async function measure(files: number): Promise<Row> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `yamori-bench-${files}-`));
  try {
    makeProject(root, files);
    const time = async <T,>(work: () => Promise<T>): Promise<[T, number]> => {
      const at = performance.now();
      const out = await work();
      return [out, Math.round(performance.now() - at)];
    };
    const indexer = new project.Indexer();
    const rels: string[] = await project.listSourceFiles(root);
    const read = (rel: string) => fs.promises.readFile(path.join(root, rel), 'utf8');
    const [scanned, scanCold] = await time(() =>
      project.scanFiles(
        rels.map((rel) => ({ rel, read: () => read(rel) })),
        undefined,
        indexer,
      ),
    );
    const graph = { ...project.buildGraph(scanned.records, {}), root: `file://${root}` };
    const [, scanAgain] = await time(() =>
      project.scanFiles(
        rels.map((rel) => ({ rel, read: () => read(rel) })),
        graph,
        indexer,
      ),
    );
    const folders = [...new Set(rels.filter((rel) => rel.includes('/')).map((rel) => rel.split('/')[0] as string))];
    const parts = folders.map((folder) => ({
      id: folder,
      folder,
      files: rels.filter((rel) => rel.startsWith(`${folder}/`)),
    }));
    const listed = listProjectFiles(root, { skip: [...EXCLUDED_DIRS, '.yamori'] });
    const edited = new Map<string, string>();
    const input = {
      root,
      graph,
      parts,
      listFiles: () => listed,
      indexer,
      memo: newWiringMemo(),
      readText: async (file: string) => edited.get(file) ?? fs.readFileSync(path.join(root, file), 'utf8'),
    };
    const [wiring, cold] = await time(() => computeWiring(input));
    const [, warm] = await time(() => computeWiring(input));
    const target = rels.find((rel) => rel.endsWith('/m4.py')) as string;
    edited.set(target, `${fs.readFileSync(path.join(root, target), 'utf8')}\n\ndef added():\n    return 1\n`);
    const [, edit] = await time(() => computeWiring(input));
    return {
      files,
      scanCold,
      scanAgain,
      cold,
      warm,
      edit,
      ai: wiring.ai.length,
      heapMb: Math.round(process.memoryUsage().heapUsed / 1e6),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const rows: Row[] = [];
for (const files of sizes) rows.push(await measure(files));
const pad = (value: string | number, width: number) => String(value).padStart(width);
console.log(
  `${pad('files', 6)} ${pad('scan', 7)} ${pad('rescan', 7)} ${pad('cold', 7)} ${pad('warm', 7)} ${pad('1 edit', 7)} ${pad('AI', 5)} ${pad('heap', 6)}`,
);
for (const row of rows)
  console.log(
    `${pad(row.files, 6)} ${pad(`${row.scanCold}ms`, 7)} ${pad(`${row.scanAgain}ms`, 7)} ${pad(`${row.cold}ms`, 7)} ${pad(`${row.warm}ms`, 7)} ${pad(`${row.edit}ms`, 7)} ${pad(row.ai, 5)} ${pad(`${row.heapMb}MB`, 6)}`,
  );

if (flag('check') && rows.length >= 2) {
  // Each step may grow a little faster than the project (more links per file as it grows), never
  // near its square: at 8× the files, at most 12× the time (the square would be 64×; before the
  // lookups were indexed, a warm read took 27×).
  const small = rows[0] as Row;
  const failures: string[] = [];
  for (const row of rows.slice(1)) {
    const grow = row.files / small.files;
    const allowed = grow * 1.5;
    for (const step of ['scanCold', 'cold', 'warm', 'edit'] as const) {
      const ratio = row[step] / Math.max(20, small[step]);
      if (ratio > allowed)
        failures.push(
          `${step}: ${row.files} files took ${ratio.toFixed(1)}× the time of ${small.files} (at most ${allowed.toFixed(1)}×)`,
        );
    }
  }
  if (failures.length) {
    console.error(`Grows too fast:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('Every step grows with the project, not with its square.');
}
