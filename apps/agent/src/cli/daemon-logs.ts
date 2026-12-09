// `gomfeed daemon logs`: the service's stdout and stderr files, merged in time order, optionally followed.
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const serviceLogFiles = (logsDir: string): string[] => [join(logsDir, 'service.out.log'), join(logsDir, 'service.err.log')];

/** The ISO timestamp an agent line (`<iso> ...`) or a launcher line (`[launcher] <iso> ...`) starts with. */
const STAMP = /^(?:\[launcher\] )?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)/;

interface Entry {
  at: string;
  file: number;
  seq: number;
  lines: string[];
}

/** Lines without a timestamp (a stack trace, a wrapped message) stay with the line before them. */
function entries(text: string, file: number): Entry[] {
  const out: Entry[] = [];
  let seq = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line === '') continue;
    const at = STAMP.exec(line)?.[1];
    const last = out.at(-1);
    if (at || !last) out.push({ at: at ?? '', file, seq: seq++, lines: [line] });
    else last.lines.push(line);
  }
  return out;
}

/** Merges the files' lines by timestamp (stable within a file) and returns the last `count` lines. */
export function mergeLogs(texts: string[], count: number): string[] {
  const all = texts.flatMap((t, i) => entries(t, i));
  // A file's leading lines without a timestamp sort first ('' < any timestamp).
  all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.file - b.file || a.seq - b.seq));
  const lines = all.flatMap((e) => e.lines);
  return count > 0 ? lines.slice(-count) : [];
}

const readOr = (file: string): string => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const sizeOf = (file: string): number => {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
};

export function tailLogs(files: string[], count: number): string[] {
  return mergeLogs(files.map(readOr), count);
}

/**
 * Prints what is appended to the files from now on, polling (fs.watch misses appends on some file systems
 * and needs a handle per file). A file that shrank was rotated or cleared: it is read again from the start.
 */
export async function followLogs(files: string[], emit: (line: string) => void, signal: AbortSignal, pollMs = 500): Promise<void> {
  const offsets = files.map(sizeOf);
  const partial = files.map(() => '');
  while (!signal.aborted) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, pollMs);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        resolve();
      }, { once: true });
    });
    files.forEach((file, i) => {
      const size = sizeOf(file);
      if (size < offsets[i]!) {
        offsets[i] = 0;
        partial[i] = '';
      }
      if (size === offsets[i]) return;
      const buf = Buffer.alloc(size - offsets[i]!);
      let fd: number;
      try {
        fd = openSync(file, 'r');
      } catch {
        return;
      }
      try {
        readSync(fd, buf, 0, buf.length, offsets[i]!);
      } finally {
        closeSync(fd);
      }
      offsets[i] = size;
      const text = partial[i] + buf.toString('utf8');
      const parts = text.split(/\r?\n/);
      partial[i] = parts.pop()!;
      for (const line of parts) if (line !== '') emit(line);
    });
  }
}
