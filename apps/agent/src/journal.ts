// Local journal of job attempts (node:sqlite, in the data dir outside `versions/`). It is what keeps a
// restarted agent from running an attempt twice and what holds a result until the hub acknowledges it.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JobResult, type JobKind } from '@gomfeed/contracts/agent';

/** received → started (sent `start`, got 2xx) → finished (result buffered); acked = the row is deleted. */
export type JournalState = 'received' | 'started' | 'finished';

export interface JournalEntry {
  jobId: string;
  attempt: number;
  kind: JobKind | string;
  leaseToken: string;
  state: JournalState;
  result: JobResult | null;
  /** Set for write jobs; the key outlives the attempt row (see `writeByKey`). */
  idempotencyKey: string | null;
  /** The hub's message when it refused the original result; `result` then holds the replacement. */
  rejection: string | null;
  updatedAt: string;
}

/**
 * A write that got past `start` under some job and attempt. Kept after the attempt is acknowledged,
 * so the same write handed out again under another job id or attempt is never performed twice.
 */
export interface WriteRecord {
  idempotencyKey: string;
  jobId: string;
  attempt: number;
  state: 'started' | 'done';
  result: JobResult | null;
  updatedAt: string;
}

interface Row {
  job_id: string;
  attempt: number;
  kind: string;
  lease_token: string;
  state: JournalState;
  result: string | null;
  idempotency_key: string | null;
  rejection: string | null;
  updated_at: string;
}

interface WriteRow {
  idempotency_key: string;
  job_id: string;
  attempt: number;
  state: 'started' | 'done';
  result: string | null;
  updated_at: string;
}

export interface JournalJob {
  id: string;
  attempt: number;
  kind: string;
  leaseToken: string;
  idempotencyKey?: string | null;
}

export interface Journal {
  received(job: JournalJob): void;
  /** `start` answered 2xx. For a write this also records its idempotency key as attempted. */
  started(jobId: string, attempt: number): void;
  /** Buffers the result; it is resent from here until the hub acknowledges it. */
  finished(job: JournalJob, result: JobResult): void;
  /** The hub refused the buffered result for good: keep why, and buffer `replacement` instead. */
  rejected(jobId: string, attempt: number, message: string, replacement: JobResult): void;
  /** The hub took the result (or the lease is gone): forget the attempt. Write records stay. */
  ack(jobId: string, attempt: number): void;
  get(jobId: string, attempt: number): JournalEntry | null;
  list(): JournalEntry[];
  writeByKey(idempotencyKey: string): WriteRecord | null;
  close(): void;
}

/** Write records older than this are dropped when the journal opens; the hub never re-issues that late. */
const WRITE_RETENTION_DAYS = 90;

const parseResult = (text: string | null): JobResult | null => {
  if (text === null) return null;
  const parsed = JobResult.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
};

const toEntry = (r: Row): JournalEntry => ({
  jobId: r.job_id,
  attempt: r.attempt,
  kind: r.kind,
  leaseToken: r.lease_token,
  state: r.state,
  result: parseResult(r.result),
  idempotencyKey: r.idempotency_key,
  rejection: r.rejection,
  updatedAt: r.updated_at,
});

const toWrite = (r: WriteRow): WriteRecord => ({
  idempotencyKey: r.idempotency_key,
  jobId: r.job_id,
  attempt: r.attempt,
  state: r.state,
  result: parseResult(r.result),
  updatedAt: r.updated_at,
});

