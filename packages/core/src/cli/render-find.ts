// `yamori find` for a person at a terminal: the same hits agents get (fitFindAnswer), laid
// out to read: where and what on one line, what it does, its stage, its callers, then its
// code, syntax-colored, with a line-number gutter. Agents and pipes keep the plain text
// (mcp/tools/find.ts), whose every token is counted.

import type { Answer } from '../mcp/tools/find.ts';
import type { CodeSpan, FindHit } from '../types.ts';
import { highlight } from './highlight.ts';
import type { Style } from './style.ts';

const range = (lines: [number, number]) => (lines[0] === lines[1] ? `${lines[0]}` : `${lines[0]}–${lines[1]}`);

// "231  def get_lr(it):" → " 231 │ def get_lr(it):", numbers right-aligned and dimmed,
// the code in its language's colors.
function gutter(s: Style, code: string, file: string, indent: number): string[] {
  const rows = code.split('\n').map((line) => /^(\d+)\s{1,2}(.*)$/.exec(line) ?? [line, '', line]);
  const width = Math.max(...rows.map((row) => (row[1] ?? '').length));
  const colored = highlight(
    rows.map((row) => row[2] ?? ''),
    file,
    s.color,
  );
  return rows.map(
    ([, number = ''], index) => `${' '.repeat(indent)}${s.dim(`${number.padStart(width)} │`)} ${colored[index] ?? ''}`,
  );
}
// A hit shown by its first line only.
const signature = (s: Style, hit: FindHit) =>
  `  ${s.dim(`${hit.lines[0]} │`)} ${highlight([hit.signature ?? ''], hit.file, s.color)[0]}`;

// "Called from a, b, c" on as few lines as fit, breaking only between items.
function list(s: Style, label: string, items: string[]): string[] {
  const rows: string[] = [];
  let line = `  ${label} `;
  for (const [index, item] of items.entries()) {
    const piece = `${item}${index < items.length - 1 ? ',' : ''}`;
    if (line.trim() !== label && line.length + piece.length > s.width) {
      rows.push(line.trimEnd());
      line = '    ';
    }
    line += `${piece} `;
  }
  rows.push(line.trimEnd());
  return rows.map((row) => s.dim(row));
}

function cutNote(s: Style, span: { complete?: boolean; omitted?: [number, number] }, indent: number): string[] {
  return span.omitted ? [`${' '.repeat(indent)}${s.dim(`… lines ${range(span.omitted)} left out`)}`] : [];
}

function renderHit(s: Style, hit: FindHit, brief: boolean): string[] {
  const out = [
    `${s.accent(`${hit.file}:${range(hit.lines)}`)}  ${s.bold(hit.symbol)}${hit.fresh === false ? `  ${s.warn('map older than file')}` : ''}`,
  ];
  if (hit.does) out.push(s.wrap(hit.does, 2));
  if (hit.stage) out.push(s.dim(`  ${[hit.part, hit.stage].filter(Boolean).join(' › ')}`));
  const callers = (hit.callerLines ?? []).slice(0, 3).map((line) => line.split(' | ')[0] ?? line);
  if (callers.length) out.push(...list(s, 'Called from', callers));
  if (!brief) {
    if (hit.code) out.push('', ...gutter(s, hit.code, hit.file, 2), ...cutNote(s, hit, 2));
    else if (hit.signature) out.push('', signature(s, hit));
    for (const callee of hit.callees ?? []) out.push('', ...renderCallee(s, callee));
  } else if (hit.signature) out.push(signature(s, hit));
  return out;
}

function renderCallee(s: Style, callee: CodeSpan): string[] {
  return [
    `  ${s.dim('→ calls')} ${s.bold(callee.symbol)}  ${s.accent(`${callee.file}:${range(callee.lines)}`)}`,
    ...(callee.code ? gutter(s, callee.code, callee.file, 4) : []),
    ...cutNote(s, callee, 4),
  ];
}

export function renderFindStyled(answer: Answer, query: string, s: Style, brief = false): string {
  if (!answer.hits.length) {
    const lines = [`${s.mark('fail')} No match in the map for ${s.bold(`"${query}"`)}.`];
    // `check` is a search to run as it is (a grep command), as agents are told.
    if (answer.check) lines.push(`${s.dim('  Try:')} ${s.code(answer.check)}`);
    return lines.join('\n');
  }
  const out: string[] = [];
  answer.hits.forEach((hit, index) => {
    if (index) out.push('', s.dim('─'.repeat(Math.min(s.width, 40))), '');
    out.push(...renderHit(s, hit, brief));
  });
  if (answer.confidence === 'low')
    out.push(
      '',
      `${s.mark('warn')} ${s.warn('Low confidence:')} the top hits score close.${answer.check ? `\n  ${s.dim('To check:')} ${s.code(answer.check)}` : ''}`,
    );
  if (answer.more)
    out.push('', s.dim(`+${answer.more} more ${answer.more === 1 ? 'hit' : 'hits'}. Show up to 10 with --limit 10.`));
  return out.join('\n');
}

// A person at a terminal, not an agent running a shell command: Claude Code and Codex set
// these in the commands they run, sometimes in a terminal of their own.
export function humanTerminal(stdout: { isTTY?: boolean }, env: NodeJS.ProcessEnv): boolean {
  if (!stdout.isTTY || env.TERM === 'dumb') return false;
  return !Object.keys(env).some((key) => key === 'CLAUDECODE' || key.startsWith('CODEX_') || key === 'YAMORI_PLAIN');
}
