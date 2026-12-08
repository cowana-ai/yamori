// Reads what a log gained since the last read: from a byte offset, complete lines only.
// The last line without a newline stays for the next read (the writer may be mid-line,
// even mid-character). A log that shrank or was replaced (new inode) is read from 0.
import fsp from 'node:fs/promises';

export interface TailState {
  offset: number;
  size: number;
  inode: number;
}

export interface TailRead {
  // Complete lines read this time, in order.
  lines: string[];
  state: TailState;
  // The log was truncated or replaced: everything read before is void.
  reset: boolean;
  // More complete bytes wait past this read's cap.
  more: boolean;
}

// A file's id, kept within the integers a number holds exactly. Windows file ids are
// 64-bit and can pass 2^53; SQLite stores those, and node:sqlite then refuses to read
// them back. The remainder is exact for any number, so the same file keeps the same id.
export const fileId = (ino: number): number => ino % Number.MAX_SAFE_INTEGER;

// One read takes at most this much; a single longer line is read whole regardless.
export const READ_CHUNK = 1024 * 1024;
const LINE_LIMIT = 64 * 1024 * 1024;

/** The lines appended to `file` since `previous`, or undefined when the file is gone. */
export async function readAppended(
  file: string,
  previous: TailState | undefined,
  { chunk = READ_CHUNK }: { chunk?: number } = {},
): Promise<TailRead | undefined> {
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(file, 'r');
    const stat = await handle.stat();
    const inode = fileId(stat.ino);
    const reset = !!previous && (inode !== previous.inode || stat.size < previous.offset);
    const offset = previous && !reset ? previous.offset : 0;
    const state = (next: number): TailState => ({ offset: next, size: stat.size, inode });
    if (stat.size <= offset) return { lines: [], state: state(offset), reset, more: false };
    let want = Math.min(chunk, stat.size - offset);
    for (;;) {
      const buffer = Buffer.alloc(want);
      const { bytesRead } = await handle.read(buffer, 0, want, offset);
      const bytes = buffer.subarray(0, bytesRead);
      const end = bytes.lastIndexOf(10);
      if (end >= 0) {
        const lines = bytes.subarray(0, end).toString('utf8').split('\n');
        const next = offset + end + 1;
        // Unread bytes past this chunk may hold more complete lines.
        return { lines, state: state(next), reset, more: offset + bytesRead < stat.size };
      }
      // No newline yet: the writer is mid-line, or one line is longer than the chunk.
      if (offset + bytesRead >= stat.size || want >= LINE_LIMIT)
        return { lines: [], state: state(offset), reset, more: false };
      want = Math.min(want * 4, stat.size - offset, LINE_LIMIT);
    }
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
