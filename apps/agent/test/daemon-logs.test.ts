import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { followLogs, mergeLogs, serviceLogFiles, tailLogs } from '../src/cli/daemon-logs.ts';
import { tempDir, waitFor } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

describe('daemon logs', () => {
  it('merges stdout and stderr by timestamp, keeping untimed lines with the line before them', () => {
    const out = ['2026-12-02T10:00:00.000Z agent polling', '2026-12-02T10:00:02.000Z job done', ''].join('\n');
    const err = ['[launcher] 2026-12-02T09:59:59.000Z verified 1.0.0', '2026-12-02T10:00:01.000Z job failed', '    at stack (x.ts:1)', ''].join('\n');
    expect(mergeLogs([out, err], 100)).toEqual([
      '[launcher] 2026-12-02T09:59:59.000Z verified 1.0.0',
      '2026-12-02T10:00:00.000Z agent polling',
      '2026-12-02T10:00:01.000Z job failed',
      '    at stack (x.ts:1)',
      '2026-12-02T10:00:02.000Z job done',
    ]);
    expect(mergeLogs([out, err], 2)).toEqual(['    at stack (x.ts:1)', '2026-12-02T10:00:02.000Z job done']);
    expect(mergeLogs([out, err], 0)).toEqual([]);
    expect(mergeLogs(['no stamp\n2026-12-02T10:00:00.000Z a\n', ''], 10)).toEqual(['no stamp', '2026-12-02T10:00:00.000Z a']);
  });

  it('reads missing files as empty and follows what is appended, from the start after a truncation', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const logs = join(dir, 'logs');
    const [outFile, errFile] = serviceLogFiles(logs) as [string, string];
    expect(tailLogs([outFile, errFile], 10)).toEqual([]);
    mkdirSync(logs, { recursive: true });
    writeFileSync(outFile, '2026-12-02T10:00:00.000Z old\n');

    const seen: string[] = [];
    const stop = new AbortController();
    const done = followLogs([outFile, errFile], (l) => seen.push(l), stop.signal, 10);
    appendFileSync(outFile, '2026-12-02T10:00:01.000Z new\n2026-12-02T10:00:02.000Z par');
    writeFileSync(errFile, 'boom\n');
    await waitFor(() => seen.length === 2);
    appendFileSync(outFile, 'tial\n');
    await waitFor(() => seen.length === 3);
    writeFileSync(outFile, 'x\n');
    await waitFor(() => seen.length === 4);
    stop.abort();
    await done;
    expect(seen.sort()).toEqual(['2026-12-02T10:00:01.000Z new', '2026-12-02T10:00:02.000Z partial', 'boom', 'x'].sort());
  });
});
