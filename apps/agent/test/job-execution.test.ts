import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Job, type LeaseResponse } from '@gomfeed/contracts/agent';
import { AgentError, NotPostedError } from '../src/agent-error.ts';
import { HubError, createHubClient } from '../src/hub-client.ts';
import { executeJob, runReplies, runVerify, runWrite, type ReadReplies, type RepliesJob, type VerifyJob, type WriteJob, type WriteRunner } from '../src/job-execution.ts';
import { openJournal, type Journal } from '../src/journal.ts';
import { JobAbort } from '../src/lease.ts';
import { createCommandRunner } from '../src/command-runner.ts';
import { IDS, SECRET, envelope, err, fakeSpawn, lease, ok, repliesJob, startFakeHub, tempDir, verifyJob, writeJob } from './helpers.ts';

const job = Job.parse(writeJob()) as WriteJob;
const verify = Job.parse(verifyJob()) as VerifyJob;
const replies = Job.parse(repliesJob()) as RepliesJob;
const noVerify: WriteRunner['verify'] = async () => {
  throw new Error('verify not expected');
};
const granted = async (): Promise<LeaseResponse> => ({ leaseUntil: '2026-11-25T10:01:30.000Z', cancel: false });

/** A post that only ends when its signal aborts, after `exitMs` (a child that takes a moment to die). */
const untilStopped =
  (events: string[] = [], exitMs = 0): WriteRunner['post'] =>
  (_input, _profile, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () =>
          setTimeout(() => {
            events.push('exited');
            reject(new Error('stopped'));
          }, exitMs),
        { once: true },
      );
    });

function recorder(post: WriteRunner['post'], events: string[] = []) {
  const runner: WriteRunner = {
    post: (input, profile, signal) => {
      events.push('click');
      return post(input, profile, signal);
    },
    verify: noVerify,
  };
  return { events, runner };
}

