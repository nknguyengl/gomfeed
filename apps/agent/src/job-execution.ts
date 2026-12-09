// Runs one admitted job: `start` (fencing), heartbeats, then the read or the write, and turns every
// outcome into the JobResult to report. `null` means "report nothing": the lease is no longer ours.
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  ReadRepliesOutput,
  VerifyCommentOutput,
  WriteCommentOutput,
  type ArtifactId,
  type ErrorCode,
  type Job,
  type JobResult,
  type LeaseResponse,
  type ReadRepliesInput,
  type VerifyCommentInput,
  type WriteCommentInput,
} from '@gomfeed/contracts/agent';
import { AgentError, NotPostedError, errorMessage } from './agent-error.ts';
import { uploadArtifact } from './artifacts.ts';
import { HubError, isLeaseConflict, isUnauthorized, type HubClient } from './hub-client.ts';
import { planReadFeed } from './job-allowlist.ts';
import { JobAbort, abortReasonOf, startHeartbeat, type Heartbeat } from './lease.ts';
import type { Journal, WriteRecord } from './journal.ts';
import type { CommandRunner } from './command-runner.ts';
import { createRepliesReader } from './write-adapters/index.ts';
import type { WriteContext } from './write-adapters/shared.ts';

export type ReadJob = Extract<Job, { kind: 'read.feed' }>;
export type WriteJob = Extract<Job, { kind: 'write.comment' }>;
export type VerifyJob = Extract<Job, { kind: 'verify.comment' }>;
export type RepliesJob = Extract<Job, { kind: 'read.replies' }>;

/** Reads the replies under one of our comments. Never posts; must settle only after its child process exited. */
export type ReadReplies = (input: ReadRepliesInput, profile: string, signal: AbortSignal) => Promise<unknown>;

/**
 * Posts a comment, or looks for one. When `signal` aborts, both must stop their child process and settle
 * only after it has exited. `post` throws NotPostedError only when nothing was submitted.
 */
export interface WriteRunner {
  post(input: WriteCommentInput, profile: string, signal: AbortSignal, ctx?: WriteContext): Promise<unknown>;
  verify(input: VerifyCommentInput, profile: string, signal: AbortSignal, ctx?: WriteContext): Promise<unknown>;
}

/** Sends `start` and, on a 2xx, begins heartbeats. Throws HubError (409/401/other) or JobAbort. */
export type StartLease = () => Promise<LeaseResponse>;

/** Codes after which the same read may simply be tried again later. */
const RETRYABLE_READ: ReadonlySet<ErrorCode> = new Set(['TIMEOUT', 'BROWSER_OFFLINE', 'UPSTREAM_BROKEN', 'INTERRUPTED']);

export const WRITE_TIMEOUT_MS = 120_000;

const failed = (leaseToken: string, code: ErrorCode, message: string, retryable: boolean): JobResult => ({
  leaseToken,
  status: 'failed',
  error: { code, message: message.slice(0, 2000), retryable },
  observedUrl: null,
  artifacts: [],
});

/** A write whose outcome cannot be confirmed. Never retryable: retrying could post twice. */
const writeUnknown = (leaseToken: string, message: string): JobResult => ({
  leaseToken,
  status: 'unknown',
  error: { code: 'WRITE_UNKNOWN', message: message.slice(0, 2000), retryable: false },
  observedUrl: null,
  artifacts: [],
});

const isControl = (err: unknown) => isLeaseConflict(err) || isUnauthorized(err) || err instanceof JobAbort;

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(work: Promise<T>): Promise<Settled<T>> =>
  work.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

export async function runRead(job: ReadJob, deps: { startLease: StartLease; runner: CommandRunner; signal: AbortSignal }): Promise<JobResult> {
  let lease: LeaseResponse;
  try {
    lease = await deps.startLease();
  } catch (err) {
    if (isControl(err)) throw err;
    return failed(job.leaseToken, 'INTERRUPTED', `start was not confirmed: ${errorMessage(err)}`, true);
  }
  if (lease.cancel) throw new JobAbort('cancelled');
  const plan = planReadFeed(job.input);
  try {
    const { rows, warnings } = await deps.runner.run(plan.site, plan.command, plan.args, job.profile, deps.signal);
    return { leaseToken: job.leaseToken, status: 'succeeded', output: { rows, warnings }, observedUrl: null, artifacts: [] };
  } catch (err) {
    return readFailure(job.leaseToken, err, deps.signal);
  }
}

