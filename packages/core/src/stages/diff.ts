// Reading a change from the code alone (no model): the lines that changed, and what kind
// of change it is (only comments; names renamed inside, or a parameter renamed; a changed
// return; anything else). The note update and the change check both read changes this way.

// What kind of change it is, read from the code (no model): only comments or blank lines;
// only names renamed consistently (a parameter, which callers can pass by name, or names
// inside, which they cannot see); a changed return; anything else.
export interface ChangeKind {
  kind: 'comments' | 'internal-rename' | 'param-rename' | 'other';
  renames: [string, string][];
  returns: [string[], string[]];
}
const COMMENT = /^\s*(?:#|\/\/|\/\*|\*|$)/;
const tokens = (line: string) => line.trim().match(/[A-Za-z_]\w*|\d[\w.]*|\S/g) ?? [];
export function changeKind(removed: string[], added: string[], before: string): ChangeKind {
  const returns: [string[], string[]] = [
    removed.filter((line) => /^\s*(?:return|yield)\b/.test(line)).map((line) => line.trim()),
    added.filter((line) => /^\s*(?:return|yield)\b/.test(line)).map((line) => line.trim()),
  ];
  const code = (lines: string[]) => lines.filter((line) => !COMMENT.test(line));
  const [gone, come] = [code(removed), code(added)];
  if (!gone.length && !come.length) return { kind: 'comments', renames: [], returns };
  const map = new Map<string, string>();
  const bound = new Set<string>([
    ...paramNames(before.split('\n')[0] ?? ''),
    ...[...before.matchAll(/^\s*([A-Za-z_][\w\s,]*?)\s*(?:[-+*/]?=)(?!=)/gm)].flatMap((match) =>
      (match[1] ?? '').split(',').map((name) => name.trim()),
    ),
    ...[...before.matchAll(/\bfor\s+([A-Za-z_][\w\s,]*?)\s+in\b/g)].flatMap((match) =>
      (match[1] ?? '').split(',').map((name) => name.trim()),
    ),
  ]);
  const renamed =
    gone.length === come.length &&
    gone.every((line, index) => {
      const [a, b] = [tokens(line), tokens(come[index] ?? '')];
      if (a.length !== b.length) return false;
      return a.every((token, at) => {
        const other = b[at] as string;
        if (token === other) return true;
        if (!/^[A-Za-z_]/.test(token) || !/^[A-Za-z_]/.test(other)) return false;
        // Only a name the function binds itself (a parameter, an assignment, a loop name),
        // never an attribute or a module (F.softmax → torch.softmax is a different call).
        if (a[at - 1] === '.' || !bound.has(token)) return false;
        if (map.has(token) && map.get(token) !== other) return false;
        map.set(token, other);
        return true;
      });
    });
  if (!renamed || !map.size) return { kind: 'other', renames: [], returns };
  const params = new Set(tokens(before.split('\n')[0] ?? ''));
  const renames = [...map.entries()];
  return { kind: renames.some(([from]) => params.has(from)) ? 'param-rename' : 'internal-rename', renames, returns };
}
// The parameter names in a declaration line: the first name of each argument.
export function paramNames(head: string): string[] {
  const inside = /\(([\s\S]*)\)/.exec(head)?.[1] ?? '';
  return inside
    .split(',')
    .map((part) => /^\s*\**\s*([A-Za-z_]\w*)/.exec(part)?.[1])
    .filter((name): name is string => !!name && name !== 'self' && name !== 'cls');
}
// The lines that changed, as "- removed" and "+ added" (longest common run kept).
export function lineDiff(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const width = b.length + 1;
  // keep[i * width + j]: the longest common run of a[i..] and b[j..].
  const keep = new Int32Array((a.length + 1) * width);
  const at = (i: number, j: number) => keep[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      keep[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const diff: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) diff.push(`- ${a[i++]}`);
    else diff.push(`+ ${b[j++]}`);
  }
  return diff;
}
export function describeChange(before: string, after: string): ChangeKind {
  const diff = lineDiff(before, after);
  return changeKind(
    diff.filter((line) => line.startsWith('- ')).map((line) => line.slice(2)),
    diff.filter((line) => line.startsWith('+ ')).map((line) => line.slice(2)),
    before,
  );
}