describe('runWrite', () => {
  it('clicks only after start answered 2xx, and returns the comment URL', async () => {
    const { events, runner } = recorder(async () => ({ commentUrl: 'https://www.facebook.com/groups/1/posts/2?comment_id=3' }));
    const result = await runWrite(job, {
      startLease: async () => {
        events.push('start');
        return granted();
      },
      runner,
      signal: new AbortController().signal,
    });
    expect(events).toEqual(['start', 'click']);
    expect(result).toMatchObject({
      status: 'succeeded',
      output: { commentUrl: expect.stringContaining('comment_id=3') },
      observedUrl: 'https://www.facebook.com/groups/1/posts/2?comment_id=3',
    });
  });

  it('a refusal before the submit is failed with its own code and never retryable', async () => {
    for (const code of ['DUPLICATE', 'FORBIDDEN', 'NOT_FOUND', 'NEED_LOGIN'] as const) {
      const { runner } = recorder(async () => {
        throw new NotPostedError(code, `refused: ${code}`);
      });
      const result = await runWrite(job, { startLease: granted, runner, signal: new AbortController().signal });
      expect(result).toMatchObject({ status: 'failed', error: { code, retryable: false }, observedUrl: null });
    }
  });

  it('a plain AgentError from the write is still unknown: only NotPostedError proves nothing was sent', async () => {
    const { runner } = recorder(async () => {
      throw new AgentError('TIMEOUT', 'the command timed out');
    });
    const result = await runWrite(job, { startLease: granted, runner, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 'unknown', error: { code: 'WRITE_UNKNOWN', retryable: false } });
  });

  it('a lost start answer gives unknown without clicking', async () => {
    const { events, runner } = recorder(async () => ({ commentUrl: null }));
    const result = await runWrite(job, {
      startLease: async () => {
        throw new HubError(0, 'hub unreachable: socket hang up');
      },
      runner,
      signal: new AbortController().signal,
    });
    expect(events).toEqual([]);
    expect(result).toMatchObject({ status: 'unknown', error: { code: 'WRITE_UNKNOWN', retryable: false } });
  });

  it('a 409 on start is passed up so nothing is reported, and nothing is clicked', async () => {
    const { events, runner } = recorder(async () => ({ commentUrl: null }));
    await expect(
      runWrite(job, {
        startLease: async () => {
          throw new HubError(409, 'lease expired');
        },
        runner,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(events).toEqual([]);
  });

  it('a timeout gives unknown WRITE_UNKNOWN, never a retryable TIMEOUT', async () => {
    const { runner } = recorder(untilStopped()); // a write that only ends when stopped
    const result = await runWrite(job, { startLease: granted, runner, signal: new AbortController().signal, timeoutMs: 30 });
    expect(result.status).toBe('unknown');
    expect(result.status !== 'succeeded' && result.error).toMatchObject({ code: 'WRITE_UNKNOWN', retryable: false });
  });

  it('a write that fails after the click is unknown, not failed', async () => {
    const { runner } = recorder(async () => {
      throw new Error('selector not found');
    });
    const result = await runWrite(job, { startLease: granted, runner, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 'unknown', error: { code: 'WRITE_UNKNOWN' } });
  });

  it('output outside the contract is unknown', async () => {
    const { runner } = recorder(async () => ({ commentUrl: 'javascript:alert(1)' }));
    const result = await runWrite(job, { startLease: granted, runner, signal: new AbortController().signal });
    expect(result.status).toBe('unknown');
  });

  it('a cancel in the start answer stops before the click', async () => {
    const { events, runner } = recorder(async () => ({ commentUrl: null }));
    const result = await runWrite(job, { startLease: async () => ({ ...(await granted()), cancel: true }), runner, signal: new AbortController().signal });
    expect(events).toEqual([]);
    expect(result).toMatchObject({ status: 'failed', error: { code: 'INTERRUPTED', retryable: false } });
  });

  it('a lost lease during the write is passed up instead of reported', async () => {
    const controller = new AbortController();
    const { runner } = recorder(untilStopped());
    const pending = runWrite(job, { startLease: granted, runner, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort(new JobAbort('lease-lost'));
    await expect(pending).rejects.toBeInstanceOf(JobAbort);
  });

  it('a stopped write settles only after the runner has exited', async () => {
    const controller = new AbortController();
    const events: string[] = [];
    const { runner } = recorder(untilStopped(events, 60), events);
    const pending = runWrite(job, { startLease: granted, runner, signal: controller.signal }).catch((e: unknown) => {
      events.push('settled');
      throw e;
    });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort(new JobAbort('lease-lost'));
    await expect(pending).rejects.toBeInstanceOf(JobAbort);
    expect(events).toEqual(['click', 'exited', 'settled']);
  });

  it('a cancelled write waits for the runner to exit, then reports unknown', async () => {
    const controller = new AbortController();
    const events: string[] = [];
    const { runner } = recorder(untilStopped(events, 30), events);
    const pending = runWrite(job, { startLease: granted, runner, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort(new JobAbort('cancelled'));
    expect(await pending).toMatchObject({ status: 'unknown', error: { code: 'WRITE_UNKNOWN' } });
    expect(events).toEqual(['click', 'exited']);
  });
});

describe('write deduplication by idempotency key', () => {
  const cleanups: (() => unknown)[] = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
  });

  async function setup(startReply: ReturnType<typeof lease> = lease()) {
    const hub = await startFakeHub((req) => (req.path.endsWith('/start') || req.path.endsWith('/heartbeat') ? startReply : err(404, 'NOT_FOUND')));
    cleanups.push(() => hub.close());
    const journal = openJournal(':memory:');
    cleanups.push(() => journal.close());
    const client = createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }), timeoutMs: 2_000 });
    const clicks: string[] = [];
    const writeRunner: WriteRunner = {
      post: async () => {
        clicks.push('click');
        return { commentUrl: 'https://www.facebook.com/groups/1/posts/2?comment_id=9' };
      },
      verify: noVerify,
    };
    const run = (j: WriteJob) => {
      journal.received({ ...j, idempotencyKey: j.input.idempotencyKey });
      return executeJob(j, {
        client,
        journal,
        runner: createCommandRunner({ hostEntry: '/v/command-host.mjs', browsersDir: '/b', commandsEntry: '/v/browser-commands/index.js', spawn: fakeSpawn().spawn }),
        writeRunner,
        shutdown: new AbortController().signal,
        heartbeatMs: 1_000,
        log: () => undefined,
      });
    };
    return { hub, journal, clicks, run };
  }

  const first = Job.parse(writeJob()) as WriteJob;
  const reissued = Job.parse(writeJob({ id: IDS.job2, attempt: 3, leaseToken: '0e0e0e0e-0000-4000-8000-0000000000e2' })) as WriteJob;

  it('reports the stored outcome for a key that already succeeded under another job, without clicking', async () => {
    const { journal, clicks, run } = await setup();
    const done = await run(first);
    expect(done).toMatchObject({ status: 'succeeded' });
    journal.finished({ ...first, idempotencyKey: first.input.idempotencyKey }, done!);
    journal.ack(first.id, first.attempt); // the hub took it; the attempt row is gone

    const again = await run(reissued);
    expect(clicks).toEqual(['click']);
    expect(again).toEqual({ ...done, leaseToken: reissued.leaseToken });
    expect(journal.writeByKey(IDS.key)).toMatchObject({ jobId: first.id, attempt: 1, state: 'done' });
  });

  it('reports unknown for a key whose earlier attempt started but never finished', async () => {
    const { journal, clicks, run } = await setup();
    journal.received({ ...first, idempotencyKey: IDS.key });
    journal.started(first.id, first.attempt); // the agent died after start, maybe after the click

    const again = await run(reissued);
    expect(clicks).toEqual([]);
    expect(again).toMatchObject({ status: 'unknown', leaseToken: reissued.leaseToken, error: { code: 'WRITE_UNKNOWN', retryable: false } });
    expect(again?.status !== 'succeeded' && again?.error.message).toContain(first.id);
  });

  it('still performs a write whose earlier attempt never got past start', async () => {
    const { journal, clicks, run } = await setup();
    journal.received({ ...first, idempotencyKey: IDS.key }); // received, start never confirmed

    expect(await run(reissued)).toMatchObject({ status: 'succeeded' });
    expect(clicks).toEqual(['click']);
    expect(journal.writeByKey(IDS.key)).toMatchObject({ jobId: IDS.job2, attempt: 3, state: 'started' });
  });
});

describe('runVerify', () => {
  const runnerWith = (verifyImpl: WriteRunner['verify']): WriteRunner => ({
    post: async () => {
      throw new Error('a verify must never post');
    },
    verify: verifyImpl,
  });

  it('reports a found comment with its URL as the observed URL', async () => {
    const url = 'https://www.facebook.com/groups/1/posts/2?comment_id=7';
    const result = await runVerify(verify, { startLease: granted, runner: runnerWith(async () => ({ found: true, commentUrl: url })), signal: new AbortController().signal });
    expect(result).toEqual({ leaseToken: verify.leaseToken, status: 'succeeded', output: { found: true, commentUrl: url }, observedUrl: url, artifacts: [] });
  });

  it('reports a clean absence as succeeded with found: false', async () => {
    const result = await runVerify(verify, { startLease: granted, runner: runnerWith(async () => ({ found: false, commentUrl: null })), signal: new AbortController().signal });
    expect(result).toMatchObject({ status: 'succeeded', output: { found: false, commentUrl: null }, observedUrl: null });
  });

  it('a check that could not finish is failed and may be retried', async () => {
    const result = await runVerify(verify, {
      startLease: granted,
      runner: runnerWith(async () => {
        throw new AgentError('UPSTREAM_BROKEN', 'not every comment could be loaded');
      }),
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ status: 'failed', error: { code: 'UPSTREAM_BROKEN', retryable: true } });
    const odd = await runVerify(verify, { startLease: granted, runner: runnerWith(async () => ({ found: 'yes' })), signal: new AbortController().signal });
    expect(odd).toMatchObject({ status: 'failed', error: { code: 'UPSTREAM_BROKEN' } });
  });
});

describe('runReplies', () => {
  const REPLY = {
    nativeId: '501',
    author: 'Lan Tran',
    authorUrl: 'https://www.facebook.com/profile.php?id=100002',
    text: 'Cảm ơn bạn',
    url: 'https://www.facebook.com/groups/1/posts/2/?comment_id=7&reply_comment_id=501',
    publishedAt: null,
  };
  const run = (read: ReadReplies, startLease = granted) => runReplies(replies, { startLease, read, signal: new AbortController().signal });

  it('reports the replies as output, with no observed URL', async () => {
    const seen: unknown[] = [];
    const result = await run(async (input, profile) => {
      seen.push(input, profile);
      return { state: 'ok', complete: true, replies: [REPLY] };
    });
    expect(seen).toEqual([replies.input, replies.profile]);
    expect(result).toEqual({ leaseToken: replies.leaseToken, status: 'succeeded', output: { state: 'ok', complete: true, replies: [REPLY] }, observedUrl: null, artifacts: [] });
  });

  it('reads nothing before start was granted, and a cancel stops it', async () => {
    let reads = 0;
    const read: ReadReplies = async () => {
      reads++;
      return { state: 'ok', complete: true, replies: [] };
    };
    const lost = await run(read, async () => {
      throw new Error('socket hang up');
    });
    expect(lost).toMatchObject({ status: 'failed', error: { code: 'INTERRUPTED', retryable: true } });
    await expect(run(read, async () => ({ leaseUntil: '2026-11-25T10:01:30.000Z', cancel: true }))).rejects.toBeInstanceOf(JobAbort);
    expect(reads).toBe(0);
  });

  it('only a passing failure asks for a quick retry; an unreadable page or output off the contract waits for the next check', async () => {
    const slow = await run(async () => {
      throw new AgentError('TIMEOUT', 'the command timed out');
    });
    expect(slow).toMatchObject({ status: 'failed', error: { code: 'TIMEOUT', retryable: true } });
    const broken = await run(async () => {
      throw new AgentError('UPSTREAM_BROKEN', 'not every reply could be loaded');
    });
    expect(broken).toMatchObject({ status: 'failed', error: { code: 'UPSTREAM_BROKEN', retryable: false } });
    const thrown = await run(async () => {
      throw new Error('comment-replies returned no row');
    });
    expect(thrown).toMatchObject({ status: 'failed', error: { code: 'UPSTREAM_BROKEN', retryable: false } });
    const login = await run(async () => {
      throw new AgentError('NEED_LOGIN', 'log in again');
    });
    expect(login).toMatchObject({ status: 'failed', error: { code: 'NEED_LOGIN', retryable: false } });
    // `comment_missing` is only trusted from a complete read.
    for (const odd of [{ state: 'comment_missing', complete: false, replies: [] }, { state: 'ok', complete: true, replies: [{ ...REPLY, author: '' }] }, null]) {
      expect(await run(async () => odd)).toMatchObject({ status: 'failed', error: { code: 'UPSTREAM_BROKEN', retryable: false } });
    }
  });

  it('runs without a write runner, through the plugin by default, and makes no screenshot folder', async () => {
    const cleanups: (() => unknown)[] = [];
    try {
      const hub = await startFakeHub((req) => (req.path.endsWith('/start') || req.path.endsWith('/heartbeat') ? lease() : err(404, 'NOT_FOUND')));
      cleanups.push(() => hub.close());
      const journal = openJournal(':memory:');
      cleanups.push(() => journal.close());
      const tmp = tempDir();
      cleanups.push(tmp.cleanup);
      const fake = fakeSpawn(() => envelope([{ state: 'ok', complete: true, replies: [REPLY] }]));
      journal.received({ ...replies, idempotencyKey: null });
      const result = await executeJob(replies, {
        client: createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }), timeoutMs: 2_000 }),
        journal,
        runner: createCommandRunner({ hostEntry: '/v/command-host.mjs', browsersDir: '/b', commandsEntry: '/v/browser-commands/index.js', spawn: fake.spawn }),
        shutdown: new AbortController().signal,
        heartbeatMs: 1_000,
        shotsDir: tmp.dir,
        log: () => undefined,
      });
      expect(result).toMatchObject({ status: 'succeeded', output: { state: 'ok', complete: true, replies: [REPLY] }, artifacts: [] });
      expect(fake.calls.map((c) => c.args.slice(2, 4))).toEqual([['facebook', 'comment-replies']]);
      expect(readdirSync(tmp.dir)).toEqual([]);
    } finally {
      for (const c of cleanups.reverse()) await c();
    }
  });
});

