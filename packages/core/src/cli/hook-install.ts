// biome-ignore-all lint/suspicious/noExplicitAny: agents' settings files are untyped JSON.
// `yamori hook install <claude|codex>`: registers `yamori hook` with the agent's hooks,
// so Yamori works inside the agent's own loop instead of as a tool it has to choose:
//   grep    PostToolUse on Grep and shell searches: the functions the matches are in
//   read    PostToolUse on Read and shell reads: callers and callees of what was read
//   prompt  UserPromptSubmit (opt-in): the question's best functions before the first
//           step; off by default, since it guesses before the agent has shown intent
// Claude Code: ~/.claude/settings.json. Codex: ~/.codex/hooks.json (Codex asks you to
// trust a new hook once, in /hooks). Entries already there stay; Yamori's own are
// replaced. --print shows the entries and changes nothing; --remove takes them out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { binaryPath } from '../paths.ts';

export type HookAgent = 'claude' | 'codex';
export type HookEvent = 'prompt' | 'grep' | 'read';
export const HOOK_EVENTS: readonly HookEvent[] = ['grep', 'read', 'prompt'];
export const DEFAULT_EVENTS: readonly HookEvent[] = ['grep', 'read'];

// What the hook runs. Hooks run on every prompt and every search, so a resolved path
// (a Node start, ~0.1 s) beats npx (a package lookup each time): the binary, else this
// installation of yamori, else npx when this copy lives in npx's throwaway cache.
export function hookLaunch(
  argv1: string | undefined = process.argv[1],
  binary: string | undefined = binaryPath(),
): { command: string; note?: string } {
  if (binary) return { command: `${quote(binary)} hook` };
  let script: string | undefined;
  try {
    script = argv1 ? fs.realpathSync(argv1) : undefined;
  } catch {
    script = undefined;
  }
  if (script && !script.split(path.sep).includes('_npx'))
    return { command: `${quote(process.execPath)} ${quote(script)} hook` };
  return {
    command: 'npx -y yamori hook',
    note: 'Hooks run on every prompt and search; `npm i -g yamori` and running this again makes each call faster.',
  };
}
const quote = (value: string) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);

export function settingsFile(agent: HookAgent, home = os.homedir()): string {
  return agent === 'claude' ? path.join(home, '.claude', 'settings.json') : path.join(home, '.codex', 'hooks.json');
}

const isOurs = (entry: any) =>
  Array.isArray(entry?.hooks) &&
  entry.hooks.some(
    (hook: any) =>
      typeof hook?.command === 'string' && /yamori/i.test(hook.command) && /\shook$/.test(hook.command.trim()),
  );

// The agent's settings with Yamori's hook entries replaced (or removed).
export function withHooks(settings: any, agent: HookAgent, events: HookEvent[], command: string, remove = false): any {
  const next = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  next.hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};
  const wanted: Record<string, any> = {
    ...(events.includes('prompt') ? { UserPromptSubmit: { hooks: [{ type: 'command', command, timeout: 30 }] } } : {}),
    ...(events.includes('grep') || events.includes('read')
      ? {
          PostToolUse: {
            matcher:
              agent === 'claude'
                ? [
                    ...(events.includes('grep') ? ['Grep'] : []),
                    ...(events.includes('read') ? ['Read'] : []),
                    'Bash',
                  ].join('|')
                : '^Bash$',
            hooks: [{ type: 'command', command, timeout: 30 }],
          },
        }
      : {}),
  };
  for (const event of ['UserPromptSubmit', 'PostToolUse']) {
    const kept = (Array.isArray(next.hooks[event]) ? next.hooks[event] : []).filter((entry: any) => !isOurs(entry));
    if (!remove && wanted[event]) kept.push(wanted[event]);
    if (kept.length) next.hooks[event] = kept;
    else delete next.hooks[event];
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return next;
}

export interface HookInstallOptions {
  events?: HookEvent[];
  print?: boolean;
  remove?: boolean;
  home?: string;
}

export function hookInstall(
  agent: HookAgent,
  options: HookInstallOptions = {},
): { file: string; changed: boolean; settings: any; note?: string } {
  const file = settingsFile(agent, options.home);
  const launch = hookLaunch();
  let current: any = {};
  if (fs.existsSync(file)) {
    try {
      current = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`${file} is not valid JSON; fix it first, then run this again.`);
    }
  }
  const settings = withHooks(current, agent, options.events ?? [...DEFAULT_EVENTS], launch.command, options.remove);
  const changed = JSON.stringify(settings) !== JSON.stringify(current);
  if (changed && !options.print) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`);
    fs.renameSync(temp, file);
  }
  return { file, changed, settings, ...(launch.note ? { note: launch.note } : {}) };
}

const NAMES: Record<HookAgent, string> = { claude: 'Claude Code', codex: 'Codex' };

// `yamori hook install <claude|codex> [--events prompt,grep] [--print] [--remove]`.
export function hookInstallCommand(argv: string[]): number {
  const agent = argv[0] as HookAgent;
  if (agent !== 'claude' && agent !== 'codex') {
    process.stderr.write('yamori hook install: claude or codex.\n');
    return 2;
  }
  const at = argv.indexOf('--events');
  const events =
    at >= 0
      ? String(argv[at + 1] || '')
          .split(',')
          .filter(Boolean)
      : [...HOOK_EVENTS];
  if (!events.length || events.some((event) => !HOOK_EVENTS.includes(event as HookEvent))) {
    process.stderr.write('yamori hook install: --events is a list of grep, read and prompt.\n');
    return 2;
  }
  try {
    const result = hookInstall(agent, {
      events: events as HookEvent[],
      print: argv.includes('--print'),
      remove: argv.includes('--remove'),
    });
    if (argv.includes('--print'))
      process.stdout.write(`${result.file}\n${JSON.stringify(result.settings.hooks ?? {}, null, 2)}\n`);
    else if (!result.changed)
      process.stdout.write(
        `${NAMES[agent]} already has ${argv.includes('--remove') ? 'no Yamori hooks' : "Yamori's hooks"} (${result.file}).\n`,
      );
    else
      process.stdout.write(
        `${argv.includes('--remove') ? 'Removed' : 'Added'} Yamori's hooks ${argv.includes('--remove') ? 'from' : 'to'} ${NAMES[agent]} (${result.file}).${agent === 'codex' && !argv.includes('--remove') ? ' Codex asks you to trust a new hook once: open /hooks in Codex.' : ''}\n`,
      );
    if (result.note && !argv.includes('--remove')) process.stdout.write(`${result.note}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`yamori hook install: ${(error as Error).message}\n`);
    return 1;
  }
}
