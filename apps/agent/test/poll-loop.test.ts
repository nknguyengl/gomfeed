import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { JobResult } from '@gomfeed/contracts/agent';
import { createHubClient } from '../src/hub-client.ts';
import { openJournal, type Journal } from '../src/journal.ts';
import { createCommandRunner } from '../src/command-runner.ts';
import { backoffDelay, rejectedResult, runPollLoop, type PollLoopDeps, type RunOutcome } from '../src/poll-loop.ts';
import type { CheckOutcome, SelfUpdater, UpdateFailure } from '../src/self-update.ts';
import { createWriteRunner } from '../src/write-adapters/index.ts';
import {
  IDS,
  PROFILE,
  SECRET,
  blockUntilAborted,
  envelope,
  err,
  fakeSpawn,
  lease,
  ok,
  poll,
  readJob,
  repliesJob,
  startFakeHub,
  tempDir,
  waitFor,
  writeJob,
  type FakeHub,
  type HubHandler,
} from './helpers.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

interface Harness {
  hub: FakeHub;
  spawn: ReturnType<typeof fakeSpawn>;
  logs: string[];
  sleeps: number[];
  shutdown: AbortController;
  done: Promise<RunOutcome>;
  results: () => JobResult[];
  stop: () => Promise<RunOutcome>;
  /** Where write and verify jobs get their folders (writes only). */
  shotsDir: string | null;
}

/** One poll answer per entry, then polls hang (an idle hub) until shutdown. */
function scriptedPolls(polls: (() => ReturnType<HubHandler>)[], other: HubHandler): HubHandler {
  return (req) => {
    if (req.path === '/poll') return polls.shift()?.() ?? 'hang';
    return other(req);
  };
}

const defaultJobRoutes: HubHandler = (req) => {
  if (req.path.endsWith('/start') || req.path.endsWith('/heartbeat')) return lease();
  if (req.path.endsWith('/result')) return ok({ ok: true });
  return err(404, 'NOT_FOUND');
};

async function harness(
  handler: HubHandler,
  opts: { answer?: Parameters<typeof fakeSpawn>[0]; journal?: Journal; deps?: Partial<PollLoopDeps>; writes?: boolean } = {},
): Promise<Harness> {
  const hub = await startFakeHub(handler);
  cleanups.push(() => hub.close());
  const spawn = fakeSpawn(opts.answer);
  const logs: string[] = [];
  const sleeps: number[] = [];
  const shutdown = new AbortController();
  let secret = SECRET;
  const client = createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: secret }), timeoutMs: 2_000 });
  const runner = createCommandRunner({ hostEntry: '/v/command-host.mjs', browsersDir: '/b', commandsEntry: '/v/browser-commands/index.js', spawn: spawn.spawn });
  const shots = opts.writes ? tempDir() : null;
  if (shots) cleanups.push(shots.cleanup);
  const done = runPollLoop(
    {
      client,
      journal: opts.journal ?? openJournal(':memory:'),
      runner,
      ...(opts.writes && shots ? { writeRunner: createWriteRunner(runner), shotsDir: shots.dir, writes: () => true } : {}),
      profiles: [PROFILE],
      version: '0.1.0',
      rotateSecret: async (signal) => {
        secret = (await client.rotate(signal)).deviceSecret;
      },
      log: (m) => logs.push(m),
      sleep: async (ms, signal) => {
        sleeps.push(ms);
        if (!signal.aborted) await new Promise((r) => setTimeout(r, 1));
      },
      heartbeatMs: 20,
      pollWaitMs: 1_000,
      ...opts.deps,
    },
    shutdown.signal,
  );
  const stop = async () => {
    shutdown.abort();
    return done;
  };
  cleanups.push(() => stop());
  const results = () => hub.requests.filter((r) => r.path.endsWith('/result')).map((r) => r.body as JobResult);
  return { hub, spawn, logs, sleeps, shutdown, done, results, stop, shotsDir: shots?.dir ?? null };
}