describe('screenshots of writes', () => {
  const cleanups: (() => unknown)[] = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
  });

  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const ARTIFACT = (n: number) => `0b0b0b0b-0000-4000-8000-00000000000${n}`;

  it('gives the command a fresh private folder, uploads what it left there, attaches the ids, then removes the folder', async () => {
    let n = 0;
    const hub = await startFakeHub((req) => {
      if (req.path === '/artifacts/presign') return ok({ artifactId: ARTIFACT(++n), method: 'PUT', url: `/upload/${n}`, headers: {} });
      if (req.path.startsWith('/upload/')) return ok();
      return req.path.endsWith('/start') || req.path.endsWith('/heartbeat') ? lease() : err(404, 'NOT_FOUND');
    });
    cleanups.push(() => hub.close());
    const journal = openJournal(':memory:');
    cleanups.push(() => journal.close());
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    let seenDir: string | undefined;
    const writeRunner: WriteRunner = {
      post: async (_input, _profile, _signal, ctx) => {
        seenDir = ctx?.jobDir;
        // Windows has no POSIX mode bits to check.
        if (process.platform !== 'win32') expect(statSync(seenDir!).mode & 0o777).toBe(0o700);
        expect(readdirSync(seenDir!)).toEqual([]);
        writeFileSync(join(seenDir!, 'after.png'), PNG);
        writeFileSync(join(seenDir!, 'before.png'), PNG);
        writeFileSync(join(seenDir!, 'notes.txt'), 'not evidence');
        return { commentUrl: null };
      },
      verify: noVerify,
    };
    journal.received({ ...job, idempotencyKey: job.input.idempotencyKey });
    // Left by an earlier run of the same attempt (a crash): it must never reach this run.
    mkdirSync(join(tmp.dir, `${job.id}-${job.attempt}`), { recursive: true });
    writeFileSync(join(tmp.dir, `${job.id}-${job.attempt}`, `armed-${job.input.idempotencyKey}`), '');
    const result = await executeJob(job, {
      client: createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }), timeoutMs: 2_000 }),
      journal,
      runner: createCommandRunner({ hostEntry: '/v/command-host.mjs', browsersDir: '/b', commandsEntry: '/v/browser-commands/index.js', spawn: fakeSpawn().spawn }),
      writeRunner,
      shutdown: new AbortController().signal,
      heartbeatMs: 1_000,
      shotsDir: tmp.dir,
      log: () => undefined,
    });
    expect(seenDir).toBe(join(tmp.dir, `${job.id}-${job.attempt}`));
    expect(result).toMatchObject({ status: 'succeeded', artifacts: [ARTIFACT(1), ARTIFACT(2)] });
    expect(hub.requests.filter((r) => r.path === '/artifacts/presign').map((r) => r.body)).toEqual([
      { jobId: job.id, leaseToken: job.leaseToken, contentType: 'image/png', size: PNG.byteLength },
      { jobId: job.id, leaseToken: job.leaseToken, contentType: 'image/png', size: PNG.byteLength },
    ]);
    expect(existsSync(seenDir!)).toBe(false);
  });
});