/**
 * What to report for a write whose idempotency key this agent already took past `start` under another
 * job or attempt: the stored outcome when there is one, `unknown` otherwise. Never a second click.
 */
export function duplicateWriteResult(leaseToken: string, previous: WriteRecord): JobResult {
  if (previous.result && previous.result.status !== 'unknown') return { ...previous.result, leaseToken };
  return writeUnknown(
    leaseToken,
    `this write was already ${previous.state === 'done' ? 'attempted' : 'started'} by job ${previous.jobId} attempt ${previous.attempt}; not posting it again`,
  );
}

/**
 * Replies are re-checked on the hub's own schedule, and each quick retry spends one more read of the account,
 * so only a passing condition (timeout, browser away, stop) is worth one: a page the plugin cannot read in
 * full (`UPSTREAM_BROKEN`) mostly means its markup changed, which a retry 30 s later does not fix.
 */
const RETRYABLE_REPLIES: ReadonlySet<ErrorCode> = new Set(['TIMEOUT', 'BROWSER_OFFLINE', 'INTERRUPTED']);

/** Shared by reads, verifies and replies: a failure after `start`, as the result to report. */
function readFailure(leaseToken: string, err: unknown, signal: AbortSignal, retryable: ReadonlySet<ErrorCode> = RETRYABLE_READ): JobResult {
  if (signal.aborted) throw signal.reason instanceof JobAbort ? signal.reason : new JobAbort('shutdown');
  if (err instanceof AgentError) return failed(leaseToken, err.code, err.message, retryable.has(err.code));
  return failed(leaseToken, 'UPSTREAM_BROKEN', errorMessage(err), retryable.has('UPSTREAM_BROKEN'));
}

/** Looks on the page for the comment of an `unknown` write. Never posts; a failure may simply be retried. */
export async function runVerify(job: VerifyJob, deps: { startLease: StartLease; runner: WriteRunner; signal: AbortSignal; ctx?: WriteContext }): Promise<JobResult> {
  let lease: LeaseResponse;
  try {
    lease = await deps.startLease();
  } catch (err) {
    if (isControl(err)) throw err;
    return failed(job.leaseToken, 'INTERRUPTED', `start was not confirmed: ${errorMessage(err)}`, true);
  }
  if (lease.cancel) throw new JobAbort('cancelled');
  let value: unknown;
  try {
    value = await deps.runner.verify(job.input, job.profile, deps.signal, deps.ctx);
  } catch (err) {
    return readFailure(job.leaseToken, err, deps.signal);
  }
  const output = VerifyCommentOutput.safeParse(value);
  if (!output.success) return failed(job.leaseToken, 'UPSTREAM_BROKEN', 'the check finished with output that does not match the contract', true);
  const observedUrl = output.data.found ? output.data.commentUrl : null;
  return { leaseToken: job.leaseToken, status: 'succeeded', output: output.data, observedUrl, artifacts: [] };
}

/** Reads the replies under one of our comments. Never posts; only a passing failure asks for a quick retry. */
export async function runReplies(job: RepliesJob, deps: { startLease: StartLease; read: ReadReplies; signal: AbortSignal }): Promise<JobResult> {
  let lease: LeaseResponse;
  try {
    lease = await deps.startLease();
  } catch (err) {
    if (isControl(err)) throw err;
    return failed(job.leaseToken, 'INTERRUPTED', `start was not confirmed: ${errorMessage(err)}`, true);
  }
  if (lease.cancel) throw new JobAbort('cancelled');
  let value: unknown;
  try {
    value = await deps.read(job.input, job.profile, deps.signal);
  } catch (err) {
    return readFailure(job.leaseToken, err, deps.signal, RETRYABLE_REPLIES);
  }
  const output = ReadRepliesOutput.safeParse(value);
  if (!output.success) return failed(job.leaseToken, 'UPSTREAM_BROKEN', 'the replies read finished with output that does not match the contract', false);
  return { leaseToken: job.leaseToken, status: 'succeeded', output: output.data, observedUrl: null, artifacts: [] };
}

