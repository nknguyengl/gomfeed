// `gomfeed run`: long-poll the hub, one job at a time. Results go through the journal first, so a crash
// or an offline hub never loses a result and never runs an attempt twice.
import { JobError, JobKind, POLL_MAX_WAIT_MS, isWriteKind, type Job, type JobResult } from '@gomfeed/contracts/agent';
import { errorMessage } from './agent-error.ts';
import { HubError, isLeaseConflict, isNotFound, isTransient, isUnauthorized, type HubClient } from './hub-client.ts';
import { SUPPORTED_KINDS, admitJob } from './job-allowlist.ts';
import { executeJob, type WriteRunner } from './job-execution.ts';
import type { Journal, JournalEntry, JournalJob } from './journal.ts';
import type { CommandRunner } from './command-runner.ts';
import type { SelfUpdater } from './self-update.ts';
import { isBelow } from './version.ts';

/** `update`: a newer version is staged, exit for the launcher to switch. `drained`: asked to finish and exit. */
export type RunOutcome = 'stopped' | 'revoked' | 'update' | 'drained';

export interface PollLoopDeps {
  client: HubClient;
  journal: Journal;
  runner: CommandRunner;
  writeRunner?: WriteRunner;
  /** From the local config; the hub can never add one. */
  profiles: readonly string[];
  /**
   * The posting switch, asked before every poll and every admission so `gomfeed writes on|off` takes effect
   * without a restart. Absent: posting is off.
   */
  writes?: () => boolean;
  version: string;
  /** Asks the hub for a new secret and persists it; the client reads credentials per request. */
  rotateSecret: (signal: AbortSignal) => Promise<void>;
  log: (msg: string) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  heartbeatMs?: number;
  writeTimeoutMs?: number;
  /** Where writes and verifies leave their screenshots until they are uploaded. */
  shotsDir?: string;
  pollWaitMs?: number;
  /** Pause between polls while the hub's minVersion is above ours. */
  outdatedPollMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** Budget for the last attempt to hand buffered results to the hub on shutdown. */
  shutdownFlushMs?: number;
  /** Packaged agents only: updates itself while the hub's minVersion is above ours. */
  selfUpdate?: SelfUpdater;
  /** Asked before every poll; true makes the loop hand over its results and return `drained`. */
  drainRequested?: () => boolean;
  /** Old downloads are cleaned up between jobs once the process has run this long. */
  cleanupAfterMs?: number;
  now?: () => number;
}

export const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

/** Exponential backoff with "equal jitter": half fixed, half random, capped. */
export function backoffDelay(failures: number, random: () => number, baseMs = 1_000, maxMs = 60_000): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.min(failures, 20));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

const isWriteJobKind = (kind: string): boolean => {
  const parsed = JobKind.safeParse(kind);
  return parsed.success && isWriteKind(parsed.data);
};

/** What a restarted agent reports for an attempt it had not finished: it never runs it again. */
export function interruptedResult(entry: Pick<JournalEntry, 'kind' | 'leaseToken' | 'state'>): JobResult {
  return isWriteJobKind(entry.kind)
    ? {
        leaseToken: entry.leaseToken,
        status: 'unknown',
        error: { code: 'WRITE_UNKNOWN', message: `the agent restarted while the write was ${entry.state}; the comment may have been posted`, retryable: false },
        observedUrl: null,
        artifacts: [],
      }
    : {
        leaseToken: entry.leaseToken,
        status: 'failed',
        error: { code: 'INTERRUPTED', message: `the agent restarted while the job was ${entry.state}`, retryable: true },
        observedUrl: null,
        artifacts: [],
      };
}

const ERROR_MESSAGE_MAX = JobError.shape.message.maxLength ?? 2000;

/**
 * Replaces a result the hub refused for good (a 422, say), so the job ends with the reason attached.
 * For a write it is `unknown`, never `failed`: the comment may have been posted.
 */
export function rejectedResult(leaseToken: string, kind: string, hubMessage: string): JobResult {
  const message = `hub rejected result: ${hubMessage}`.slice(0, ERROR_MESSAGE_MAX);
  return isWriteJobKind(kind)
    ? { leaseToken, status: 'unknown', error: { code: 'WRITE_UNKNOWN', message, retryable: false }, observedUrl: null, artifacts: [] }
    : { leaseToken, status: 'failed', error: { code: 'BAD_INPUT', message, retryable: false }, observedUrl: null, artifacts: [] };
}

/** Told to the hub on every poll, so it hands this agent only jobs it can run. */
const AGENT_KINDS = [...SUPPORTED_KINDS];

const journalJob = (job: Job): JournalJob => ({
  id: job.id,
  attempt: job.attempt,
  kind: job.kind,
  leaseToken: job.leaseToken,
  idempotencyKey: job.kind === 'write.comment' ? job.input.idempotencyKey : null,
});

