import { SourceRunList } from '@gomfeed/contracts';

import { SOURCE_LIST } from './sources';
import { fixtureId, ID_PREFIX } from './workspace';

const HISTORY = 6;
const MINUTE = 60_000;

/**
 * Each source's runs, newest first: its `lastRun`, then earlier runs one schedule apart. A source
 * failing now had two good runs before its first failure, so the history shows when it broke.
 */
export const SOURCE_RUNS: ReadonlyMap<string, SourceRunList> = new Map(
  SOURCE_LIST.items.map((source, index) => {
    const last = source.lastRun;
    if (!last) return [source.id, SourceRunList.parse({ items: [] })];
    const runs: unknown[] = [last];
    for (let step = 1; step < HISTORY; step++) {
      const started = Date.parse(last.startedAt) - step * source.everyMinutes * MINUTE;
      const failing = last.errorCode !== null && step < source.failCount;
      const fresh = failing ? 0 : (index * 7 + step * 5) % 23;
      runs.push({
        ...last,
        id: fixtureId(ID_PREFIX.run, 1000 + index * HISTORY + step),
        startedAt: new Date(started).toISOString(),
        finishedAt: new Date(started + 40_000).toISOString(),
        jobId: last.jobId && fixtureId(ID_PREFIX.job, 1000 + index * HISTORY + step),
        fetched: failing ? 0 : fresh + 12,
        new: fresh,
        updated: failing ? 0 : step % 3,
        errorCode: failing ? last.errorCode : null,
        errorMessage: failing ? last.errorMessage : null,
        warnings: [],
      });
    }
    return [source.id, SourceRunList.parse({ items: runs })];
  }),
);
