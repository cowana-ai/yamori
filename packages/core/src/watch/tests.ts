// The tests behind confirmed "must stay true" lines (local agent spec §3.2, W6). Once
// the main agent wrote a test for a line (and you approved it), later commits are
// caught by the test runner, not the model: the project's own test file is run with its
// own runner (pytest or unittest for Python, node --test for JavaScript and TypeScript)
// and a failure becomes a nudge with the output. Only with the watcher on, in a trusted
// project, when the machine is free; a file with no known runner is left alone.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TEST_NAME = /(^|\/)(tests?|__tests__|spec)\/|(^|\/)test_[^/]+\.py$|_test\.(py|go)$|\.(test|spec)\.[cm]?[jt]sx?$/;
export const isTestFile = (rel: string): boolean => TEST_NAME.test(rel);

const run = (command: string, args: string[], cwd: string, timeout: number) =>
  new Promise<{ code: number; output: string }>((resolve) =>
    execFile(command, args, { cwd, timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({
        code: error
          ? typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code ?? 1)
            : 1
          : 0,
        output: `${stdout}${stderr}`,
      }),
    ),
  );

let pytest: Promise<boolean> | undefined;
const python = process.platform === 'win32' ? 'python' : 'python3';
export async function testCommand(root: string, rel: string): Promise<{ command: string; args: string[] } | undefined> {
  if (/\.py$/.test(rel)) {
    pytest ||= run(python, ['-c', 'import pytest'], root, 15_000).then((result) => result.code === 0);
    return (await pytest)
      ? { command: python, args: ['-m', 'pytest', '-q', '-x', rel] }
      : { command: python, args: ['-m', 'unittest', '-q', rel] };
  }
  if (/\.[cm]?[jt]sx?$/.test(rel)) return { command: process.execPath, args: ['--test', rel] };
  return undefined;
}

export async function runTest(
  root: string,
  rel: string,
  timeoutMs = 120_000,
): Promise<{ ok: boolean; output: string } | undefined> {
  if (!fs.existsSync(path.join(root, ...rel.split('/')))) return undefined;
  const command = await testCommand(root, rel);
  if (!command) return undefined;
  const result = await run(command.command, command.args, root, timeoutMs);
  return { ok: result.code === 0, output: result.output };
}

// The last lines of a failure, for the nudge (no source beyond what the runner printed).
export const failureExcerpt = (output: string): string =>
  output
    .trim()
    .split('\n')
    .filter((line) => line.trim())
    .slice(-12)
    .join('\n')
    .slice(-600);

// Which test the main agent wrote for a line: a test file changed after the nudge was
// made that mentions the cited file's module. Newest first.
export function findNewTest(root: string, cited: string, since: number, candidates: string[]): string | undefined {
  const module = path.posix.basename(cited).replace(/\.[^.]+$/, '');
  const found = candidates
    .filter(isTestFile)
    .map((rel) => {
      try {
        const full = path.join(root, ...rel.split('/'));
        const stat = fs.statSync(full);
        return stat.mtimeMs >= since - 60_000 && fs.readFileSync(full, 'utf8').includes(module)
          ? { rel, at: stat.mtimeMs }
          : undefined;
      } catch {
        return undefined;
      }
    })
    .filter((item): item is { rel: string; at: number } => !!item)
    .sort((a, b) => b.at - a.at);
  return found[0]?.rel;
}