describe('poll loop', () => {
  it('polls, starts, heartbeats and reports a read with the bearer of this agent', async () => {
    const h = await harness(scriptedPolls([() => poll(readJob())], defaultJobRoutes), {
      answer: async () => {
        await new Promise((r) => setTimeout(r, 80));
        return envelope([{ id: 'p1' }, { id: 'p2' }]);
      },
    });
    await waitFor(() => h.results().length === 1);
    expect(h.hub.paths().slice(0, 3)).toEqual(['POST /poll', `POST /jobs/${IDS.job}/start`, `POST /jobs/${IDS.job}/heartbeat`]);
    expect(h.hub.paths()).toContain(`POST /jobs/${IDS.job}/result`);
    expect(h.hub.requests.every((r) => r.auth === `Bearer ${IDS.agent}:${SECRET}`)).toBe(true);
    const [result] = h.results();
    expect(result).toMatchObject({ status: 'succeeded', leaseToken: IDS.lease, output: { rows: [{ id: 'p1' }, { id: 'p2' }], warnings: [] } });
    expect(h.spawn.calls[0]!.args.slice(1)).toEqual([`--profile=${PROFILE}`, 'facebook', 'group-feed', '--group=123456', '--limit=20', '-f', 'json']);
    expect(await h.stop()).toBe('stopped');
  });

  it('refuses a job outside the allowlist without spawning the command host and without start', async () => {
    const bad = [
      readJob({ kind: 'shell.exec' }),
      readJob({ input: { feed: { source: 'facebook.feed' }, limit: 5, flags: '--eval' } }),
      readJob({ profile: 'Someone Else' }),
      writeJob({ input: { ...writeJob().input, url: 'https://evil.example/posts/1' } }),
    ].map((job, i) => () => poll({ ...job, id: `0c0c0c0c-0000-4000-8000-0000000001${String(i).padStart(2, '0')}` }));
    const count = bad.length;
    const h = await harness(scriptedPolls(bad, defaultJobRoutes));
    await waitFor(() => h.results().length === count);
    expect(h.spawn.calls).toHaveLength(0);
    expect(h.hub.paths().some((p) => p.endsWith('/start'))).toBe(false);
    for (const r of h.results()) expect(r).toMatchObject({ status: 'failed', error: { code: 'BAD_INPUT', retryable: false } });
    expect(h.results()).toHaveLength(count);
  });

  it('posts a comment once through the plugin and never again for the same idempotency key', async () => {
    const commentUrl = 'https://www.facebook.com/groups/1/posts/2/?comment_id=9';
    const answer = () => envelope([{ status: 'posted', post_url: 'https://www.facebook.com/groups/1/posts/2/', account: 'alice', comment_url: commentUrl }]);
    const reissued = writeJob({ id: IDS.job2, leaseToken: '0e0e0e0e-0000-4000-8000-0000000000e2' });
    const h = await harness(scriptedPolls([() => poll(writeJob()), () => poll(reissued)], defaultJobRoutes), { answer, writes: true });
    await waitFor(() => h.results().length === 2);
    expect(h.spawn.calls).toHaveLength(1);
    const jobDir = join(h.shotsDir!, `${IDS.job}-1`);
    expect(h.spawn.calls[0]!.args.slice(2)).toEqual([
      'facebook',
      'post-comment',
      '--url=https://www.facebook.com/groups/1/posts/2',
      '--text=hello',
      '--account=alice',
      `--screenshot-dir=${jobDir}`,
      `--armed-file=${join(jobDir, `armed-${IDS.key}`)}`,
      '--execute=true',
      '-f',
      'json',
    ]);
    const [first, second] = h.results();
    expect(first).toMatchObject({ status: 'succeeded', output: { commentUrl }, observedUrl: commentUrl });
    expect(second).toEqual({ ...first, leaseToken: reissued.leaseToken });
  });

  it('reports a refusal of the plugin as failed with its code, not as unknown', async () => {
    const answer = () => ({
      exitCode: 1,
      stdout: JSON.stringify({ ok: false, error: { code: 'SC_DUPLICATE', message: 'alice already commented', exitCode: 1 } }),
      stderr: '',
      timedOut: false,
      aborted: false,
    });
    const h = await harness(scriptedPolls([() => poll(writeJob())], defaultJobRoutes), { answer, writes: true });
    await waitFor(() => h.results().length === 1);
    expect(h.results()[0]).toMatchObject({ status: 'failed', error: { code: 'DUPLICATE', retryable: false } });
  });

  it('says in every poll whether posting is on, follows a change without a restart, and refuses writes while off', async () => {
    let on = false;
    const commentUrl = 'https://www.facebook.com/groups/1/posts/2/?comment_id=9';
    const answer = () => envelope([{ status: 'posted', comment_url: commentUrl }]);
    const second = writeJob({ id: IDS.job2, leaseToken: '0e0e0e0e-0000-4000-8000-0000000000e2', input: { ...writeJob().input, idempotencyKey: '0f0f0f0f-0000-4000-8000-0000000000f2' } });
    const h = await harness(
      scriptedPolls(
        [
          () => poll(writeJob()),
          () => {
            on = true; // turned on while the hub holds the next poll
            return poll(second);
          },
        ],
        defaultJobRoutes,
      ),
      { answer, writes: true, deps: { writes: () => on } },
    );
    const hellos = () => h.hub.requests.filter((r) => r.path === '/poll').map((r) => (r.body as { writes: unknown }).writes);
    // The third poll goes out after the second result, so wait for it too.
    await waitFor(() => h.results().length === 2 && hellos().length >= 3);
    expect(hellos().slice(0, 3)).toEqual([false, false, true]);
    const [refused, posted] = h.results();
    expect(refused).toMatchObject({ status: 'failed', error: { code: 'WRITES_OFF', retryable: false } });
    expect(h.hub.paths().filter((p) => p.endsWith(`${IDS.job}/start`))).toHaveLength(0);
    expect(posted).toMatchObject({ status: 'succeeded', output: { commentUrl } });
    expect(h.spawn.calls).toHaveLength(1);
  });

  it('tells the hub every kind it runs, and reads replies with posting off and no write runner', async () => {
    const answer = () => envelope([{ state: 'ok', complete: true, replies: [] }]);
    const h = await harness(scriptedPolls([() => poll(repliesJob())], defaultJobRoutes), { answer });
    await waitFor(() => h.results().length === 1);
    const hello = h.hub.requests.find((r) => r.path === '/poll')!.body as { kinds: string[]; writes: boolean };
    expect(hello.writes).toBe(false);
    expect([...hello.kinds].sort()).toEqual(['read.feed', 'read.replies', 'verify.comment', 'write.comment']);
    expect(h.results()[0]).toMatchObject({ status: 'succeeded', output: { state: 'ok', complete: true, replies: [] } });
    expect(h.spawn.calls.map((c) => c.args.slice(2, 4))).toEqual([['facebook', 'comment-replies']]);
    expect(h.logs.some((l) => l.includes('read.replies facebook https://www.facebook.com/groups/1/posts/2/?comment_id=7'))).toBe(true);
  });

  it('runs a verify while posting is off', async () => {
    const answer = () => envelope([{ found: false, comment_url: null }]);
    const h = await harness(scriptedPolls([() => poll(writeJob({ kind: 'verify.comment' }))], defaultJobRoutes), { answer, writes: true, deps: { writes: () => false } });
    await waitFor(() => h.results().length === 1);
    expect(h.spawn.calls[0]!.args.slice(2, 4)).toEqual(['facebook', 'find-comment']);
    expect(h.results()[0]).toMatchObject({ status: 'succeeded', output: { found: false } });
  });

  it('runs a verify through find-comment and reports what it saw', async () => {
    const commentUrl = 'https://www.facebook.com/groups/1/posts/2/?comment_id=9';
    const answer = () => envelope([{ found: true, comment_url: commentUrl, account: 'alice', post_url: 'https://www.facebook.com/groups/1/posts/2/' }]);
    const h = await harness(scriptedPolls([() => poll(writeJob({ kind: 'verify.comment' }))], defaultJobRoutes), { answer, writes: true });
    await waitFor(() => h.results().length === 1);
    expect(h.spawn.calls[0]!.args.slice(2, 4)).toEqual(['facebook', 'find-comment']);
    expect(h.spawn.calls[0]!.args.some((a) => a.startsWith('--execute'))).toBe(false);
    expect(h.results()[0]).toMatchObject({ status: 'succeeded', output: { found: true, commentUrl }, observedUrl: commentUrl });
  });

  it('kills the running job when a heartbeat says cancel', async () => {
    let beats = 0;
    const h = await harness(
      scriptedPolls([() => poll(readJob())], (req) => (req.path.endsWith('/heartbeat') ? lease(++beats >= 2) : defaultJobRoutes(req))),
      { answer: blockUntilAborted },
    );
    await waitFor(() => h.results().length === 1);
    expect(h.spawn.calls[0]!.opts.signal?.aborted).toBe(true);
    expect(h.results()[0]).toMatchObject({ status: 'failed', error: { code: 'INTERRUPTED', retryable: false } });
  });

  it('does not run a job whose start answers 409, and reports nothing', async () => {
    const h = await harness(scriptedPolls([() => poll(readJob())], (req) => (req.path.endsWith('/start') ? err(409, 'LEASE_EXPIRED') : defaultJobRoutes(req))));
    await waitFor(() => h.hub.paths().some((p) => p.endsWith('/start')));
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 2);
    expect(h.spawn.calls).toHaveLength(0);
    expect(h.results()).toHaveLength(0);
  });

  it('aborts the job and reports nothing when a heartbeat answers 409', async () => {
    const h = await harness(
      scriptedPolls([() => poll(readJob())], (req) => (req.path.endsWith('/heartbeat') ? err(409, 'LEASE_EXPIRED') : defaultJobRoutes(req))),
      { answer: blockUntilAborted },
    );
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 2);
    expect(h.spawn.calls[0]!.opts.signal?.aborted).toBe(true);
    expect(h.results()).toHaveLength(0);
  });

  it('drops a result the hub answers 409 to instead of resending it', async () => {
    const journal = openJournal(':memory:');
    const h = await harness(
      scriptedPolls([() => poll(readJob()), () => poll()], (req) => (req.path.endsWith('/result') ? err(409, 'LEASE_EXPIRED') : defaultJobRoutes(req))),
      { journal: { ...journal, close: () => undefined } },
    );
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 3);
    expect(h.results()).toHaveLength(1);
    expect(journal.list()).toHaveLength(0);
    expect(h.logs.some((l) => l.includes('dropped'))).toBe(true);
    await h.stop();
    journal.close();
  });

  it('after a restart, reports an attempt that had started instead of running it again', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'journal.db');
    const before = openJournal(file);
    const read = readJob();
    const write = writeJob({ id: IDS.job2 });
    before.received({ ...read, kind: 'read.feed' });
    before.started(IDS.job, 1);
    before.received({ ...write, kind: 'write.comment' });
    before.started(IDS.job2, 1);
    before.close(); // the process died here

    // The hub hands the same attempt out again (it has not seen a result yet).
    const h = await harness(scriptedPolls([() => poll(read)], defaultJobRoutes), { journal: openJournal(file) });
    await waitFor(() => h.results().length === 2 && h.hub.paths().filter((p) => p === 'POST /poll').length === 2);
    expect(h.spawn.calls).toHaveLength(0);
    expect(h.hub.paths().some((p) => p.endsWith('/start'))).toBe(false);
    const byLease = h.results();
    expect(byLease).toContainEqual(expect.objectContaining({ status: 'failed', error: expect.objectContaining({ code: 'INTERRUPTED', retryable: true }) }));
    expect(byLease).toContainEqual(expect.objectContaining({ status: 'unknown', error: expect.objectContaining({ code: 'WRITE_UNKNOWN', retryable: false }) }));
    await h.stop();
    const after = openJournal(file);
    expect(after.list()).toHaveLength(0);
    after.close();
  });

  it('keeps a result while the hub is offline and resends it when the hub is back', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'journal.db');
    let offline = true;
    const h = await harness(
      scriptedPolls([() => poll(readJob())], (req) => (req.path.endsWith('/result') && offline ? err(503, 'BUSY', 'draining') : defaultJobRoutes(req))),
      { journal: openJournal(file), deps: { pollWaitMs: 1 } },
    );
    await waitFor(() => h.results().length >= 3);
    const peek = openJournal(file);
    expect(peek.list().map((e) => e.state)).toEqual(['finished']);
    peek.close();
    offline = false;
    await waitFor(() => {
      const j = openJournal(file);
      const n = j.list().length;
      j.close();
      return n === 0;
    });
    expect(h.spawn.calls).toHaveLength(1);
    expect(new Set(h.results().map((r) => JSON.stringify(r))).size).toBe(1);
  });

  it('resends a buffered result left by a previous process', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'journal.db');
    const before = openJournal(file);
    const result: JobResult = { leaseToken: IDS.lease, status: 'succeeded', output: { rows: [], warnings: [] }, observedUrl: null, artifacts: [] };
    before.finished({ id: IDS.job, attempt: 1, kind: 'read.feed', leaseToken: IDS.lease }, result);
    before.close();
    const h = await harness(scriptedPolls([], defaultJobRoutes), { journal: openJournal(file) });
    await waitFor(() => h.results().length === 1);
    expect(h.results()[0]).toEqual(result);
    expect(h.hub.paths()[0]).toBe(`POST /jobs/${IDS.job}/result`);
  });

  it('keeps polling without jobs while the hub requires a newer version', async () => {
    const outdated = () => poll(null, { minVersion: '9.0.0' });
    const h = await harness(scriptedPolls([outdated, outdated, outdated], defaultJobRoutes), { deps: { outdatedPollMs: 12_345 } });
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 4);
    expect(h.sleeps.filter((ms) => ms === 12_345)).toHaveLength(3);
    expect(h.logs.filter((l) => l.includes('requires agent 9.0.0'))).toHaveLength(1);
    expect(h.spawn.calls).toHaveLength(0);
  });

  /** A self-updater double: answers `check` from the list, records every call. */
  function fakeUpdater(outcomes: CheckOutcome[], report: UpdateFailure | null = null) {
    const calls: string[] = [];
    let pending = report;
    const updater: SelfUpdater = {
      check: async (minVersion) => {
        calls.push(`check ${minVersion}`);
        return outcomes.shift() ?? 'none';
      },
      checkLatest: async () => ({ outcome: 'none', version: null, detail: '' }),
      cleanup: async () => {
        calls.push('cleanup');
      },
      pendingRollbackReport: () => pending,
      ackRollbackReport: (at) => {
        calls.push(`ack ${at}`);
        pending = null;
      },
    };
    return { updater, calls };
  }

  it('exits for update once a newer version is staged, after handing over its results', async () => {
    const outdated = () => poll(null, { minVersion: '9.0.0' });
    const { updater, calls } = fakeUpdater(['failed', 'staged']);
    const h = await harness(scriptedPolls([outdated, outdated, outdated], defaultJobRoutes), { deps: { selfUpdate: updater, outdatedPollMs: 7 } });
    expect(await h.done).toBe('update');
    expect(calls).toEqual(['check 9.0.0', 'check 9.0.0']);
    expect(h.sleeps).toEqual([7]);
    expect(h.hub.paths().filter((p) => p === 'POST /poll')).toHaveLength(2);
  });

  it('runs a leased job before updating: an outdated agent still finishes what the hub gave it', async () => {
    const { updater, calls } = fakeUpdater(['staged']);
    const h = await harness(scriptedPolls([() => poll(readJob(), { minVersion: '9.0.0' }), () => poll(null, { minVersion: '9.0.0' })], defaultJobRoutes), { deps: { selfUpdate: updater } });
    expect(await h.done).toBe('update');
    expect(h.results()).toHaveLength(1);
    expect(calls).toEqual(['check 9.0.0']);
  });

  it('stops as drained when the service asks, after the job in hand is reported', async () => {
    let drain = false;
    let polls = 0;
    const h = await harness(
      async (req) => {
        if (req.path !== '/poll') return defaultJobRoutes(req);
        if (polls++ === 0) return poll(readJob());
        await new Promise((r) => setTimeout(r, 5));
        return poll();
      },
      { deps: { drainRequested: () => drain } },
    );
    await waitFor(() => h.results().length === 1 && polls >= 3);
    drain = true;
    expect(await h.done).toBe('drained');
    expect(h.logs).toContain('asked to finish (daemon stop, restart or logout); handing over results and exiting');
  });

  it('cleans old downloads once, after the agent has run a while', async () => {
    const { updater, calls } = fakeUpdater([]);
    let clock = 0;
    const h = await harness(scriptedPolls([() => poll(), () => poll(), () => poll()], defaultJobRoutes), { deps: { selfUpdate: updater, cleanupAfterMs: 100, now: () => (clock += 40) } });
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 4);
    expect(calls).toEqual(['cleanup']);
  });

  it('reports a rollback in the next hello and acknowledges it once the hub took it', async () => {
    const report = { version: '0.2.0', reason: 'crashed 3 times at startup', at: '2026-12-01T08:00:00.000Z' };
    const { updater, calls } = fakeUpdater([], report);
    const h = await harness(scriptedPolls([() => poll(), () => poll()], defaultJobRoutes), { deps: { selfUpdate: updater } });
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 3);
    const hellos = h.hub.requests.filter((r) => r.path === '/poll').map((r) => (r.body as { updateFailure?: unknown }).updateFailure);
    expect(hellos).toEqual([report, undefined, undefined]);
    expect(calls).toEqual([`ack ${report.at}`]);
    expect(h.logs).toContain('told the hub that 0.2.0 was rolled back');
  });

  it('keeps the rollback report unacknowledged when the hub refuses the hello with 400, and polls again without it', async () => {
    const report = { version: '0.2.0', reason: 'exited 65', at: '2026-12-01T08:00:00.000Z' };
    const { updater, calls } = fakeUpdater([], report);
    const h = await harness(
      (req) => {
        if (req.path !== '/poll') return defaultJobRoutes(req);
        return (req.body as { updateFailure?: unknown }).updateFailure ? err(400, 'BAD_INPUT', 'unrecognized key: updateFailure') : 'hang';
      },
      { deps: { selfUpdate: updater } },
    );
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 2);
    const polls = h.hub.requests.filter((r) => r.path === '/poll');
    expect((polls[0]!.body as { updateFailure?: unknown }).updateFailure).toEqual(report);
    expect((polls[1]!.body as { updateFailure?: unknown }).updateFailure).toBeUndefined();
    expect(calls).toEqual([]);
    expect(h.sleeps).toEqual([]);
    expect(h.logs.some((l) => l.includes('offered again at the next start'))).toBe(true);
  });

  it('rotates the secret when asked and uses the new one right away', async () => {
    const next = `dev_${'n'.repeat(43)}`;
    const h = await harness(
      scriptedPolls([() => poll(null, { rotate: true }), () => poll()], (req) => (req.path === '/rotate' ? ok({ deviceSecret: next }) : defaultJobRoutes(req))),
    );
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 3);
    const polls = h.hub.requests.filter((r) => r.path === '/poll');
    expect(polls[0]!.auth).toBe(`Bearer ${IDS.agent}:${SECRET}`);
    expect(polls[1]!.auth).toBe(`Bearer ${IDS.agent}:${next}`);
    expect(h.logs.join('\n')).not.toContain(next);
  });

  it('stops as revoked on a 401', async () => {
    const h = await harness(() => err(401, 'FORBIDDEN', 'revoked'));
    expect(await h.done).toBe('revoked');
  });

  it('backs off with growing, jittered delays while the hub is unreachable', async () => {
    let n = 0;
    const h = await harness((req) => (req.path === '/poll' && n++ < 4 ? err(503, 'BUSY') : 'hang'));
    await waitFor(() => h.sleeps.length === 4);
    expect(h.sleeps.every((ms, i) => ms >= 500 * 2 ** i && ms <= 1000 * 2 ** i)).toBe(true);
    expect(backoffDelay(30, () => 1)).toBe(60_000);
    expect(backoffDelay(0, () => 0)).toBe(500);
  });

  it('returns promptly on shutdown while a poll is pending', async () => {
    const h = await harness(() => 'hang');
    await waitFor(() => h.hub.requests.length === 1);
    const t = Date.now();
    expect(await h.stop()).toBe('stopped');
    expect(Date.now() - t).toBeLessThan(500);
  });

  it('on shutdown during a read, kills it and reports a retryable interruption', async () => {
    const h = await harness(scriptedPolls([() => poll(readJob())], defaultJobRoutes), { answer: blockUntilAborted });
    await waitFor(() => h.spawn.calls.length === 1);
    const t = Date.now();
    await h.stop();
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(h.spawn.calls[0]!.opts.signal?.aborted).toBe(true);
    expect(h.results()[0]).toMatchObject({ status: 'failed', error: { code: 'INTERRUPTED', retryable: true } });
  });

  for (const [name, heartbeat] of [
    ['answers 409', () => err(409, 'LEASE_EXPIRED')],
    ['says cancel', () => lease(true)],
  ] as const) {
    it(`when a heartbeat ${name}, stops the child and polls again only after it has exited`, async () => {
      const events: string[] = [];
      let polls = 0;
      const h = await harness(
        (req) => {
          if (req.path === '/poll') {
            events.push('poll');
            return ++polls === 1 ? poll(readJob()) : 'hang';
          }
          return req.path.endsWith('/heartbeat') ? heartbeat() : defaultJobRoutes(req);
        },
        {
          // A child that takes a while to die after it is told to stop.
          answer: (call) =>
            blockUntilAborted(call).then(async (res) => {
              events.push('stop');
              await new Promise((r) => setTimeout(r, 150));
              events.push('exited');
              return res;
            }),
        },
      );
      await waitFor(() => polls === 2);
      expect(h.spawn.calls[0]!.opts.signal?.aborted).toBe(true);
      expect(events).toEqual(['poll', 'stop', 'exited', 'poll']);
    });
  }

  it('reports a result the hub rejects with 422 as a failure, keeping the rejection until the hub takes it', async () => {
    const journal = openJournal(':memory:');
    let rejected = false;
    let offline = true;
    const h = await harness(
      scriptedPolls([() => poll(readJob())], (req) => {
        if (!req.path.endsWith('/result')) return defaultJobRoutes(req);
        if (!rejected) {
          rejected = true;
          return err(422, 'BAD_INPUT', 'Output does not match read.feed');
        }
        return offline ? err(503, 'BUSY', 'draining') : ok({ ok: true });
      }),
      { journal: { ...journal, close: () => undefined }, deps: { pollWaitMs: 1 } },
    );
    await waitFor(() => h.results().length >= 2);
    expect(journal.list()).toEqual([
      expect.objectContaining({ state: 'finished', rejection: 'Output does not match read.feed', result: rejectedResult(IDS.lease, 'read.feed', 'Output does not match read.feed') }),
    ]);
    offline = false;
    await waitFor(() => journal.list().length === 0, 6_000);
    const [original, ...resent] = h.results();
    expect(original).toMatchObject({ status: 'succeeded' });
    expect(new Set(resent.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(resent[0]).toEqual({
      leaseToken: IDS.lease,
      status: 'failed',
      error: { code: 'BAD_INPUT', message: 'hub rejected result: Output does not match read.feed', retryable: false },
      observedUrl: null,
      artifacts: [],
    });
    expect(h.logs.some((l) => l.includes('rejected by the hub') && l.includes('Output does not match read.feed'))).toBe(true);
    expect(h.spawn.calls).toHaveLength(1);
    await h.stop();
    journal.close();
  });

  it('reports a rejected write result as unknown, never as failed', async () => {
    const journal = openJournal(':memory:');
    const posted: JobResult = { leaseToken: IDS.lease, status: 'succeeded', output: { commentUrl: null }, observedUrl: null, artifacts: [] };
    journal.finished({ id: IDS.job, attempt: 1, kind: 'write.comment', leaseToken: IDS.lease, idempotencyKey: IDS.key }, posted);
    let rejected = false;
    const h = await harness(
      scriptedPolls([], (req) => {
        if (!req.path.endsWith('/result')) return defaultJobRoutes(req);
        if (rejected) return ok({ ok: true });
        rejected = true;
        return err(422, 'BAD_INPUT', 'Output does not match write.comment');
      }),
      { journal: { ...journal, close: () => undefined } },
    );
    await waitFor(() => h.results().length === 2 && journal.list().length === 0);
    expect(h.results()[0]).toEqual(posted);
    expect(h.results()[1]).toEqual({
      leaseToken: IDS.lease,
      status: 'unknown',
      error: { code: 'WRITE_UNKNOWN', message: 'hub rejected result: Output does not match write.comment', retryable: false },
      observedUrl: null,
      artifacts: [],
    });
    await h.stop();
    journal.close();
  });

  it('drops a result after the hub also rejects the failure report', async () => {
    const journal = openJournal(':memory:');
    const h = await harness(
      scriptedPolls([() => poll(readJob()), () => poll()], (req) => (req.path.endsWith('/result') ? err(400, 'BAD_INPUT', 'An artifact does not belong to this job') : defaultJobRoutes(req))),
      { journal: { ...journal, close: () => undefined } },
    );
    await waitFor(() => h.hub.paths().filter((p) => p === 'POST /poll').length === 3);
    expect(h.results().map((r) => r.status)).toEqual(['succeeded', 'failed']);
    expect(journal.list()).toHaveLength(0);
    expect(h.logs.some((l) => l.includes('also rejected'))).toBe(true);
    await h.stop();
    journal.close();
  });

  it('resends a result through hub errors until a 2xx, and drops it on a 404', async () => {
    const journal = openJournal(':memory:');
    const replies = [err(500), err(502), ok({ ok: true })];
    const h = await harness(
      scriptedPolls([() => poll(readJob()), () => poll(readJob({ id: IDS.job2 }))], (req) => {
        if (!req.path.endsWith('/result')) return defaultJobRoutes(req);
        return req.path.includes(IDS.job2) ? err(404, 'NOT_FOUND') : (replies.shift() ?? err(500));
      }),
      { journal: { ...journal, close: () => undefined }, deps: { pollWaitMs: 1 } },
    );
    const sent = (id: string) => h.hub.paths().filter((p) => p === `POST /jobs/${id}/result`).length;
    await waitFor(() => replies.length === 0 && sent(IDS.job2) === 1 && journal.list().length === 0, 8_000);
    expect(sent(IDS.job)).toBe(3);
    expect(sent(IDS.job2)).toBe(1);
    expect(h.logs.some((l) => l.includes(IDS.job2) && l.includes('no longer knows the job'))).toBe(true);
    await h.stop();
    journal.close();
  });

  it('truncates the hub message in a rejection report to the contract limit', () => {
    const r = rejectedResult(IDS.lease, 'read.feed', 'x'.repeat(5_000));
    expect(r.status === 'failed' && r.error.message).toHaveLength(2_000);
  });
});
