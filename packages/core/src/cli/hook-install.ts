// biome-ignore-all lint/suspicious/noExplicitAny: agents' settings files are untyped JSON.
// `yamori hook install <claude|codex|grok|antigravity>`: registers `yamori hook` with the agent's hooks,
// so Yamori works inside the agent's own loop instead of as a tool it has to choose:
//   grep    PostToolUse on Grep and shell searches: the functions the matches are in
//   read    PostToolUse on Read and shell reads: callers and callees of what was read
// Claude Code: ~/.claude/settings.json. Codex: ~/.codex/hooks.json (Codex asks you to
// trust a new hook once, in /hooks). Grok: ~/.grok/hooks/yamori.json. Antigravity: a "yamori"
// entry in ~/.gemini/config/hooks.json, which also hands the answer over before its next model
// call. Entries already there stay; Yamori's own are replaced. --print shows the entries and changes nothing; --remove takes them out.
// --history (Claude Code only) adds Yamori history's own hooks instead, PostToolUse on
// edits and shell commands and Stop, which run `yamori hook history` (history/hook.ts);
// they are separate entries, never added by a plain install.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ANTIGRAVITY_HOOK,
  DEFAULT_EVENTS,
  HOOK_EVENTS,
  type HookAgent,
  type HookEvent,
  hookSettings,
  settingsFile,
  withHistoryHooks,
  withHooks,
} from '../mcp/hooks-config.ts';
import { binaryPath } from '../paths.ts';

export { DEFAULT_EVENTS, HOOK_EVENTS, type HookAgent, type HookEvent, settingsFile, withHooks };

// What the hook runs. Hooks run on every search and read, so a resolved path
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
    note: 'Hooks run on every search and read; `npm i -g yamori` and running this again makes each call faster.',
  };
}
const quote = (value: string) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);

export interface HookInstallOptions {
  events?: HookEvent[];
  print?: boolean;
  remove?: boolean;
  home?: string;
  // Yamori history's hooks instead of grep/read/edit (Claude Code only).
  history?: boolean;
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
  const settings = options.history
    ? withHistoryHooks(current, `${launch.command} history`, options.remove)
    : hookSettings(agent, current, options.events ?? [...DEFAULT_EVENTS], launch.command, options.remove);
  const changed = JSON.stringify(settings) !== JSON.stringify(current);
  if (changed && !options.print) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`);
    fs.renameSync(temp, file);
  }
  return { file, changed, settings, ...(launch.note ? { note: launch.note } : {}) };
}

const NAMES: Record<HookAgent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity',
};

// `yamori hook install <claude|codex|grok|antigravity> [--events grep,read] [--print] [--remove]`.
export function hookInstallCommand(argv: string[]): number {
  const agent = argv[0] as HookAgent;
  if (!(agent in NAMES)) {
    process.stderr.write('yamori hook install: claude, codex, grok or antigravity.\n');
    return 2;
  }
  const history = argv.includes('--history');
  if (history && agent !== 'claude') {
    process.stderr.write("yamori hook install: --history is for Claude Code's hooks only.\n");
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
    process.stderr.write('yamori hook install: --events is a list of grep, read and edit.\n');
    return 2;
  }
  try {
    const result = hookInstall(agent, {
      events: events as HookEvent[],
      print: argv.includes('--print'),
      remove: argv.includes('--remove'),
      history,
    });
    const what = history ? "Yamori history's hooks" : "Yamori's hooks";
    if (argv.includes('--print'))
      process.stdout.write(
        `${result.file}\n${JSON.stringify((agent === 'antigravity' ? result.settings[ANTIGRAVITY_HOOK] : result.settings.hooks) ?? {}, null, 2)}\n`,
      );
    else if (!result.changed)
      process.stdout.write(
        `${NAMES[agent]} already has ${argv.includes('--remove') ? `no ${history ? 'Yamori history hooks' : 'Yamori hooks'}` : what} (${result.file}).\n`,
      );
    else
      process.stdout.write(
        `${argv.includes('--remove') ? 'Removed' : 'Added'} ${what} ${argv.includes('--remove') ? 'from' : 'to'} ${NAMES[agent]} (${result.file}).${agent === 'codex' && !argv.includes('--remove') ? ' Codex asks you to trust a new hook once: open /hooks in Codex.' : ''}${history && !argv.includes('--remove') ? ' They snapshot only folders Yamori already keeps a history for.' : ''}\n`,
      );
    if (result.note && !argv.includes('--remove')) process.stdout.write(`${result.note}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`yamori hook install: ${(error as Error).message}\n`);
    return 1;
  }
}