/**
 * The click happens only after `start` answered 2xx. A lost `start` answer, a timeout, a cancel or a
 * crash after the click all end as `unknown` (WRITE_UNKNOWN), never as a retryable TIMEOUT. When the job
 * is stopped, this still waits for the runner to settle, so the next job never runs beside this one.
 */
export async function runWrite(
  job: WriteJob,
  deps: { startLease: StartLease; runner: WriteRunner; signal: AbortSignal; timeoutMs?: number; previous?: WriteRecord | null; ctx?: WriteContext },
): Promise<JobResult> {
  let lease: LeaseResponse;
  try {
    lease = await deps.startLease();
  } catch (err) {
    if (isLeaseConflict(err) || isUnauthorized(err)) throw err;
    return writeUnknown(job.leaseToken, `start was not confirmed (${errorMessage(err)}); the comment was not posted by this attempt`);
  }
  if (lease.cancel) return failed(job.leaseToken, 'INTERRUPTED', 'cancelled by the hub before posting', false);
  if (deps.previous) return duplicateWriteResult(job.leaseToken, deps.previous);
  const timeoutMs = deps.timeoutMs ?? WRITE_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([deps.signal, timeout]);
  const outcome = await settle(deps.runner.post(job.input, job.profile, signal, deps.ctx));
  // A post that completed despite the stop still has a real outcome worth reporting.
  if (outcome.ok) {
    const output = WriteCommentOutput.safeParse(outcome.value);
    if (!output.success) return writeUnknown(job.leaseToken, 'the write finished with output that does not match the contract');
    return { leaseToken: job.leaseToken, status: 'succeeded', output: output.data, observedUrl: output.data.commentUrl, artifacts: [] };
  }
  const reason = abortReasonOf(deps.signal);
  if (reason === 'lease-lost' || reason === 'revoked') throw deps.signal.reason;
  // Refused before the submit (wrong account, post gone, already commented): a definite, final "no".
  if (outcome.error instanceof NotPostedError) return failed(job.leaseToken, outcome.error.code, outcome.error.message, false);
  if (timeout.aborted && !deps.signal.aborted) return writeUnknown(job.leaseToken, `the write timed out after ${timeoutMs / 1000}s; the comment may have been posted`);
  if (reason) return writeUnknown(job.leaseToken, `the write was stopped (${reason}); the comment may have been posted`);
  return writeUnknown(job.leaseToken, `the write failed after it started: ${errorMessage(outcome.error)}`);
}

export interface ExecuteDeps {
  client: HubClient;
  journal: Journal;
  runner: CommandRunner;
  writeRunner?: WriteRunner;
  /** Replies under our comments; defaults to the plugin's `comment-replies` through `runner`. */
  readReplies?: ReadReplies;
  /** Aborts the job when the agent shuts down. */
  shutdown: AbortSignal;
  heartbeatMs?: number;
  writeTimeoutMs?: number;
  /**
   * Writes and verifies (not reads) get a fresh private folder here for screenshots (uploaded as artifacts) and the armed
   * marker; it is removed when the job ends.
   */
  shotsDir?: string;
  log: (msg: string) => void;
}

/** Contract bound on artifacts per result. */
const MAX_ARTIFACTS = 10;

/**
 * Uploads the PNGs a command left in `dir` while the lease is still ours. Evidence is best effort: a failed
 * upload is logged and skipped, never turned into the job's outcome.
 */
async function uploadScreenshots(job: Job, dir: string, deps: ExecuteDeps, signal: AbortSignal): Promise<ArtifactId[]> {
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith('.png'))
      .sort()
      .slice(0, MAX_ARTIFACTS);
  } catch {
    return [];
  }
  const ids: ArtifactId[] = [];
  for (const file of files) {
    if (signal.aborted) break;
    try {
      const body = new Uint8Array(readFileSync(join(dir, file)));
      ids.push(await uploadArtifact(deps.client, { jobId: job.id, leaseToken: job.leaseToken, contentType: 'image/png', body }, signal));
    } catch (err) {
      deps.log(`job ${job.id} attempt ${job.attempt}: screenshot ${file} not uploaded: ${errorMessage(err)}`);
    }
  }
  return ids;
}