export async function runPollLoop(deps: PollLoopDeps, shutdown: AbortSignal): Promise<RunOutcome> {
  const sleep = deps.sleep ?? abortableSleep;
  const random = deps.random ?? Math.random;
  const log = deps.log;
  const writes = deps.writes ?? (() => false);
  const now = deps.now ?? Date.now;
  const startedAt = now();
  let failures = 0;
  let warnedMinVersion: string | null = null;
  let cleanupDue = deps.selfUpdate !== undefined;
  // A rollback the launcher did before this start, told to the hub on polls until one is accepted.
  let updateFailure = deps.selfUpdate?.pendingRollbackReport() ?? null;
  // Attempts this process already finished and handed over. The journal row is gone after the ack, so
  // this is what keeps a hub that offers the same attempt again from getting it run twice.
  const handled = new Set<string>();
  const keyOf = (jobId: string, attempt: number) => `${jobId}#${attempt}`;
  const forget = (jobId: string, attempt: number) => {
    deps.journal.ack(jobId, attempt);
    handled.add(keyOf(jobId, attempt));
    if (handled.size > 1_000) handled.delete(handled.values().next().value as string);
  };

  /**
   * Sends one buffered result. true = done with it (acked, or the hub will never take it); false = keep
   * it and resend later. Only a 2xx, a 409 (not our lease) or a 404 (no such job) ends the resending:
   * the hub may still take a late result, for example to upgrade a job it marked `unknown`.
   */
  const deliver = async (entry: { jobId: string; attempt: number; kind: string; result: JobResult; rejection?: string | null }, signal: AbortSignal): Promise<boolean> => {
    try {
      await deps.client.result(entry.jobId, entry.result, signal);
      forget(entry.jobId, entry.attempt);
      return true;
    } catch (err) {
      if (isUnauthorized(err)) throw err;
      const what = `result for job ${entry.jobId} attempt ${entry.attempt}`;
      if (isLeaseConflict(err) || isNotFound(err)) {
        log(`${what} dropped: ${isLeaseConflict(err) ? 'the lease is no longer ours' : 'the hub no longer knows the job'}`);
        forget(entry.jobId, entry.attempt);
        return true;
      }
      if (err instanceof HubError && !isTransient(err)) {
        if (entry.rejection) {
          log(`${what}: the hub also rejected the failure report, dropped: ${err.message}`);
          forget(entry.jobId, entry.attempt);
          return true;
        }
        // A definitive refusal would repeat on every resend; report why instead, once.
        const detail = err.detail ?? err.message;
        log(`${what} rejected by the hub (${err.message}); reporting it as failed instead`);
        const replacement = rejectedResult(entry.result.leaseToken, entry.kind, detail);
        deps.journal.rejected(entry.jobId, entry.attempt, detail, replacement);
        return deliver({ ...entry, result: replacement, rejection: detail }, signal);
      }
      if (!signal.aborted) log(`${what} kept for later: ${errorMessage(err)}`);
      return false;
    }
  };

  /** Resends every buffered result, oldest first; stops at the first one the hub could not take. */
  const flush = async (signal: AbortSignal): Promise<void> => {
    for (const entry of deps.journal.list()) {
      if (signal.aborted) return;
      if (entry.state !== 'finished' || !entry.result) continue;
      if (!(await deliver({ jobId: entry.jobId, attempt: entry.attempt, kind: entry.kind, result: entry.result, rejection: entry.rejection }, signal))) return;
    }
  };

  /** Attempts left unfinished by a previous process become results; nothing is re-run. */
  const recover = () => {
    for (const entry of deps.journal.list()) {
      if (entry.state === 'finished') continue;
      log(`job ${entry.jobId} attempt ${entry.attempt} (${entry.kind}) was ${entry.state} when the agent stopped; reporting it, not re-running it`);
      deps.journal.finished({ id: entry.jobId, attempt: entry.attempt, kind: entry.kind, leaseToken: entry.leaseToken }, interruptedResult(entry));
    }
  };

  const handleJob = async (raw: unknown): Promise<void> => {
    const admission = admitJob(raw, deps.profiles, writes());
    if (!admission.ok) {
      const ref = admission.ref;
      log(`refused job ${ref?.id ?? '(unreadable)'} kind=${admission.kind ?? '?'}: ${admission.error.message}`);
      if (!ref) return; // nothing to report against; the lease will expire on the hub
      const result: JobResult = { leaseToken: ref.leaseToken, status: 'failed', error: admission.error, observedUrl: null, artifacts: [] };
      const job = { id: ref.id, attempt: ref.attempt, kind: admission.kind ?? 'unknown', leaseToken: ref.leaseToken };
      deps.journal.finished(job, result);
      if (!shutdown.aborted) await deliver({ jobId: ref.id, attempt: ref.attempt, kind: job.kind, result }, shutdown);
      return;
    }
    const job = admission.job;
    if (handled.has(keyOf(job.id, job.attempt)) || deps.journal.get(job.id, job.attempt)) {
      log(`job ${job.id} attempt ${job.attempt} is already in the journal; not running it again`);
      return;
    }
    deps.journal.received(journalJob(job));
    if (job.kind === 'read.feed') log(`job ${job.id} attempt ${job.attempt} read.feed ${job.input.feed.source} profile=${job.profile}`);
    else if (job.kind === 'read.replies') log(`job ${job.id} attempt ${job.attempt} read.replies ${job.input.platform} ${job.input.commentUrl} profile=${job.profile}`);
    else log(`job ${job.id} attempt ${job.attempt} ${job.kind} ${job.input.platform} ${job.input.url} key=${job.input.idempotencyKey} profile=${job.profile}`);

    const result = await executeJob(job, {
      client: deps.client,
      journal: deps.journal,
      runner: deps.runner,
      writeRunner: deps.writeRunner,
      shutdown,
      heartbeatMs: deps.heartbeatMs,
      writeTimeoutMs: deps.writeTimeoutMs,
      shotsDir: deps.shotsDir,
      log,
    });
    if (!result) {
      log(`job ${job.id} attempt ${job.attempt}: lease lost, result dropped`);
      forget(job.id, job.attempt);
      return;
    }
    deps.journal.finished(journalJob(job), result);
    log(`job ${job.id} attempt ${job.attempt} ${result.status}${result.status === 'succeeded' ? '' : ` ${result.error.code}: ${result.error.message}`}`);
    if (!shutdown.aborted) await deliver({ jobId: job.id, attempt: job.attempt, kind: job.kind, result }, shutdown);
  };

  const finalFlush = async () => {
    try {
      await flush(AbortSignal.timeout(deps.shutdownFlushMs ?? 500));
    } catch (err) {
      if (!isUnauthorized(err)) throw err;
    }
  };

  recover();
  try {
    while (!shutdown.aborted) {
      try {
        await flush(shutdown);
        if (shutdown.aborted) break;
        if (deps.drainRequested?.()) {
          log('asked to finish (daemon stop, restart or logout); handing over results and exiting');
          await finalFlush();
          return 'drained';
        }
        if (cleanupDue && now() - startedAt >= (deps.cleanupAfterMs ?? 120_000)) {
          cleanupDue = false;
          await deps.selfUpdate?.cleanup(shutdown);
        }
        const hello = { version: deps.version, waitMs: deps.pollWaitMs ?? POLL_MAX_WAIT_MS, writes: writes(), kinds: AGENT_KINDS };
        const res = await deps.client.poll(updateFailure ? { ...hello, updateFailure } : hello, shutdown);
        failures = 0;
        if (updateFailure) {
          log(`told the hub that ${updateFailure.version} was rolled back`);
          deps.selfUpdate?.ackRollbackReport(updateFailure.at);
          updateFailure = null;
        }
        if (res.rotate) {
          try {
            await deps.rotateSecret(shutdown);
            log('device secret rotated');
          } catch (err) {
            if (isUnauthorized(err)) throw err;
            if (!shutdown.aborted) log(`secret rotation failed, will retry: ${errorMessage(err)}`);
          }
        }
        if (isBelow(deps.version, res.minVersion)) {
          if (warnedMinVersion !== res.minVersion) {
            log(`the hub requires agent ${res.minVersion} or newer (this is ${deps.version}); no jobs until the agent is updated`);
            warnedMinVersion = res.minVersion;
          }
          if (res.job === null || res.job === undefined) {
            if ((await deps.selfUpdate?.check(res.minVersion, shutdown)) === 'staged') {
              await finalFlush();
              return 'update';
            }
            await sleep(deps.outdatedPollMs ?? 60_000, shutdown);
            continue;
          }
        }
        if (res.job !== null && res.job !== undefined) await handleJob(res.job);
      } catch (err) {
        if (shutdown.aborted) break;
        if (isUnauthorized(err)) {
          log('the hub rejected this agent (revoked, removed from the workspace, or a wrong secret); run `gomfeed login --force`');
          return 'revoked';
        }
        if (updateFailure && err instanceof HubError && err.status === 400) {
          // The hub refused the hello, maybe for the rollback report: poll again without it. The report stays
          // unacknowledged, so the next start offers it again (a hub that took the hello acks it above).
          log(`the hub refused the hello with a rollback report (${err.message}); ${updateFailure.version} was rolled back, not reported now, offered again at the next start`);
          updateFailure = null;
          continue;
        }
        const delay = backoffDelay(failures++, random, deps.backoffBaseMs, deps.backoffMaxMs);
        log(`${errorMessage(err)}; retrying in ${Math.round(delay / 100) / 10}s`);
        await sleep(delay, shutdown);
      }
    }
    await finalFlush();
    return 'stopped';
  } finally {
    deps.journal.close();
  }
}
