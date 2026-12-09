import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { JobResult } from '@gomfeed/contracts/agent';
import { openJournal } from '../src/journal.ts';
import { rejectedResult } from '../src/poll-loop.ts';
import { IDS, tempDir } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const job = { id: IDS.job, attempt: 1, kind: 'read.feed', leaseToken: IDS.lease };
const result: JobResult = { leaseToken: IDS.lease, status: 'succeeded', output: { rows: [], warnings: [] }, observedUrl: null, artifacts: [] };

describe('journal', () => {
  it('moves received → started → finished and forgets on ack', () => {
    const j = openJournal(':memory:');
    j.received(job);
    expect(j.get(IDS.job, 1)?.state).toBe('received');
    j.started(IDS.job, 1);
    expect(j.get(IDS.job, 1)?.state).toBe('started');
    j.finished(job, result);
    expect(j.get(IDS.job, 1)).toMatchObject({ state: 'finished', result });
    j.started(IDS.job, 1); // never moves back
    expect(j.get(IDS.job, 1)?.state).toBe('finished');
    j.ack(IDS.job, 1);
    expect(j.list()).toEqual([]);
    j.close();
  });

  it('keys by job and attempt', () => {
    const j = openJournal(':memory:');
    j.received(job);
    j.received({ ...job, attempt: 2 });
    j.received(job); // duplicate delivery is ignored
    expect(j.list().map((e) => e.attempt)).toEqual([1, 2]);
    j.close();
  });

  it('records a write key once it got past start, keeps the first owner, and survives the ack', () => {
    const j = openJournal(':memory:');
    const write = { id: IDS.job, attempt: 1, kind: 'write.comment', leaseToken: IDS.lease, idempotencyKey: IDS.key };
    j.received(write);
    expect(j.writeByKey(IDS.key)).toBeNull(); // received only: nothing was attempted yet
    j.started(IDS.job, 1);
    expect(j.writeByKey(IDS.key)).toMatchObject({ jobId: IDS.job, attempt: 1, state: 'started', result: null });

    const dup = { ...write, id: IDS.job2, attempt: 2 };
    j.received(dup);
    j.started(IDS.job2, 2);
    j.finished(dup, { ...result, status: 'unknown', error: { code: 'WRITE_UNKNOWN', message: 'dup', retryable: false } });
    expect(j.writeByKey(IDS.key)).toMatchObject({ jobId: IDS.job, state: 'started' }); // the duplicate never takes over

    j.finished(write, result);
    j.ack(IDS.job, 1);
    expect(j.get(IDS.job, 1)).toBeNull();
    expect(j.writeByKey(IDS.key)).toMatchObject({ jobId: IDS.job, attempt: 1, state: 'done', result });
    j.close();
  });

  it('never records a key for a read', () => {
    const j = openJournal(':memory:');
    j.received(job);
    j.started(IDS.job, 1);
    j.finished(job, result);
    expect(j.get(IDS.job, 1)?.idempotencyKey).toBeNull();
    expect(j.writeByKey(IDS.key)).toBeNull();
    j.close();
  });

  it('keeps the hub rejection next to the replacement result', () => {
    const j = openJournal(':memory:');
    j.finished(job, result);
    const replacement = rejectedResult(IDS.lease, 'read.feed', 'Output does not match read.feed');
    j.rejected(IDS.job, 1, 'Output does not match read.feed', replacement);
    expect(j.get(IDS.job, 1)).toMatchObject({ state: 'finished', rejection: 'Output does not match read.feed', result: replacement });
    j.close();
  });

  it('opens a journal written before write keys existed', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'journal.db');
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE job_attempts (
      job_id TEXT NOT NULL, attempt INTEGER NOT NULL, kind TEXT NOT NULL, lease_token TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('received', 'started', 'finished')), result TEXT, updated_at TEXT NOT NULL,
      PRIMARY KEY (job_id, attempt))`);
    old.prepare(`INSERT INTO job_attempts VALUES (?, 1, 'read.feed', ?, 'started', NULL, '2026-11-25T10:00:00.000Z')`).run(IDS.job, IDS.lease);
    old.close();

    const j = openJournal(file);
    expect(j.list()).toEqual([expect.objectContaining({ jobId: IDS.job, state: 'started', idempotencyKey: null, rejection: null })]);
    j.received({ id: IDS.job2, attempt: 1, kind: 'write.comment', leaseToken: IDS.lease, idempotencyKey: IDS.key });
    j.started(IDS.job2, 1);
    expect(j.writeByKey(IDS.key)?.jobId).toBe(IDS.job2);
    j.close();
  });

  // The desktop app runs `status --json` and `doctor --json` side by side, and each may open the journal.
  it('waits for another process that holds the database instead of failing with "database is locked"', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'journal.db');
    const holder = spawn(
      process.execPath,
      [
        '-e',
        `const { DatabaseSync } = require('node:sqlite');
         const db = new DatabaseSync(process.argv[1]);
         db.exec('BEGIN EXCLUSIVE; CREATE TABLE held (x)');
         console.log('held');
         Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
         db.exec('COMMIT');
         db.close();`,
        file,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const exited = once(holder, 'exit');
    await once(holder.stdout, 'data');
    const j = openJournal(file);
    expect(j.list()).toEqual([]);
    j.close();
    expect((await exited)[0]).toBe(0);
  });
});
