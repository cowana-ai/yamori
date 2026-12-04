// Workflow 3, mutation testing (local agent spec §3.3). Deterministic: every N commits,
// only when the machine is free and on power, the lines the recent commits changed are
// mutated with the project's own tool, if it has one: Stryker for JavaScript and
// TypeScript (a project dependency), mutmut for Python, PIT for Java (configured in the
// build). A language with no tool is skipped; nothing is downloaded. At most `cap`
// mutants; only the related tests run. The local model then writes one plain sentence per
// surviving mutant ("nothing tests what happens when the payment retry runs out"): that
// sentence is the nudge, and a ⚠ shows on the card.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Schema } from '../ai/json-check.ts';
import type { AgentTask } from '../ai/local-agent.ts';

export interface Range {
  from: number;
  to: number;
}
export interface MutationRequest {
  root: string;
  // Changed lines per file (relative paths).
  files: { path: string; ranges: Range[] }[];
  // Related tests (and the tests behind confirmed lines).
  tests: string[];
  cap: number;
  timeoutMs: number;
}
export interface Survivor {
  file: string;
  line: number;
  original: string;
  mutated: string;
}
export interface MutationTool {
  name: string;
  matches(rel: string): boolean;
  available(root: string): Promise<boolean>;
  run(request: MutationRequest): Promise<{ ran: number; survivors: Survivor[] }>;
}

const exec = (command: string, args: string[], cwd: string, timeout: number) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
    execFile(command, args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({
        code: error
          ? typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code ?? 1)
            : 1
          : 0,
        stdout: String(stdout),
        stderr: String(stderr),
      }),
    ),
  );
const inRanges = (line: number, ranges: Range[]) => ranges.some((range) => line >= range.from && line <= range.to);
const lineOf = (root: string, rel: string, line: number) => {
  try {
    return (
      fs
        .readFileSync(path.join(root, ...rel.split('/')), 'utf8')
        .split(/\r?\n/)
        [line - 1]?.trim() ?? ''
    );
  } catch {
    return '';
  }
};

// mutmut (2.x CLI): run on the changed files with the related tests as its runner, then
// read the survivors (`mutmut results`) and each one's diff (`mutmut show <id>`).
export const mutmut: MutationTool = {
  name: 'mutmut',
  matches: (rel) => rel.endsWith('.py'),
  async available(root) {
    return (await exec('mutmut', ['--version'], root, 15_000)).code === 0;
  },
  async run({ root, files, tests, cap, timeoutMs }) {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const runner = `${python} -m pytest -x -q ${tests.join(' ')}`.trim();
    const paths = files.map((file) => file.path).join(',');
    await exec('mutmut', ['run', '--paths-to-mutate', paths, '--runner', runner, '--no-progress'], root, timeoutMs);
    const results = (await exec('mutmut', ['results'], root, 60_000)).stdout;
    // "Survived 🙁 (3)" then per file "---- agent/actor.py (3) ----" and "4, 7, 9".
    const block = results.split(/^(?=\S.*\(\d+\)\s*$)/m).find((part) => /^Survived/i.test(part)) ?? '';
    const ids = [...block.matchAll(/^\s*([\d, -]+)\s*$/gm)].flatMap((match) =>
      (match[1] as string)
        .split(',')
        .map((item) => item.trim())
        .filter((item) => /^\d+$/.test(item)),
    );
    const survivors: Survivor[] = [];
    let ran = 0;
    for (const id of ids) {
      if (ran >= cap) break;
      ran++;
      const diff = (await exec('mutmut', ['show', id], root, 30_000)).stdout;
      const file = /^\+\+\+ (?:b\/)?(\S+)/m.exec(diff)?.[1] ?? /^--- (?:a\/)?(\S+)/m.exec(diff)?.[1];
      const start = Number(/^@@ -(\d+)/m.exec(diff)?.[1]);
      const removed = diff.split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---'));
      const added = diff.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
      const context = diff.split('\n').slice(diff.split('\n').findIndex((line) => line.startsWith('@@')) + 1);
      const offset = context.findIndex((line) => line.startsWith('-'));
      const line = start + Math.max(0, offset);
      const target = files.find((item) => item.path === file);
      if (!file || !target || !inRanges(line, target.ranges) || !removed[0] || !added[0]) continue;
      survivors.push({ file, line, original: removed[0].slice(1).trim(), mutated: added[0].slice(1).trim() });
    }
    return { ran, survivors };
  },
};