export function openJournal(file: string): Journal {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // Several processes open the journal at once (the agent, and `status --json` from the desktop app, which
  // polls it): wait for another one's lock instead of failing at once with "database is locked". First,
  // because switching to WAL already takes a lock.
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS job_attempts (
      job_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      kind TEXT NOT NULL,
      lease_token TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('received', 'started', 'finished')),
      result TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (job_id, attempt)
    );
    CREATE TABLE IF NOT EXISTS write_keys (
      idempotency_key TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('started', 'done')),
      result TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  // Journals written by an older agent lack these columns.
  const columns = new Set((db.prepare('PRAGMA table_info(job_attempts)').all() as { name: string }[]).map((c) => c.name));
  if (!columns.has('idempotency_key')) db.exec('ALTER TABLE job_attempts ADD COLUMN idempotency_key TEXT');
  if (!columns.has('rejection')) db.exec('ALTER TABLE job_attempts ADD COLUMN rejection TEXT');
  db.prepare('DELETE FROM write_keys WHERE updated_at < ?').run(new Date(Date.now() - WRITE_RETENTION_DAYS * 86_400_000).toISOString());

  const now = () => new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO job_attempts (job_id, attempt, kind, lease_token, state, result, idempotency_key, updated_at) VALUES (?, ?, ?, ?, 'received', NULL, ?, ?)
     ON CONFLICT (job_id, attempt) DO NOTHING`,
  );
  // Only moves forward: a `finished` attempt never goes back to `started`.
  const markStarted = db.prepare(`UPDATE job_attempts SET state = 'started', updated_at = ? WHERE job_id = ? AND attempt = ? AND state = 'received'`);
  // The first attempt that got past `start` owns the key; a later duplicate never overwrites it.
  const claimWrite = db.prepare(
    `INSERT INTO write_keys (idempotency_key, job_id, attempt, state, result, updated_at)
     SELECT idempotency_key, job_id, attempt, 'started', NULL, ? FROM job_attempts WHERE job_id = ? AND attempt = ? AND idempotency_key IS NOT NULL
     ON CONFLICT (idempotency_key) DO NOTHING`,
  );
  const markFinished = db.prepare(
    `INSERT INTO job_attempts (job_id, attempt, kind, lease_token, state, result, idempotency_key, updated_at) VALUES (?, ?, ?, ?, 'finished', ?, ?, ?)
     ON CONFLICT (job_id, attempt) DO UPDATE SET state = 'finished', result = excluded.result, updated_at = excluded.updated_at`,
  );
  const finishWrite = db.prepare(`UPDATE write_keys SET state = 'done', result = ?, updated_at = ? WHERE job_id = ? AND attempt = ?`);
  const markRejected = db.prepare(`UPDATE job_attempts SET rejection = ?, result = ?, updated_at = ? WHERE job_id = ? AND attempt = ?`);
  const remove = db.prepare('DELETE FROM job_attempts WHERE job_id = ? AND attempt = ?');
  const select = db.prepare('SELECT * FROM job_attempts WHERE job_id = ? AND attempt = ?');
  const selectAll = db.prepare('SELECT * FROM job_attempts ORDER BY updated_at, job_id, attempt');
  const selectWrite = db.prepare('SELECT * FROM write_keys WHERE idempotency_key = ?');

  return {
    received(job) {
      insert.run(job.id, job.attempt, job.kind, job.leaseToken, job.idempotencyKey ?? null, now());
    },
    started(jobId, attempt) {
      const at = now();
      markStarted.run(at, jobId, attempt);
      claimWrite.run(at, jobId, attempt);
    },
    finished(job, result) {
      const at = now();
      const text = JSON.stringify(result);
      markFinished.run(job.id, job.attempt, job.kind, job.leaseToken, text, job.idempotencyKey ?? null, at);
      finishWrite.run(text, at, job.id, job.attempt);
    },
    rejected(jobId, attempt, message, replacement) {
      markRejected.run(message, JSON.stringify(replacement), now(), jobId, attempt);
    },
    ack(jobId, attempt) {
      remove.run(jobId, attempt);
    },
    get(jobId, attempt) {
      const row = select.get(jobId, attempt) as Row | undefined;
      return row ? toEntry(row) : null;
    },
    list() {
      return (selectAll.all() as unknown as Row[]).map(toEntry);
    },
    writeByKey(idempotencyKey) {
      const row = selectWrite.get(idempotencyKey) as WriteRow | undefined;
      return row ? toWrite(row) : null;
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}
