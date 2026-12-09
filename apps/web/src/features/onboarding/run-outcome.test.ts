import type { SourceRun } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { failureLevel, mainFailure, outcomeOf, phaseOf, progressByKind } from './run-outcome';
import type { QueueEntry } from './run-queue';

const done = { state: 'done', run: { new: 2 } as SourceRun } as const satisfies QueueEntry;
const failed = (code: string | null): QueueEntry => ({ state: 'failed', code, error: new Error(code ?? '') });

describe('outcomeOf', () => {
  it('calls a read that found posts found, even with a source failing', () => {
    expect(outcomeOf([done, failed('NEED_LOGIN')], 3)).toBe('found');
  });

  it('calls reads that all worked but found nothing empty', () => {
    expect(outcomeOf([done, done], 0)).toBe('empty');
    expect(outcomeOf([], 0)).toBe('empty');
  });

  it('calls some failed sources and nothing found partial', () => {
    expect(outcomeOf([done, failed('NEED_LOGIN')], 0)).toBe('partial');
  });

  it('calls every source failed allFailed, whatever posts the workspace held before', () => {
    expect(outcomeOf([failed('NEED_LOGIN'), failed(null)], 0)).toBe('allFailed');
    expect(outcomeOf([failed('INTERNAL')], 4)).toBe('allFailed');
  });

  it('never calls the run allFailed once the system sources delivered posts', () => {
    expect(outcomeOf([failed('NEED_LOGIN')], 0, true)).toBe('partial');
    expect(outcomeOf([failed('NEED_LOGIN')], 2, true)).toBe('found');
  });
});

describe('mainFailure', () => {
  it('answers the code most failed sources share', () => {
    expect(mainFailure([failed('INTERNAL'), failed('NEED_LOGIN'), done, failed('NEED_LOGIN')])).toBe('NEED_LOGIN');
  });

  it('answers null when nothing failed', () => {
    expect(mainFailure([done, undefined])).toBeNull();
  });
});

describe('phaseOf', () => {
  it('reads until the queue is through', () => {
    expect(phaseOf({ done: false, outcome: 'found', read: 0, waitOver: false })).toBe('reading');
  });

  it('filters while the reads brought posts, no client is found yet and the wait lasts', () => {
    expect(phaseOf({ done: true, outcome: 'empty', read: 6, waitOver: false })).toBe('filtering');
    expect(phaseOf({ done: true, outcome: 'partial', read: 6, waitOver: false })).toBe('filtering');
  });

  it('concludes once the wait is over, at once when the reads brought nothing, and never waits on found or allFailed', () => {
    expect(phaseOf({ done: true, outcome: 'empty', read: 6, waitOver: true })).toBe('empty');
    expect(phaseOf({ done: true, outcome: 'partial', read: 0, waitOver: false })).toBe('partial');
    expect(phaseOf({ done: true, outcome: 'found', read: 6, waitOver: false })).toBe('found');
    expect(phaseOf({ done: true, outcome: 'allFailed', read: 0, waitOver: false })).toBe('allFailed');
  });

  it('keeps reading while the system sources have delivered nothing yet, unless a client is already found', () => {
    expect(phaseOf({ done: true, outcome: 'empty', read: 0, waitOver: false, system: 'waiting' })).toBe('reading');
    expect(phaseOf({ done: true, outcome: 'found', read: 3, waitOver: false, system: 'waiting' })).toBe('found');
  });

  it('says the first posts are on their way when the system delivered nothing within the wait and nothing else came', () => {
    expect(phaseOf({ done: true, outcome: 'empty', read: 0, waitOver: false, system: 'late' })).toBe('pending');
    expect(phaseOf({ done: true, outcome: 'empty', read: 4, waitOver: false, system: 'late' })).toBe('filtering');
    expect(phaseOf({ done: true, outcome: 'empty', read: 4, waitOver: false, system: 'delivered' })).toBe('filtering');
  });
});

describe('failureLevel', () => {
  it('asks the person to act on a failure only they can fix', () => {
    for (const code of ['NEED_LOGIN', 'CHECKPOINT', 'NOT_FOUND', 'AGENT_OFFLINE', 'FORBIDDEN']) expect(failureLevel(code)).toBe('action');
  });

  it('lets a passing failure and an unknown code pass, as the sources are read again', () => {
    for (const code of ['RATE_LIMITED', 'UPSTREAM_BROKEN', 'TIMEOUT', 'BUSY', 'INTERNAL', 'SOMETHING_NEW', null]) expect(failureLevel(code)).toBe('transient');
  });
});

describe('progressByKind', () => {
  const source = (id: string, channel: 'threads' | 'reddit', action: string) => ({ id, channel, action });
  const sources = [source('a', 'threads', 'search'), source('b', 'reddit', 'subreddit'), source('c', 'threads', 'search')];

  it('groups the sources by channel and action in the order each kind first comes, summing their posts', () => {
    const kinds = progressByKind(sources, { a: done, b: { state: 'reading' }, c: failed('RATE_LIMITED') });
    expect(kinds.map((k) => [k.key, k.count, k.state, k.read, k.ok, k.failed, k.retrying, k.action])).toEqual([
      ['threads|search', 2, 'finished', 2, 1, 1, 1, null],
      ['reddit|subreddit', 1, 'reading', 0, 0, 0, 0, null],
    ]);
  });

  it('reads only while one source of the kind is being read, and waits otherwise', () => {
    expect(progressByKind(sources, {})[0]!.state).toBe('waiting');
    expect(progressByKind(sources, { a: done, c: { state: 'waiting' } })[0]!.state).toBe('waiting');
    expect(progressByKind(sources, { a: done, c: { state: 'reading' } })[0]!.state).toBe('reading');
  });

  it('keeps the code of a failure the person can act on', () => {
    expect(progressByKind(sources, { a: failed('UPSTREAM_BROKEN'), c: failed('NEED_LOGIN') })[0]!.action).toBe('NEED_LOGIN');
  });
});
