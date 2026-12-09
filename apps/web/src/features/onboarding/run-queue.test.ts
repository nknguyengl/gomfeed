import type { SourceRun } from '@gomfeed/contracts';
import { describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';

import { MAX_WAITS, type QueueEntry, runQueue, type RunQueueDeps } from './run-queue';

const run = (id: string, patch: Partial<SourceRun> = {}): SourceRun => ({
  id: id as SourceRun['id'],
  startedAt: '2026-11-30T10:00:00.000Z',
  finishedAt: '2026-11-30T10:00:05.000Z',
  jobId: null,
  fetched: 12,
  new: 5,
  updated: 0,
  errorCode: null,
  errorMessage: null,
  warnings: [],
  ...patch,
});

const busy = (code: 'RATE_LIMITED' | 'BUSY') => new HubError(409, code, 'later');

function deps(start: RunQueueDeps['start'], patch: Partial<RunQueueDeps> = {}) {
  const log: string[] = [];
  const states = new Map<string, QueueEntry>();
  const all: RunQueueDeps = {
    start: vi.fn(async (id: string) => {
      log.push(`start ${id}`);
      return start(id);
    }),
    finished: vi.fn(async (id: string, runId: string | null) => {
      log.push(`finished ${id} ${runId}`);
      return run(runId ?? `${id}-current`);
    }),
    nextRunEnd: vi.fn(async () => {
      log.push('wait');
    }),
    onChange: (id, entry) => states.set(id, entry),
    ...patch,
  };
  return { all, log, states };
}

describe('runQueue', () => {
  it('reads each source after the one before has finished', async () => {
    const { all, log, states } = deps(async (id) => `run-${id}`);
    await runQueue(['a', 'b'], all);
    expect(log).toEqual(['start a', 'finished a run-a', 'start b', 'finished b run-b']);
    expect(states.get('b')).toEqual({ state: 'done', run: run('run-b') });
  });

  it('waits for a read of the workspace to end when the hub is rate limited, then tries again', async () => {
    let refusals = 2;
    const { all, log } = deps(async (id) => {
      if (refusals-- > 0) throw busy('RATE_LIMITED');
      return `run-${id}`;
    });
    await runQueue(['a'], all);
    expect(log).toEqual(['start a', 'wait', 'start a', 'wait', 'start a', 'finished a run-a']);
  });

  it('follows the read already in progress when the source is busy', async () => {
    const { all, log, states } = deps(async () => {
      throw busy('BUSY');
    });
    await runQueue(['a'], all);
    expect(log).toEqual(['start a', 'finished a null']);
    expect(states.get('a')).toMatchObject({ state: 'done' });
  });

  it('marks a failed source and goes on with the next', async () => {
    const { all, log, states } = deps(async (id) => {
      if (id === 'a') throw new HubError(404, 'NOT_FOUND', 'gone');
      return `run-${id}`;
    });
    await runQueue(['a', 'b'], all);
    expect(states.get('a')).toMatchObject({ state: 'failed', code: 'NOT_FOUND' });
    expect(log).toEqual(['start a', 'start b', 'finished b run-b']);
    expect(states.get('b')).toMatchObject({ state: 'done' });
  });

  it('marks a source whose run ended with an error as failed', async () => {
    const { all, states } = deps(async (id) => `run-${id}`, {
      finished: async (_id, runId) => run(runId ?? '', { errorCode: 'UPSTREAM_BROKEN', errorMessage: 'The read said no' }),
    });
    await runQueue(['a'], all);
    expect(states.get('a')).toMatchObject({ state: 'failed', code: 'UPSTREAM_BROKEN' });
  });

  it('gives a source up after waiting too many times', async () => {
    const { all, states } = deps(async () => {
      throw busy('RATE_LIMITED');
    });
    await runQueue(['a'], all);
    expect(all.nextRunEnd).toHaveBeenCalledTimes(MAX_WAITS);
    expect(states.get('a')).toMatchObject({ state: 'failed', code: 'RATE_LIMITED' });
  });

  it('stops before the next source once aborted', async () => {
    const controller = new AbortController();
    const { all, log, states } = deps(async (id) => {
      controller.abort();
      return `run-${id}`;
    });
    await runQueue(['a', 'b'], { ...all, signal: controller.signal });
    expect(log).toEqual(['start a', 'finished a run-a']);
    expect(states.get('b')).toEqual({ state: 'waiting' });
  });
});
