// Core's logger: stderr only (stdout is the MCP channel), level from YAMORI_LOG
// (default warn), and optionally a file under ~/.yamori/logs rotated at 1 MB with
// 3 old files kept. Messages pass through the engine's redact().
import fs from 'node:fs';
import path from 'node:path';
import engine from '../engine/engine.cjs';
import type { Logger } from './types.ts';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
type Level = (typeof LEVELS)[number];
export const LOG_FILE_BYTES = 1_000_000;
export const LOG_FILES_KEPT = 3;

export interface LoggerOptions {
  level?: string;
  file?: string;
  write?: (line: string) => void;
}

function rotate(file: string): void {
  try {
    if (fs.statSync(file).size < LOG_FILE_BYTES) return;
  } catch {
    return;
  }
  for (let i = LOG_FILES_KEPT - 1; i >= 1; i--) {
    try {
      fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    } catch {
      /* Not there yet. */
    }
  }
  try {
    fs.renameSync(file, `${file}.1`);
  } catch {
    /* Another process rotated it. */
  }
  try {
    fs.rmSync(`${file}.${LOG_FILES_KEPT + 1}`, { force: true });
  } catch {
    /* Best effort. */
  }
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const wanted = (options.level ?? process.env.YAMORI_LOG ?? 'warn').toLowerCase();
  const min = Math.max(0, LEVELS.indexOf(LEVELS.includes(wanted as Level) ? (wanted as Level) : 'warn'));
  const write = options.write ?? ((line: string) => process.stderr.write(line));
  if (options.file) fs.mkdirSync(path.dirname(options.file), { recursive: true, mode: 0o700 });
  const log = (level: Level) => (msg: string, data?: unknown) => {
    if (LEVELS.indexOf(level) < min) return;
    let extra = '';
    if (data !== undefined) {
      try {
        extra = ` ${data instanceof Error ? data.message : JSON.stringify(data)}`;
      } catch {
        extra = ' [unserializable]';
      }
    }
    const line = `${new Date().toISOString()} ${level} ${engine.redact(msg + extra)}\n`;
    write(line);
    if (options.file) {
      rotate(options.file);
      try {
        fs.appendFileSync(options.file, line, { mode: 0o600 });
      } catch {
        /* Logging never breaks the caller. */
      }
    }
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}
