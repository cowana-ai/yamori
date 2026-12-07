// Diff helpers shared by the parsers: unified diffs, Claude's structuredPatch, Codex
// apply_patch text, and hunks rebuilt from old/new strings or a whole new file.
import type { FilePatch, Hunk } from '../types.ts';

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

// One hunk from lines prefixed ' ', '-', '+' ("\ No newline" lines are skipped).
export function hunkFromLines(
  lines: string[],
  at: { oldStart?: number; oldLines?: number; newStart?: number; newLines?: number } = {},
): Hunk {
  const removed: string[] = [];
  const added: string[] = [];
  const context: string[] = [];
  for (const line of lines) {
    if (line.startsWith('\\')) continue;
    const mark = line[0];
    const body = line.slice(1);
    if (mark === '-') removed.push(body);
    else if (mark === '+') added.push(body);
    else context.push(mark === ' ' ? body : line);
  }
  return {
    oldStart: at.oldStart ?? 0,
    oldLines: at.oldLines ?? removed.length + context.length,
    newStart: at.newStart ?? 0,
    newLines: at.newLines ?? added.length + context.length,
    removed,
    added,
    ...(context.length ? { context } : {}),
  };
}

/** Hunks of a unified diff body (the part from the first "@@"); file headers are skipped. */
export function parseUnifiedDiff(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let header: RegExpExecArray | null = null;
  let body: string[] = [];
  const flush = () => {
    if (!header) return;
    hunks.push(
      hunkFromLines(body, {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
      }),
    );
  };
  for (const line of splitLines(diff)) {
    const next = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (next) {
      flush();
      header = next;
      body = [];
    } else if (header && !/^(?:---|\+\+\+) /.test(line)) body.push(line);
  }
  flush();
  return hunks;
}

// Claude Code's structuredPatch: [{oldStart, oldLines, newStart, newLines, lines}].
export function hunksFromStructuredPatch(patch: unknown): Hunk[] | undefined {
  if (!Array.isArray(patch)) return undefined;
  const hunks: Hunk[] = [];
  for (const item of patch) {
    if (!item || typeof item !== 'object' || !Array.isArray(item.lines)) return undefined;
    hunks.push(
      hunkFromLines(
        item.lines.map((line: unknown) => String(line)),
        {
          oldStart: Number(item.oldStart) || 0,
          oldLines: Number(item.oldLines) || 0,
          newStart: Number(item.newStart) || 0,
          newLines: Number(item.newLines) || 0,
        },
      ),
    );
  }
  return hunks;
}

/** An edit known only by its old and new text: the change, without line numbers. */
export function hunkFromStrings(oldText: string, newText: string): Hunk {
  const removed = splitLines(oldText);
  const added = splitLines(newText);
  // Lines both sides share at the start and end are context, not a change.
  let head = 0;
  while (head < removed.length && head < added.length && removed[head] === added[head]) head++;
  let tail = 0;
  while (
    tail < removed.length - head &&
    tail < added.length - head &&
    removed[removed.length - 1 - tail] === added[added.length - 1 - tail]
  )
    tail++;
  const context = [...removed.slice(0, head), ...removed.slice(removed.length - tail)];
  return {
    oldStart: 0,
    oldLines: removed.length,
    newStart: 0,
    newLines: added.length,
    removed: removed.slice(head, removed.length - tail),
    added: added.slice(head, added.length - tail),
    ...(context.length ? { context } : {}),
  };
}

/** A whole file written: every line added (exact when the file is new). */
export function hunkFromContent(content: string): Hunk {
  const added = splitLines(content);
  return { oldStart: 0, oldLines: 0, newStart: added.length ? 1 : 0, newLines: added.length, removed: [], added };
}

/** The files a Codex apply_patch text changes, with their hunks (no line numbers). */
export function parseApplyPatch(text: string): FilePatch[] {
  const patches: FilePatch[] = [];
  let current: FilePatch | undefined;
  let body: string[] = [];
  const flushHunk = () => {
    if (current && body.length) current.hunks.push(hunkFromLines(body));
    body = [];
  };
  const flushFile = () => {
    flushHunk();
    if (current) patches.push(current);
    current = undefined;
  };
  for (const line of splitLines(text)) {
    const file = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (file) {
      flushFile();
      const kind = file[1];
      current = {
        path: (file[2] ?? '').trim(),
        op: kind === 'Delete' ? 'delete' : kind === 'Add' ? 'write' : 'patch',
        hunks: [],
      };
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move && current) {
      current.op = 'rename';
      current.to = (move[1] ?? '').trim();
      continue;
    }
    if (/^\*\*\* (Begin|End) Patch/.test(line) || line === '*** End of File') continue;
    if (line.startsWith('@@')) {
      flushHunk();
      continue;
    }
    if (current && current.op !== 'delete') body.push(line);
  }
  flushFile();
  for (const patch of patches)
    if (patch.op === 'write')
      patch.hunks = patch.hunks.map((hunk) => ({ ...hunk, newStart: hunk.added.length ? 1 : 0, oldLines: 0 }));
  return patches;
}

/**
 * Files a shell command writes with a heredoc (`cat > f <<'EOF'` or `cat <<'EOF' > f`,
 * `>>` to append, `tee`). Other shell edits (sed -i, a script) are not visible here.
 */
export function heredocWrites(cmd: string): FilePatch[] {
  const patches: FilePatch[] = [];
  const forms = [
    /(?:^|[;&|\n]\s*)(?:cat|tee(?:\s+(-a))?)\s*(>>?)?\s*([^\s<>;&|]+)\s*<<-?\s*(['"]?)([A-Za-z_][\w-]*)\4[^\n]*\n([\s\S]*?)\n\s*\5[ \t]*(?=\n|$)/g,
    /(?:^|[;&|\n]\s*)cat\s*<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1\s*(>>?)\s*([^\s<>;&|]+)[^\n]*\n([\s\S]*?)\n\s*\2[ \t]*(?=\n|$)/g,
  ];
  for (const match of cmd.matchAll(forms[0] as RegExp)) {
    const append = match[1] === '-a' || match[2] === '>>';
    // `cat <<EOF` with no redirect only prints; `tee` always writes.
    if (!match[2] && !/\btee\b/.test(match[0])) continue;
    patches.push(contentPatch(match[3] ?? '', match[6] ?? '', append));
  }
  for (const match of cmd.matchAll(forms[1] as RegExp))
    patches.push(contentPatch(match[4] ?? '', match[5] ?? '', match[3] === '>>'));
  return patches.filter((patch) => patch.path && !patch.path.startsWith('/dev/'));
}

// Appended lines go to an unknown line (the end of a file the log never shows).
function contentPatch(path: string, content: string, append: boolean): FilePatch {
  const hunk = hunkFromContent(content);
  return {
    path: path.replace(/^['"]|['"]$/g, ''),
    op: append ? 'patch' : 'write',
    hunks: [append ? { ...hunk, newStart: 0 } : hunk],
    approx: true,
  };
}
