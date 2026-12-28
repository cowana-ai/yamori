// The timeline's git: read-only, and only `git log`, `git show`, `git diff` and
// `git cat-file` (DESIGN.md v5; any other command throws before it runs). No inherited
// GIT_* variables, no prompts, no optional locks (so not even an index refresh writes).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TimelineCommit } from './types.ts';

const ALLOWED = new Set(['log', 'show', 'diff', 'cat-file']);
// The empty tree: a root commit's "parent".
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function env(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) out[key] = value;
  return { ...out, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
}
const BASE = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-c', 'log.showSignature=false'];

/** One read-only git command in the project. */
export function git(cwd: string, args: string[], input?: string): Promise<string> {
  if (!ALLOWED.has(args[0] ?? '')) return Promise.reject(new Error(`timeline: git ${args[0]} is not read-only here`));
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...BASE, ...args],
      { cwd, env: env(), maxBuffer: 512 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr: String(stderr) })) : resolve(stdout)),
    );
    if (input !== undefined) child.stdin?.end(input);
  });
}

/** `git cat-file --batch`: each object's bytes as text (undefined: missing), in order. */
export function catFile(
  cwd: string,
  specs: string[],
  also: Record<string, string> = {},
): Promise<(string | undefined)[]> {
  if (!specs.length) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...BASE, 'cat-file', '--batch'], {
      cwd,
      env: { ...env(), ...also },
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', () => {
      const all = Buffer.concat(chunks);
      const out: (string | undefined)[] = [];
      let at = 0;
      for (let n = 0; n < specs.length; n++) {
        const end = all.indexOf(10, at);
        if (end < 0) break;
        const header = all.subarray(at, end).toString();
        at = end + 1;
        const match = /^[0-9a-f]+ \w+ (\d+)$/.exec(header);
        if (!match) {
          out.push(undefined);
          continue;
        }
        const size = Number(match[1]);
        out.push(all.subarray(at, at + size).toString('utf8'));
        at += size + 1;
      }
      resolve(out);
    });
    child.stdin.end(`${specs.join('\n')}\n`);
  });
}

/** `git cat-file --batch-check`: each object's id (undefined: missing), in order. */
export async function objectIds(cwd: string, specs: string[]): Promise<(string | undefined)[]> {
  if (!specs.length) return [];
  const out = await git(cwd, ['cat-file', '--batch-check=%(objectname)'], `${specs.join('\n')}\n`);
  return out
    .split('\n')
    .slice(0, specs.length)
    .map((line) => (/^[0-9a-f]{40,64}$/.test(line) ? line : undefined));
}

// Record and field separators that never occur in commit metadata.
const RS = '\x1e';
const FS = '\x1f';
export const LOG_FORMAT = `${RS}%H${FS}%P${FS}%T${FS}%an${FS}%ae${FS}%at${FS}%ct${FS}%s${FS}%(trailers:unfold=true,only=true)${FS}`;

/** `git log -z --name-status` in LOG_FORMAT, as commits with their changed paths. */
export function parseLog(text: string): TimelineCommit[] {
  const out: TimelineCommit[] = [];
  for (const record of text.split(RS)) {
    if (!record) continue;
    const fields = record.split(FS);
    if (fields.length < 10) continue;
    const [sha, parents, tree, name, email, at, ct, subject, trailers] = fields as string[];
    const rest = fields
      .slice(9)
      .join(FS)
      .replace(/^\0?\n?/, '');
    const tokens = rest.split('\0');
    const paths: TimelineCommit['paths'] = [];
    for (let i = 0; i < tokens.length; ) {
      const status = tokens[i] ?? '';
      if (!/^[ACDMRTUX]\d*$/.test(status)) {
        i++;
        continue;
      }
      const kind = status[0] as TimelineCommit['paths'][number]['status'];
      if (kind === 'R' || kind === 'C') {
        const from = tokens[i + 1] ?? '';
        const path = tokens[i + 2] ?? '';
        if (path) paths.push({ status: kind, path, from });
        i += 3;
      } else {
        const path = tokens[i + 1] ?? '';
        if (path) paths.push({ status: kind, path });
        i += 2;
      }
    }
    const list = (parents ?? '').split(' ').filter(Boolean);
    out.push({
      sha: sha as string,
      parents: list,
      tree: tree as string,
      author: { name: name as string, email: email as string },
      authorTime: Number(at) * 1000,
      commitTime: Number(ct) * 1000,
      subject: subject as string,
      trailers: (trailers ?? '')
        .split('\n')
        .map((line) => /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line.trim()))
        .filter((match): match is RegExpExecArray => !!match)
        .map((match) => ({ key: match[1] as string, value: (match[2] as string).trim() })),
      paths: paths.sort((a, b) => a.path.localeCompare(b.path)),
      merge: list.length > 1,
    });
  }
  return out;
}

// --- whose commits are "You": the user's email from git's config files ----------------------
// Read as files, not with a git command: the repository's own config (a linked worktree's
// common config too), then the global ones. Only [user] email; no includes.
function configEmail(file: string): string | undefined {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  let section = '';
  let found: string | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/[#;].*$/, '').trim();
    const head = /^\[([^\]\s"]+)(?:\s+"[^"]*")?\]$/.exec(line);
    if (head) {
      section = (head[1] as string).toLowerCase();
      continue;
    }
    const pair = /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(line);
    if (section === 'user' && pair && (pair[1] as string).toLowerCase() === 'email')
      found = (pair[2] as string).replace(/^"(.*)"$/, '$1').trim();
  }
  return found || undefined;
}
/** The user's git email for this repository (its config over the global ones), lower case. */
export function userEmail(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const home = env.HOME || os.homedir();
  const files: string[] = [];
  const dotGit = path.join(root, '.git');
  try {
    if (fs.statSync(dotGit).isDirectory()) files.push(path.join(dotGit, 'config'));
    else {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim();
      if (gitdir) {
        const dir = path.resolve(root, gitdir);
        let common = dir;
        try {
          common = path.resolve(dir, fs.readFileSync(path.join(dir, 'commondir'), 'utf8').trim());
        } catch {
          /* Not a linked worktree. */
        }
        files.push(path.join(dir, 'config.worktree'), path.join(common, 'config'));
      }
    }
  } catch {
    /* Not a git folder: the global config only. */
  }
  files.push(
    env.GIT_CONFIG_GLOBAL || path.join(home, '.gitconfig'),
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config'),
  );
  for (const file of files) {
    const email = configEmail(file);
    if (email) return email.toLowerCase();
  }
  return undefined;
}

/**
 * The checked-out branch, read from HEAD as a file (no git command): its name, or the commit
 * a detached HEAD points at. A linked worktree's HEAD is in its own git folder.
 */
export function currentBranch(root: string): { name?: string; detached?: string } {
  let dir = path.join(root, '.git');
  try {
    if (!fs.statSync(dir).isDirectory()) {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dir, 'utf8'))?.[1]?.trim();
      if (!gitdir) return {};
      dir = path.resolve(root, gitdir);
    }
    const head = fs.readFileSync(path.join(dir, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head)?.[1];
    if (ref) return { name: ref };
    return /^[0-9a-f]{40,64}$/.test(head) ? { detached: head } : {};
  } catch {
    return {};
  }
}
