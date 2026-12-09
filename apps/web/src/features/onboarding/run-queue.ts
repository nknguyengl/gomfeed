import type { SourceRun } from '@gomfeed/contracts';

import { errorCodeOf } from '@/data/hub/errors';

/** Where one source of the queue is. */
export type QueueEntry =
  | { state: 'waiting' }
  | { state: 'reading' }
  | { state: 'done'; run: SourceRun }
  | { state: 'failed'; code: string | null; error: unknown };

export interface RunQueueDeps {
  /** Starts a read of the source now; answers its run id. */
  start: (sourceId: string) => Promise<string>;
  /**
   * Settles once the source's run is finished: the run `runId`, or with null the one already in
   * progress (the hub said BUSY: the schedule picked the source up first).
   */
  finished: (sourceId: string, runId: string | null) => Promise<SourceRun>;
  /** Settles when another read of the workspace may have ended: its next `source.run`, or a while. */
  nextRunEnd: () => Promise<void>;
  onChange: (sourceId: string, entry: QueueEntry) => void;
  /** Stops the queue between steps (the screen was left). */
  signal?: AbortSignal;
}

/** RATE_LIMITED answers in a row after which the source is given up, not waited for again. */
export const MAX_WAITS = 10;

/**
 * Reads the sources one at a time, as the hub lets a workspace read one public source at a time
 * on demand. RATE_LIMITED waits for a read to end and tries again; BUSY waits for the read already
 * in progress; any other failure marks that source failed and goes on with the next.
 */
export async function runQueue(sourceIds: readonly string[], deps: RunQueueDeps): Promise<void> {
  for (const id of sourceIds) deps.onChange(id, { state: 'waiting' });
  for (const id of sourceIds) {
    if (deps.signal?.aborted) return;
    deps.onChange(id, { state: 'reading' });
    deps.onChange(id, await readOne(id, deps));
  }
}

async function readOne(id: string, deps: RunQueueDeps): Promise<QueueEntry> {
  for (let waits = 0; ; waits++) {
    let runId: string | null;
    try {
      runId = await deps.start(id);
    } catch (error) {
      const code = errorCodeOf(error) ?? null;
      if (code === 'RATE_LIMITED' && waits < MAX_WAITS && !deps.signal?.aborted) {
        await deps.nextRunEnd();
        continue;
      }
      if (code !== 'BUSY') return { state: 'failed', code, error };
      runId = null;
    }
    try {
      const run = await deps.finished(id, runId);
      return run.errorCode ? { state: 'failed', code: run.errorCode, error: new Error(run.errorMessage ?? run.errorCode) } : { state: 'done', run };
    } catch (error) {
      return { state: 'failed', code: errorCodeOf(error) ?? null, error };
    }
  }
}
