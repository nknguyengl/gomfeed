import type { QueueEntry } from './run-queue';
import { groupByKind, type SourceKindOf } from './source-kinds';

/**
 * How the first read went: posts were found, every read worked but found none, some sources
 * failed and none found anything, or no source could be read at all.
 */
export type RunOutcome = 'found' | 'empty' | 'partial' | 'allFailed';

/**
 * What the screen tells once the queue is through. A run that ended with an error code counts as
 * failed; failed reads are never all of it once posts from the system sources came (`served`).
 */
export function outcomeOf(entries: readonly (QueueEntry | undefined)[], found: number, served = false): RunOutcome {
  const failed = entries.filter((entry) => entry?.state === 'failed').length;
  if (!served && entries.length > 0 && failed === entries.length) return 'allFailed';
  if (found > 0) return 'found';
  return failed > 0 ? 'partial' : 'empty';
}

/**
 * Where the system sources of the workspace's industry are in the first run: none to wait for,
 * posts not delivered yet, delivered, or not delivered within the wait.
 */
export type SystemState = 'none' | 'waiting' | 'delivered' | 'late';

/**
 * Where the screen is: still reading, a finished outcome, `filtering`: the reads brought posts but
 * none is a client yet, and classification may still find some before the wait is over; or
 * `pending`: the system sources delivered nothing within the wait and nothing else came either.
 */
export type RunPhase = 'reading' | 'filtering' | 'pending' | RunOutcome;

export function phaseOf({
  done,
  outcome,
  read,
  waitOver,
  system = 'none',
}: {
  done: boolean;
  outcome: RunOutcome;
  read: number;
  waitOver: boolean;
  system?: SystemState;
}): RunPhase {
  if (!done) return 'reading';
  if (outcome === 'found') return outcome;
  if (system === 'waiting') return 'reading';
  if (system === 'late' && read === 0) return 'pending';
  if ((outcome === 'empty' || outcome === 'partial') && read > 0 && !waitOver) return 'filtering';
  return outcome;
}

/** The error code most of the failed sources share, so one sentence can say why; null when none failed. */
export function mainFailure(entries: readonly (QueueEntry | undefined)[]): string | null {
  const counts = new Map<string | null, number>();
  for (const entry of entries) if (entry?.state === 'failed') counts.set(entry.code, (counts.get(entry.code) ?? 0) + 1);
  let main: string | null = null;
  let most = 0;
  for (const [code, count] of counts) {
    if (count > most) [main, most] = [code, count];
  }
  return main;
}

/**
 * Failures of a read the person can do something about: sign in, open the agent, fix the address.
 * Everything else (a busy or changed source, a slow answer, an unknown code) passes
 * by itself as the sources are read again on schedule.
 */
const ACTION_CODES: ReadonlySet<string> = new Set([
  'NEED_SETUP',
  'NEED_LOGIN',
  'CHECKPOINT',
  'NOT_FOUND',
  'BAD_INPUT',
  'BROWSER_OFFLINE',
  'AGENT_OFFLINE',
  'VERSION_TOO_OLD',
  'FORBIDDEN',
  'URL_BLOCKED',
]);

export type FailureLevel = 'transient' | 'action';

export function failureLevel(code: string | null): FailureLevel {
  return code !== null && ACTION_CODES.has(code) ? 'action' : 'transient';
}

/** Where one kind of source is in the first read. */
export interface KindProgress<T extends SourceKindOf> {
  key: string;
  first: T;
  count: number;
  /** `reading` while one of the kind is being read, `finished` once all are, `waiting` otherwise. */
  state: 'waiting' | 'reading' | 'finished';
  /** New posts the reads of the kind brought. */
  read: number;
  /** Reads of the kind that worked. */
  ok: number;
  failed: number;
  /** Failed reads that pass by themselves: the source is read again on schedule. */
  retrying: number;
  /** The code of a failure the person can act on, when the kind has one. */
  action: string | null;
}

/** The sources' progress grouped by kind, so the screen says "Threads · tìm kiếm: 12 bài" once, not per search. */
export function progressByKind<T extends SourceKindOf & { id: string }>(sources: readonly T[], entries: Readonly<Record<string, QueueEntry>>): KindProgress<T>[] {
  return groupByKind(sources).map(({ key, first, members }) => {
    const states = members.map((source) => entries[source.id]);
    let read = 0;
    let ok = 0;
    let failed = 0;
    let retrying = 0;
    let action: string | null = null;
    for (const entry of states) {
      if (entry?.state === 'done') {
        ok++;
        read += entry.run.new;
      } else if (entry?.state === 'failed') {
        failed++;
        if (failureLevel(entry.code) === 'transient') retrying++;
        else action ??= entry.code;
      }
    }
    const state = ok + failed === members.length ? 'finished' : states.some((entry) => entry?.state === 'reading') ? 'reading' : 'waiting';
    return { key, first, count: members.length, state, read, ok, failed, retrying, action };
  });
}