/**
 * Makes `dir` empty and private (anything left from an earlier run of the same attempt is removed first, so an
 * old armed marker can never be mistaken for this run's). Returns null when it cannot: the plugin writes then
 * refuse to run, and verifies go on without screenshots.
 */
function freshJobDir(dir: string, log: (msg: string) => void): string | null {
  try {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch (err) {
    log(`could not prepare the job folder ${dir}: ${errorMessage(err)}`);
    return null;
  }
}

/** Returns the result to report, or null when the lease is lost. Throws HubError 401 when revoked. */
export async function executeJob(job: Job, deps: ExecuteDeps): Promise<JobResult | null> {
  const controller = new AbortController();
  const onShutdown = () => controller.abort(new JobAbort('shutdown'));
  if (deps.shutdown.aborted) onShutdown();
  else deps.shutdown.addEventListener('abort', onShutdown, { once: true });
  let heartbeat: Heartbeat | null = null;

  const startLease: StartLease = async () => {
    const lease = await deps.client.start(job.id, job.leaseToken, controller.signal);
    deps.journal.started(job.id, job.attempt);
    heartbeat = startHeartbeat({ client: deps.client, jobId: job.id, leaseToken: job.leaseToken, controller, intervalMs: deps.heartbeatMs, log: deps.log });
    return lease;
  };

  const shots = deps.shotsDir && (job.kind === 'write.comment' || job.kind === 'verify.comment') ? freshJobDir(join(deps.shotsDir, `${job.id}-${job.attempt}`), deps.log) : null;
  const ctx: WriteContext = shots ? { jobDir: shots } : {};

  try {
    if (job.kind === 'read.feed') return await runRead(job, { startLease, runner: deps.runner, signal: controller.signal });
    if (job.kind === 'read.replies') {
      return await runReplies(job, { startLease, read: deps.readReplies ?? createRepliesReader(deps.runner), signal: controller.signal });
    }
    if (!deps.writeRunner) return failed(job.leaseToken, 'BAD_INPUT', 'not supported by this agent version', false);
    let result: JobResult;
    if (job.kind === 'write.comment') {
      const previous = deps.journal.writeByKey(job.input.idempotencyKey);
      if (previous) deps.log(`job ${job.id} attempt ${job.attempt}: key ${job.input.idempotencyKey} was already used by job ${previous.jobId} attempt ${previous.attempt}`);
      result = await runWrite(job, { startLease, runner: deps.writeRunner, signal: controller.signal, timeoutMs: deps.writeTimeoutMs, previous, ctx });
    } else {
      result = await runVerify(job, { startLease, runner: deps.writeRunner, signal: controller.signal, ctx });
    }
    if (shots) {
      const artifacts = await uploadScreenshots(job, shots, deps, controller.signal);
      if (artifacts.length > 0) result = { ...result, artifacts };
    }
    return result;
  } catch (err) {
    if (isLeaseConflict(err)) return null;
    if (isUnauthorized(err)) throw err;
    if (err instanceof JobAbort) {
      if (err.reason === 'lease-lost') return null;
      if (err.reason === 'revoked') throw new HubError(401, 'the hub no longer accepts this agent');
      if (job.kind === 'write.comment') return writeUnknown(job.leaseToken, `the write was stopped (${err.reason})`);
      return err.reason === 'cancelled'
        ? failed(job.leaseToken, 'INTERRUPTED', 'cancelled by the hub', false)
        : failed(job.leaseToken, 'INTERRUPTED', 'the agent stopped while the job was running', true);
    }
    if (job.kind === 'write.comment') return writeUnknown(job.leaseToken, errorMessage(err));
    return failed(job.leaseToken, 'UPSTREAM_BROKEN', errorMessage(err), true);
  } finally {
    (heartbeat as Heartbeat | null)?.stop();
    if (shots) {
      try {
        rmSync(shots, { recursive: true, force: true });
      } catch (err) {
        deps.log(`job ${job.id} attempt ${job.attempt}: could not remove ${shots}: ${errorMessage(err)}`);
      }
    }
    deps.shutdown.removeEventListener('abort', onShutdown);
  }
}
