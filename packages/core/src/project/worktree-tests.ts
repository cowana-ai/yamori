// The tests of a meeting, run on two features put together. git's own merge of the two is written to a
// scratch folder, with the installed packages beside it (links to them; a package of this project is the
// scratch copy's own), and only the tests that cover the meeting are run there: nothing in anyone's
// checkout is read by them or written. A test that fails there says the two do not fit only when it
// passes in each of the two alone: one that needs something this computer does not have fails in all
// three, and says nothing. That it passes proves nothing either.
//
// This runs the project's code: the caller asks only in a trusted folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Ran = 'passed' | 'failed' | 'none';
export const TEST_LIMITS = { files: 6, ms: 60_000 };
export interface TestCopy {
  dir: string;
  close(): void;
}
/** A folder to write the files to, away from every checkout. */
export function scratch(): TestCopy {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-together-')));
  return {
    dir,
    close() {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        /* Left for the system to clear. */
      }
    },
  };
}
const read = (file: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const has = (file: string) => fs.existsSync(file);

// The packages a checkout has installed, beside the scratch copy's files. The folder itself is the
// copy's own, so nothing is written to the person's; a link into the checkout goes to the copy.
function packages(from: string, to: string): void {
  const link = (source: string, target: string) => {
    let real = source;
    try {
      real = fs.realpathSync.native(source);
    } catch {
      return;
    }
    const inside = path.relative(fs.realpathSync.native(from), real);
    const own = !inside.startsWith('..') && !path.isAbsolute(inside) && !/(^|[\\/])node_modules([\\/]|$)/.test(inside) ? path.join(to, inside) : undefined;
    try {
      fs.symlinkSync(own && has(own) ? own : real, target, fs.statSync(real).isDirectory() ? 'junction' : 'file');
    } catch {
      /* Not there for the tests, which then say nothing. */
    }
  };
  const look = (folder: string, depth: number) => {
    const source = path.join(from, folder, 'node_modules');
    if (has(source) && has(path.join(to, folder))) {
      const target = path.join(to, folder, 'node_modules');
      fs.mkdirSync(target, { recursive: true });
      for (const name of fs.readdirSync(source)) {
        if (name.startsWith('.') && name !== '.bin' && name !== '.pnpm') continue;
        if (name.startsWith('@') || name === '.bin') {
          fs.mkdirSync(path.join(target, name), { recursive: true });
          for (const inner of fs.readdirSync(path.join(source, name))) link(path.join(source, name, inner), path.join(target, name, inner));
        } else link(path.join(source, name), path.join(target, name));
      }
    }
    if (depth > 2) return;
    for (const entry of fs.readdirSync(path.join(to, folder), { withFileTypes: true }))
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') look(path.join(folder, entry.name), depth + 1);
  };
  look('', 0);
}
interface Command {
  command: string;
  args: string[];
  cwd: string;
}
const python = (roots: string[]) => {
  for (const root of roots)
    for (const at of ['.venv/bin/python', 'venv/bin/python', '.venv/Scripts/python.exe', 'venv/Scripts/python.exe']) if (has(path.join(root, at))) return path.join(root, at);
  return process.platform === 'win32' ? 'python' : 'python3';
};
/** How these test files are run, by what the project says it uses. */
export function commandsFor(dir: string, files: string[], roots: string[]): Command[] {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const kind = /\.py$/.test(file) ? 'py' : /_test\.go$/.test(file) ? 'go' : /\.[cm]?[jt]sx?$/.test(file) ? 'js' : '';
    if (!kind) continue;
    // The nearest package a test is in.
    let at = path.posix.dirname(file);
    if (kind === 'js') while (at !== '.' && !has(path.join(dir, at, 'package.json'))) at = path.posix.dirname(at);
    const key = `${kind}\0${kind === 'py' ? '.' : at}`;
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const out: Command[] = [];
  for (const [key, own] of groups) {
    const [kind, at = '.'] = key.split('\0') as [string, string], cwd = path.join(dir, at);
    if (kind === 'go') out.push({ command: 'go', args: ['test', '-count=1', '.'], cwd });
    else if (kind === 'py') {
      const plain = own.every((file) => /unittest/.test(fs.readFileSync(path.join(dir, file), 'utf8')) && !/pytest/.test(fs.readFileSync(path.join(dir, file), 'utf8')));
      out.push({ command: python(roots), args: plain ? ['-m', 'unittest', ...own] : ['-m', 'pytest', '-q', '-x', '-p', 'no:cacheprovider', ...own], cwd });
    } else {
      const about = [read(path.join(cwd, 'package.json')), read(path.join(dir, 'package.json'))];
      const uses = JSON.stringify(about.map((one) => [one?.scripts, one?.dependencies, one?.devDependencies]));
      const tests = own.map((file) => path.posix.relative(at, file));
      const tool = (name: string, args: string[], entry: string) => {
        for (const folder of [cwd, dir]) { const file = path.join(folder, 'node_modules', entry); if (has(file)) { out.push({ command: process.execPath, args: [file, ...args, ...tests], cwd }); return true; } }
        void name;
        return false;
      };
      const text = own.map((file) => fs.readFileSync(path.join(dir, file), 'utf8')).join('\n');
      if (/['"]node:test['"]/.test(text) || (/node (?:--[\w-]+(?:=\S+)? )*--test/.test(uses) && !/vitest|jest/.test(uses))) out.push({ command: process.execPath, args: ['--test', ...tests], cwd });
      else if (/vitest/.test(uses)) tool('vitest', ['run', '--no-cache'], 'vitest/vitest.mjs');
      else if (/jest/.test(uses)) tool('jest', ['--ci', '--no-cache', '--runTestsByPath'], 'jest/bin/jest.js');
      else if (/mocha/.test(uses)) tool('mocha', [], 'mocha/bin/mocha.js');
      // A plain script that stops when something is wrong.
      else if (/\bassert\b/.test(text)) for (const test of tests) out.push({ command: process.execPath, args: [test], cwd });
    }
  }
  return out;
}
function start({ command, args, cwd }: Command, dir: string, signal: AbortSignal | undefined): Promise<Ran> {
  const temp = path.join(dir, '.yamori-temp');
  fs.mkdirSync(temp, { recursive: true });
  const env: NodeJS.ProcessEnv = {};
  // Not the git or the test run this process is in.
  for (const [key, value] of Object.entries(process.env)) if (!/^(?:GIT_|NODE_TEST|NODE_OPTIONS$|VITEST|JEST_|PYTEST_)/.test(key)) env[key] = value;
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...env, CI: '1', TMPDIR: temp, TEMP: temp, TMP: temp, HOME: temp, USERPROFILE: temp, PYTHONPATH: [dir, path.join(dir, 'src')].join(path.delimiter), PYTHONDONTWRITEBYTECODE: '1', GOFLAGS: '-mod=mod', GOCACHE: path.join(temp, 'go'), GOPATH: process.env.GOPATH ?? path.join(os.homedir(), 'go') },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // A group of its own, to stop all it started.
      detached: process.platform !== 'win32',
    });
    let said = '', over = false;
    const hear = (chunk: Buffer) => { if (said.length < 200_000) said += String(chunk); };
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    const stop = () => {
      over = true;
      try {
        if (process.platform === 'win32' || !child.pid) child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* Ended already. */
      }
    };
    const timer = setTimeout(stop, TEST_LIMITS.ms);
    timer.unref?.();
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop, { once: true });
    const end = (ran: Ran) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(ran);
    };
    child.on('error', () => end('none'));
    child.on('close', (code) => {
      if (over || code === null) end('none');
      else if (code === 0) end(/no tests (?:found|ran)|# tests 0\b|Ran 0 tests/i.test(said) ? 'none' : 'passed');
      // The tool is not there, or found nothing to run (pytest: 5): nothing is said.
      else end(/No module named pytest|no test files|no tests ran/i.test(said) || code === 5 || code === 127 ? 'none' : 'failed');
    });
  });
}
/** Runs these test files in a scratch copy. `roots`: checkouts to take installed packages from. */
export async function runTests(dir: string, files: string[], roots: string[], signal?: AbortSignal): Promise<Ran> {
  const there = files.filter((file) => has(path.join(dir, file)));
  if (!there.length) return 'none';
  if (there.some((file) => /\.[cm]?[jt]sx?$/.test(file))) { const from = roots.find((root) => has(path.join(root, 'node_modules'))); if (from) packages(from, dir); }
  let ran: Ran = 'none';
  for (const command of commandsFor(dir, there, roots)) {
    const one = await start(command, dir, signal);
    if (one === 'failed') return 'failed';
    if (one === 'passed') ran = 'passed';
  }
  return ran;
}
