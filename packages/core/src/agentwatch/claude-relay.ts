// Claude Code's usage (its 5-hour and weekly limits) is given to one program only: its status
// line command, on each update, while a session is open. Show usage (Claude Code's card on the
// map) puts a small relay in front of the status line you have: it keeps the last input that
// carried the limits, in Yamori's folder, then runs your status line with the same input and
// prints what it prints. Stop puts your status line back as it was. Nothing else is changed,
// and the relay is a plain shell script, so it runs the same from VS Code, the CLI or the binary.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeDir } from '../paths.ts';
import type { AgentUsage, UsageWindow } from './inventory.ts';

// The relay's file name: how Yamori knows the status line is its own.
export const RELAY_NAME = 'yamori-claude-statusline.sh';

export interface RelayPlaces {
  // Yamori's folder (~/.yamori): the relay, the status line it wraps, and the last limits.
  yamori?: string;
  // Claude Code's settings.json (~/.claude, or $CLAUDE_CONFIG_DIR).
  settings?: string;
}
export function relayFiles({ yamori = homeDir(), settings }: RelayPlaces = {}) {
  const dir = path.join(yamori, 'usage');
  return {
    dir,
    script: path.join(dir, RELAY_NAME),
    // The status line that was there before, as Claude Code had it (restored by Stop).
    before: path.join(dir, 'claude-statusline-before.json'),
    // Its command, run by the relay with the same input.
    previous: path.join(dir, 'claude-statusline-previous.sh'),
    // The last input that carried rate_limits.
    last: path.join(dir, 'claude-statusline-last.json'),
    settings:
      settings ?? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'),
  };
}

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
// The relay itself: POSIX sh, no other program needed. It keeps an input only when it has the
// limits (Claude Code sends them to subscribers, after the first answer), atomically.
const relayScript = (files: ReturnType<typeof relayFiles>) => `#!/bin/sh
# Yamori: keeps the usage limits Claude Code gives its status line, then runs the status line you
# had before (${files.previous}) with the same input. Stop showing usage on the map undoes this.
payload=$(cat)
case "$payload" in
  *'"rate_limits"'*)
    tmp=${quote(files.last)}.$$
    if printf '%s' "$payload" > "$tmp" 2>/dev/null; then mv -f "$tmp" ${quote(files.last)} 2>/dev/null || rm -f "$tmp"; fi
    ;;
esac
if [ -f ${quote(files.previous)} ]; then
  printf '%s' "$payload" | /bin/sh ${quote(files.previous)}
fi
`;

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined;
function readSettings(file: string): Obj {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  const parsed = obj(JSON.parse(text));
  if (!parsed) throw new Error(`${file} is not a JSON object`);
  return parsed;
}
function writeAtomic(file: string, text: string, mode?: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.yamori-${process.pid}`;
  fs.writeFileSync(tmp, text, mode ? { mode } : {});
  fs.renameSync(tmp, file);
}
const isRelay = (statusLine: unknown) => {
  const command = obj(statusLine)?.command;
  return typeof command === 'string' && command.includes(RELAY_NAME);
};

/** Whether Claude Code's status line is Yamori's relay now. */
export function relayOn(places: RelayPlaces = {}): boolean {
  try {
    return isRelay(readSettings(relayFiles(places).settings).statusLine);
  } catch {
    return false;
  }
}

/** Show usage: the relay goes in front of the status line you have. Stop (`remove`): your status
 * line goes back exactly as it was. One line each, for the card. */
export function claudeRelay(options: RelayPlaces & { remove?: boolean } = {}): string[] {
  const files = relayFiles(options);
  const settings = readSettings(files.settings);
  if (options.remove) {
    if (!isRelay(settings.statusLine)) return ['Claude Code: its status line is not Yamori’s; nothing changed'];
    let before: unknown;
    try {
      before = JSON.parse(fs.readFileSync(files.before, 'utf8')).statusLine;
    } catch {
      before = undefined;
    }
    const next = { ...settings };
    if (obj(before)) next.statusLine = before;
    else delete next.statusLine;
    writeAtomic(files.settings, `${JSON.stringify(next, null, 2)}\n`);
    for (const file of [files.script, files.previous, files.before, files.last]) fs.rmSync(file, { force: true });
    return ['Claude Code: status line put back; usage no longer shown'];
  }
  if (isRelay(settings.statusLine)) return ['Claude Code: usage already shown'];
  const before = obj(settings.statusLine);
  fs.mkdirSync(files.dir, { recursive: true });
  writeAtomic(files.before, `${JSON.stringify({ statusLine: before ?? null }, null, 2)}\n`);
  const command = before?.type === 'command' && typeof before.command === 'string' ? before.command : '';
  if (command) writeAtomic(files.previous, `${command}\n`, 0o644);
  else fs.rmSync(files.previous, { force: true });
  writeAtomic(files.script, relayScript(files), 0o755);
  writeAtomic(
    files.settings,
    `${JSON.stringify({ ...settings, statusLine: { ...(before ?? {}), type: 'command', command: `/bin/sh ${quote(files.script)}` } }, null, 2)}\n`,
  );
  return [command ? 'Claude Code: usage shown; your status line runs as before' : 'Claude Code: usage shown'];
}

const LABELS: Record<string, string> = { five_hour: '5-hour', seven_day: 'weekly', spend_limit: 'spend' };
/** The limits from the last status line input that had them. A window whose reset has passed
 * since then reads 0% (Claude Code drops a window once it resets). */
export function claudeUsage(options: RelayPlaces & { now?: number } = {}): AgentUsage | undefined {
  const files = relayFiles(options);
  const now = options.now ?? Date.now();
  let limits: Obj | undefined, asOf: number;
  try {
    limits = obj(obj(JSON.parse(fs.readFileSync(files.last, 'utf8')))?.rate_limits);
    asOf = fs.statSync(files.last).mtimeMs;
  } catch {
    return undefined;
  }
  const windows = Object.entries(limits ?? {})
    .map(([key, value]) => [key, obj(value)] as const)
    .filter((pair): pair is readonly [string, Obj] => !!pair[1] && Number.isFinite(Number(pair[1].used_percentage)))
    .map(([key, value]): UsageWindow => {
      const resetsAt = Number(value.resets_at) > 0 ? Number(value.resets_at) * 1000 : undefined;
      const reset = resetsAt !== undefined && resetsAt <= now;
      return {
        label: LABELS[key] ?? key.replace(/_/g, ' '),
        used: reset ? 0 : Math.max(0, Math.round(Number(value.used_percentage))),
        ...(resetsAt && !reset ? { resetsAt } : {}),
        ...(reset ? { reset: true } : {}),
      };
    });
  return windows.length ? { windows, asOf, from: 'statusline' } : undefined;
}
