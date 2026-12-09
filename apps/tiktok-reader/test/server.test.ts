import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { procBrowsers } from '../src/browsers.ts';
import { createReader, ERRORS, fileDayCounter, processRunRead, type ReaderOptions, type ReadResult } from '../src/server.ts';

const servers: import('node:http').Server[] = [];
after(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

async function start(overrides: Partial<ReaderOptions>): Promise<(q: string) => Promise<{ status: number; body: Record<string, unknown> }>> {
  const server = createReader({
    runRead: async () => ({ ok: true, items: [], warnings: [] }),
    days: { take: () => true },
    hasCookie: () => true,
    log: () => {},
    ...overrides,
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return async (pathAndQuery) => {
    const res = await fetch(`http://127.0.0.1:${port}${pathAndQuery}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
}

const ok = (n: number): ReadResult => ({
  ok: true,
  items: Array.from({ length: n }, (_, i) => ({ id: String(i), videoId: '1', videoAuthor: 'a', videoDesc: 'd', author: 'u', authorName: 'U', text: 't', createdAt: new Date(0).toISOString() })),
  warnings: [],
});

describe('reader server', () => {
  it('answers 200 with the items and warnings', async () => {
    const get = await start({ runRead: async () => ok(2) });
    const res = await get('/search?q=ph%E1%BB%A5%20ki%E1%BB%87n');
    assert.equal(res.status, 200);
    assert.equal((res.body.items as unknown[]).length, 2);
    assert.deepEqual(res.body.warnings, []);
  });

  it('maps every code to its status and fixed message', async () => {
    for (const code of ['NEED_LOGIN', 'EMPTY', 'UPSTREAM', 'TIMEOUT'] as const) {
      const get = await start({ runRead: async () => ({ ok: false, code }) });
      const res = await get('/search?q=x');
      assert.equal(res.status, ERRORS[code].status);
      assert.deepEqual(res.body, { code, message: ERRORS[code].message });
    }
  });

  it('answers UPSTREAM with the fixed message when the read throws, never the thrown text', async () => {
    const get = await start({
      runRead: async () => {
        throw new Error('sessionid=secret-value-123 at Firefox');
      },
    });
    const res = await get('/search?q=x');
    assert.deepEqual(res.body, { code: 'UPSTREAM', message: ERRORS.UPSTREAM.message });
  });

  it('refuses a bad keyword with 400', async () => {
    const get = await start({});
    for (const q of ['', '?q=', `?q=${'a'.repeat(101)}`]) assert.equal((await get(`/search${q}`)).status, 400);
  });

  it('answers NEED_LOGIN without a cookie file, without reading or counting', async () => {
    let reads = 0;
    let taken = 0;
    const get = await start({ hasCookie: () => false, runRead: async () => (reads++, ok(1)), days: { take: () => (taken++, true) } });
    const res = await get('/search?q=x');
    assert.equal(res.status, 401);
    assert.equal(reads + taken, 0);
  });

  it('serves one read at a time: the second gets 429 BUSY', async () => {
    const get = await start({ runRead: async () => (await sleep(150), ok(1)) });
    const [a, b] = await Promise.all([get('/search?q=a'), sleep(30).then(() => get('/search?q=b'))]);
    assert.deepEqual([a.status, b.status].sort(), [200, 429]);
    assert.equal((a.status === 429 ? a : b).body.code, 'BUSY');
  });

  it('answers DAILY_LIMIT once the day is used up', async () => {
    const get = await start({ days: { take: () => false } });
    const res = await get('/search?q=x');
    assert.equal(res.status, 429);
    assert.equal(res.body.code, 'DAILY_LIMIT');
  });

  it('times out a read that never answers, and the next read runs', async () => {
    let calls = 0;
    const get = await start({
      deadlineMs: 200,
      runRead: () => (++calls === 1 ? new Promise<ReadResult>(() => {}) : Promise.resolve(ok(1))),
    });
    const first = await get('/search?q=a');
    assert.equal(first.status, 504);
    assert.equal(first.body.code, 'TIMEOUT');
    assert.equal((await get('/search?q=b')).status, 200);
  });

  it('sweeps browsers before and after every read, and stays healthy when they are gone', async () => {
    const calls: string[] = [];
    const get = await start({ browsers: { list: () => [], sweep: () => calls.push('sweep') }, runRead: async () => (calls.push('read'), ok(1)) });
    assert.equal((await get('/search?q=a')).status, 200);
    assert.deepEqual(calls, ['sweep', 'read', 'sweep']);
    assert.equal((await get('/health')).status, 200);
  });

  it('restarts when a browser survives the sweep after a timed-out read, and fails /health meanwhile', async () => {
    let stuck = 0;
    const get = await start({
      deadlineMs: 100,
      browsers: { list: () => [4242], sweep: () => {} },
      onStuck: () => stuck++,
      runRead: () => new Promise<ReadResult>(() => {}),
    });
    assert.equal((await get('/search?q=a')).status, 504);
    assert.equal(stuck, 1);
    const health = await get('/health');
    assert.equal(health.status, 503);
    assert.deepEqual(health.body, { ok: false, busy: false });
  });
});

describe('fileDayCounter', () => {
  it('counts reads per Vietnamese day and stops at the ceiling', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reader-')), 'days.json');
    const days = fileDayCounter(file, 2);
    const evening = new Date('2026-12-08T16:30:00Z'); // 23:30 in Vietnam
    assert.equal(days.take(evening), true);
    assert.equal(days.take(evening), true);
    assert.equal(days.take(evening), false);
    // 00:30 in Vietnam: a new day, though still 12-08 in UTC.
    assert.equal(days.take(new Date('2026-12-08T17:30:00Z')), true);
  });

  it('starts the day again from an unreadable file, and leaves no temporary file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-'));
    const file = path.join(dir, 'days.json');
    fs.writeFileSync(file, '{"day":');
    assert.equal(fileDayCounter(file, 1).take(new Date('2026-12-08T03:00:00Z')), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { day: '2026-12-08', reads: 1 });
    assert.deepEqual(fs.readdirSync(dir), ['days.json']);
  });
});

describe('procBrowsers', () => {
  const fakeProc = (programs: Record<string, string>): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-'));
    for (const [pid, cmdline] of Object.entries(programs)) {
      fs.mkdirSync(path.join(dir, pid));
      fs.writeFileSync(path.join(dir, pid, 'cmdline'), cmdline);
    }
    fs.mkdirSync(path.join(dir, 'self'));
    return dir;
  };

  it('lists Camoufox and Firefox processes by program name only, never pid 1, and kills each on sweep', () => {
    const dir = fakeProc({
      '1': '/sbin/tini\0--\0firefox',
      '20': '/usr/local/bin/node\0src/read-run.ts\0firefox camoufox',
      '31': '/opt/camoufox/camoufox-bin\0-profile\0/profile/data',
      '32': '/opt/camoufox/camoufox-bin\0-contentproc\0tab',
      '40': 'firefox\0',
    });
    const killed: number[] = [];
    const browsers = procBrowsers(dir, (pid) => void killed.push(pid));
    assert.deepEqual(browsers.list().sort((a, b) => a - b), [31, 32, 40]);
    browsers.sweep();
    assert.deepEqual(killed.sort((a, b) => a - b), [31, 32, 40]);
  });

  it('lists nothing where there is no /proc', () => {
    assert.deepEqual(procBrowsers(path.join(os.tmpdir(), 'no-such-proc')).list(), []);
  });
});

describe('processRunRead', () => {
  it('kills the whole process group at the deadline and answers TIMEOUT', async () => {
    const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reader-')), 'pid');
    const run = processRunRead(() => {}, new URL('./fixtures/hung-read.mjs', import.meta.url).pathname);
    const started = Date.now();
    const result = await run(pidFile, Date.now() + 1500);
    assert.deepEqual(result, { ok: false, code: 'TIMEOUT' });
    assert.ok(Date.now() - started < 3000);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await sleep(200);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  });
});