// Stryker, only when the project already depends on it (node_modules/.bin/stryker):
// the changed ranges as --mutate "file:from-to", the JSON report read back.
export const stryker: MutationTool = {
  name: 'stryker',
  matches: (rel) => /\.[cm]?[jt]sx?$/.test(rel),
  async available(root) {
    return fs.existsSync(
      path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'stryker.cmd' : 'stryker'),
    );
  },
  async run({ root, files, cap, timeoutMs }) {
    const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'stryker.cmd' : 'stryker');
    const mutate = files.flatMap((file) => file.ranges.map((range) => `${file.path}:${range.from}-${range.to}`));
    const report = path.join(root, 'reports', 'mutation', 'mutation.json');
    await exec(
      bin,
      ['run', '--mutate', mutate.join(','), '--reporters', 'json', '--concurrency', '2'],
      root,
      timeoutMs,
    );
    let json: {
      files?: Record<
        string,
        { mutants?: { status: string; location: { start: { line: number } }; replacement?: string }[] }
      >;
    };
    try {
      json = JSON.parse(fs.readFileSync(report, 'utf8'));
    } catch {
      return { ran: 0, survivors: [] };
    }
    const survivors: Survivor[] = [];
    let ran = 0;
    for (const [file, data] of Object.entries(json.files ?? {})) {
      const rel = path.isAbsolute(file) ? path.relative(root, file).split(path.sep).join('/') : file;
      const target = files.find((item) => item.path === rel);
      for (const mutant of data.mutants ?? []) {
        if (ran >= cap) break;
        ran++;
        const line = mutant.location.start.line;
        if (mutant.status === 'Survived' && target && inRanges(line, target.ranges))
          survivors.push({
            file: rel,
            line,
            original: lineOf(root, rel, line),
            mutated: String(mutant.replacement ?? ''),
          });
      }
    }
    return { ran, survivors };
  },
};

// PIT, only when the build already configures it (pitest in pom.xml): its XML report.
export const pit: MutationTool = {
  name: 'pit',
  matches: (rel) => rel.endsWith('.java'),
  async available(root) {
    try {
      return fs.readFileSync(path.join(root, 'pom.xml'), 'utf8').includes('pitest');
    } catch {
      return false;
    }
  },
  async run({ root, files, cap, timeoutMs }) {
    const classes = files.map((file) =>
      file.path
        .replace(/^.*?src\/main\/java\//, '')
        .replace(/\.java$/, '')
        .replace(/\//g, '.'),
    );
    await exec(
      'mvn',
      [
        '-q',
        'org.pitest:pitest-maven:mutationCoverage',
        '-DoutputFormats=XML',
        '-DtimestampedReports=false',
        `-DtargetClasses=${classes.join(',')}`,
        `-DmaxMutationsPerClass=${cap}`,
      ],
      root,
      timeoutMs,
    );
    let xml = '';
    try {
      xml = fs.readFileSync(path.join(root, 'target', 'pit-reports', 'mutations.xml'), 'utf8');
    } catch {
      return { ran: 0, survivors: [] };
    }
    const survivors: Survivor[] = [];
    let ran = 0;
    for (const match of xml.matchAll(/<mutation\b[^>]*status='(\w+)'[^>]*>([\s\S]*?)<\/mutation>/g)) {
      if (ran >= cap) break;
      ran++;
      if (match[1] !== 'SURVIVED') continue;
      const body = match[2] as string;
      const source = /<sourceFile>([^<]+)<\/sourceFile>/.exec(body)?.[1] ?? '';
      const line = Number(/<lineNumber>(\d+)<\/lineNumber>/.exec(body)?.[1]);
      const target = files.find((item) => item.path.endsWith(`/${source}`) || item.path === source);
      if (target && inRanges(line, target.ranges))
        survivors.push({
          file: target.path,
          line,
          original: lineOf(root, target.path, line),
          mutated: /<description>([^<]+)<\/description>/.exec(body)?.[1] ?? '',
        });
    }
    return { ran, survivors };
  },
};

export const TOOLS: MutationTool[] = [stryker, mutmut, pit];

// The changed lines of the last commits, from `git diff --unified=0` hunk headers.
export function changedRanges(diff: string): { path: string; ranges: Range[] }[] {
  const out = new Map<string, Range[]>();
  let file = '';
  for (const line of diff.split('\n')) {
    const header = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (header) {
      file = header[1] === '/dev/null' ? '' : (header[1] as string);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && file) {
      const from = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count > 0) out.set(file, [...(out.get(file) ?? []), { from, to: from + count - 1 }]);
    }
  }
  return [...out].map(([file, ranges]) => ({ path: file, ranges }));
}

// One plain sentence per surviving mutant (temperature 0): what no test checks.
export const SURVIVOR_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['sentences'],
  properties: {
    sentences: {
      type: 'array',
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'sentence'],
        properties: { id: { type: 'integer' }, sentence: { type: 'string', minLength: 8, maxLength: 300 } },
      },
    },
  },
};
export function survivorTask(survivors: Survivor[]): AgentTask<{ survivor: Survivor; sentence: string }[]> {
  return {
    system: [
      'Each item is a change to the code that every test still passes: a gap in the tests.',
      'For each, write one plain sentence saying what no test checks, in the words of this code,',
      'such as "nothing tests what happens when the retries run out". One sentence per id.',
    ].join(' '),
    user: `${survivors
      .map(
        (item, index) =>
          `${index + 1}. ${item.file}:${item.line}\n   now:     ${item.original}\n   mutated: ${item.mutated}`,
      )
      .join('\n')}\n\nReturn {"sentences": [{"id": n, "sentence": …}]}.`,
    schema: SURVIVOR_SCHEMA,
    accept: (value) => {
      const seen = new Set<number>();
      return (value as { sentences: { id: number; sentence: string }[] }).sentences.flatMap((item) => {
        const survivor = survivors[item.id - 1];
        if (!survivor || seen.has(item.id)) return [];
        seen.add(item.id);
        return [{ survivor, sentence: item.sentence.trim().replace(/\s+/g, ' ').slice(0, 200) }];
      });
    },
    temperature: 0,
  };
}
