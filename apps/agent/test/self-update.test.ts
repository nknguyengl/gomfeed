// Self-update against a release source served from 127.0.0.1, signed with a throwaway key.
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { canonicalJson, signDetached, verifyTree } from '../src/integrity.ts';
import { createSelfUpdater, type SelfUpdaterOptions } from '../src/self-update.ts';
import { archiveName, createArchive } from '../scripts/release-manifest.ts';
import { tempDir, testReleaseKey, writeSignedVersion } from './helpers.ts';

const PLATFORM = 'darwin-arm64';
const RUNNING = '1.0.0';
const signal = new AbortController().signal;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

interface Hit {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
}

/** Serves `files` (path -> bytes) and records every request. */
async function startServer(files: Map<string, Buffer>) {
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    hits.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers });
    const body = files.get(req.url ?? '');
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

interface ReleaseOptions {
  version?: string;
  /** Platform written into the signed manifest. */
  manifestPlatform?: string;
  /** Changes the tree after it was signed, before it is archived. */
  tamper?: (dir: string) => void;
  /** Changes the index entry after the real values were filled in. */
  entry?: (e: { archive: string; sha256: string; size: number }) => void;
  /** Signs the index with this key instead of the pinned one. */
  indexKey?: string;
}

async function setup() {
  const key = testReleaseKey();
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const files = new Map<string, Buffer>();
  const server = await startServer(files);
  const baseUrl = `${server.url}/r/`;
  const updatesDir = join(dir, 'updates');
  let n = 0;

  /** Builds, archives and publishes a release; returns the archive bytes. */
  const publish = (o: ReleaseOptions = {}): Buffer => {
    const version = o.version ?? '1.1.0';
    const src = writeSignedVersion(join(dir, `build-${n++}`), version, o.manifestPlatform ?? PLATFORM, key.pem);
    o.tamper?.(src);
    const archive = createArchive(src);
    const entry = { archive: `${version}/${archiveName(version, PLATFORM)}`, sha256: createHash('sha256').update(archive).digest('hex'), size: archive.length };
    o.entry?.(entry);
    const index = canonicalJson({ schema: 1, version, publishedAt: '2026-12-01T00:00:00.000Z', platforms: { [PLATFORM]: entry } });
    files.clear();
    files.set(`/r/${version}/${archiveName(version, PLATFORM)}`, archive);
    files.set('/r/index.json', index);
    files.set('/r/index.json.sig', signDetached(index, o.indexKey ?? key.pem));
    return archive;
  };

  let clock = Date.parse('2026-12-01T09:00:00.000Z');
  const logs: string[] = [];
  const updater = (over: Partial<SelfUpdaterOptions> = {}) =>
    createSelfUpdater({
      paths: { packaged: true, updatesDir },
      version: RUNNING,
      log: (m) => logs.push(m),
      platform: PLATFORM,
      keys: [key.pub],
      baseUrl,
      now: () => clock,
      ...over,
    });
  const advance = (ms: number) => (clock += ms);
  const staged = () => (existsSync(join(updatesDir, 'next')) ? readFileSync(join(updatesDir, 'next'), 'utf8') : null);
  const leftovers = () => (existsSync(updatesDir) ? readdirSync(updatesDir).filter((f) => f.startsWith('staging-')) : []);
  const downloads = () => server.hits.filter((h) => h.path.endsWith('.tar.gz')).length;
  return { key, dir, files, server, updatesDir, publish, updater, advance, logs, staged, leftovers, downloads };
}

describe('self-update', () => {
  it('downloads, verifies and stages a newer release, then reuses the verified download', async () => {
    const t = await setup();
    t.publish();
    const u = t.updater();
    expect(await u.check('1.1.0', signal)).toBe('staged');
    expect(t.staged()).toBe('1.1.0\n');
    expect(verifyTree(join(t.updatesDir, 'versions', '1.1.0'), { version: '1.1.0', platform: PLATFORM }, [t.key.pub]).files).toBe(3);
    expect(t.leftovers()).toEqual([]);
    expect(t.logs.some((m) => m.includes('1.1.0 is staged'))).toBe(true);

    // Another process (the next start) finds the tree already there and does not download again.
    expect(await t.updater().check('1.1.0', signal)).toBe('staged');
    expect(t.downloads()).toBe(1);
  });

  const refusals: [string, (t: Awaited<ReturnType<typeof setup>>) => void, RegExp][] = [
    ['an index signed by an unpinned key', (t) => t.publish({ indexKey: testReleaseKey().pem }), /signature does not verify/],
    ['an archive whose hash is not the signed one', (t) => t.publish({ entry: (e) => (e.sha256 = 'ab'.repeat(32)) }), /hash does not match/],
    ['an archive larger than the announced size', (t) => t.publish({ entry: (e) => (e.size -= 1) }), /larger than/],
    ['a tree with a changed file', (t) => t.publish({ tamper: (d) => appendFileSync(join(d, 'agent.mjs'), 'evil();\n') }), /HASH_MISMATCH|does not verify/],
    ['a tree with an extra file', (t) => t.publish({ tamper: (d) => writeFileSync(join(d, 'extra.js'), 'evil();\n') }), /does not verify/],
    ['a tree built for another platform', (t) => t.publish({ manifestPlatform: 'win32-x64' }), /does not verify/],
    ['an archive path that climbs out of the release URL', (t) => t.publish({ entry: (e) => (e.archive = '../1.1.0/x.tar.gz') }), /does not match its schema|unsafe archive path/],
  ];

  for (const [name, arrange, reason] of refusals) {
    it(`refuses ${name}, stages nothing and leaves no staging behind`, async () => {
      const t = await setup();
      arrange(t);
      expect(await t.updater().check('1.1.0', signal)).toBe('failed');
      expect(t.staged()).toBeNull();
      expect(existsSync(join(t.updatesDir, 'versions', '1.1.0'))).toBe(false);
      expect(t.leftovers()).toEqual([]);
      expect(t.logs.at(-1)).toMatch(reason);
    });
  }

  it('never goes back to an older or equal release, nor to one that failed here, nor to one still below the minimum', async () => {
    const t = await setup();
    t.publish({ version: '0.9.0' });
    expect(await t.updater().check('1.1.0', signal)).toBe('none');
    expect(t.logs.at(-1)).toMatch(/older than this agent 1\.0\.0; refusing to go back/);

    t.publish({ version: RUNNING });
    expect(await t.updater().check('1.1.0', signal)).toBe('none');

    t.publish({ version: '1.1.0' });
    mkdirSync(t.updatesDir, { recursive: true });
    writeFileSync(join(t.updatesDir, 'launcher-state.json'), JSON.stringify({ schema: 1, bad: ['1.1.0'], bootFailures: null, lastRollback: null }));
    expect(await t.updater().check('1.1.0', signal)).toBe('none');
    expect(t.logs.at(-1)).toMatch(/failed on this machine before/);

    writeFileSync(join(t.updatesDir, 'launcher-state.json'), JSON.stringify({ schema: 1, bad: [], bootFailures: null, lastRollback: null }));
    expect(await t.updater().check('1.2.0', signal)).toBe('none');
    expect(t.logs.at(-1)).toMatch(/still below the hub's minimum 1\.2\.0/);
    expect(t.downloads()).toBe(0);
    expect(t.staged()).toBeNull();
  });

  it('checkLatest stages the newest release without the hub\'s minimum or the hold times, and says why when there is none', async () => {
    const t = await setup();
    t.publish({ version: '1.1.0' });
    const u = t.updater();
    await expect(u.checkLatest(signal)).resolves.toEqual({ outcome: 'staged', version: '1.1.0', detail: '1.1.0 is staged' });
    expect(t.staged()).toBe('1.1.0\n');

    t.publish({ version: RUNNING });
    await expect(u.checkLatest(signal)).resolves.toMatchObject({ outcome: 'none', detail: expect.stringMatching(/no release newer than 1\.0\.0/) });

    t.publish({ version: '1.2.0', tamper: (d) => appendFileSync(join(d, 'agent.mjs'), 'evil();\n') });
    await expect(u.checkLatest(signal)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN', message: expect.stringMatching(/^update failed: /) });
    expect(t.leftovers()).toEqual([]);

    await expect(t.updater({ paths: { packaged: false, updatesDir: t.updatesDir } }).checkLatest(signal)).resolves.toMatchObject({ outcome: 'none', detail: expect.stringMatching(/from source/) });
    await expect(t.updater({ keys: [] }).checkLatest(signal)).resolves.toMatchObject({ outcome: 'none', detail: expect.stringMatching(/no release public key/) });
  });

  it('holds 5, 15, then 60 minutes after failures and an hour after finding nothing', async () => {
    const t = await setup();
    t.publish({ indexKey: testReleaseKey().pem });
    const u = t.updater();
    const indexHits = () => t.server.hits.filter((h) => h.path === '/r/index.json').length;
    expect(await u.check('1.1.0', signal)).toBe('failed');
    expect(await u.check('1.1.0', signal)).toBe('failed');
    expect(indexHits()).toBe(1);
    for (const [hold, hits] of [[5, 2], [15, 3], [60, 4], [60, 5]] as const) {
      t.advance(hold * 60_000 - 1);
      await u.check('1.1.0', signal);
      expect(indexHits(), `just before ${hold} min`).toBe(hits - 1);
      t.advance(1);
      expect(await u.check('1.1.0', signal)).toBe('failed');
      expect(indexHits(), `at ${hold} min`).toBe(hits);
    }

    t.publish({ version: RUNNING });
    t.advance(60 * 60_000);
    expect(await u.check('1.1.0', signal)).toBe('none');
    t.advance(59 * 60_000);
    expect(await u.check('1.1.0', signal)).toBe('none');
    expect(indexHits()).toBe(6);
    t.advance(60_000);
    await u.check('1.1.0', signal);
    expect(indexHits()).toBe(7);
  });

  it('stays off, and says why once, from source, without a pinned key or without a release URL', async () => {
    const t = await setup();
    t.publish();
    for (const over of [{ paths: { packaged: false, updatesDir: t.updatesDir } }, { keys: [] }, { baseUrl: null }] as Partial<SelfUpdaterOptions>[]) {
      const u = t.updater(over);
      expect(await u.check('1.1.0', signal)).toBe('none');
      expect(await u.check('1.1.0', signal)).toBe('none');
    }
    expect(t.logs).toEqual([
      'this agent runs from source; update it with git',
      'self-update is off: this build pins no release public key; install a newer version with the installer',
      'self-update is off: this build has no release URL; install a newer version with the installer',
    ]);
    expect(t.server.hits).toEqual([]);
  });

  it('cleans staging leftovers and versions no pointer names, once', async () => {
    const t = await setup();
    const versions = join(t.updatesDir, 'versions');
    for (const v of ['0.8.0', '0.9.0', RUNNING, '1.1.0', '1.2.0']) mkdirSync(join(versions, v), { recursive: true });
    mkdirSync(join(t.updatesDir, 'staging-1.1.0-abc'));
    writeFileSync(join(t.updatesDir, 'staging-1.1.0-abc.tar.gz'), 'partial');
    writeFileSync(join(t.updatesDir, 'current'), `${RUNNING}\n`);
    writeFileSync(join(t.updatesDir, 'previous'), '0.9.0\n');
    writeFileSync(join(t.updatesDir, 'next'), '1.1.0\n');
    const u = t.updater();
    await u.cleanup(signal);
    expect(readdirSync(versions).sort()).toEqual(['0.9.0', RUNNING, '1.1.0']);
    expect(t.leftovers()).toEqual([]);

    mkdirSync(join(versions, '0.7.0'));
    await u.cleanup(signal);
    expect(existsSync(join(versions, '0.7.0'))).toBe(true);

    // A source checkout has no update area to clean.
    await t.updater({ paths: { packaged: false, updatesDir: t.updatesDir } }).cleanup(signal);
    expect(existsSync(join(versions, '0.7.0'))).toBe(true);
    expect(t.server.hits).toEqual([]);
  });

  it('reports the last rollback until it is acknowledged, and acknowledges one the hub could not read', async () => {
    const t = await setup();
    const u = t.updater();
    expect(u.pendingRollbackReport()).toBeNull();
    mkdirSync(t.updatesDir, { recursive: true });
    const at = '2026-12-01T08:00:00.000Z';
    const state = (from: string) => writeFileSync(join(t.updatesDir, 'launcher-state.json'), JSON.stringify({ schema: 1, bad: [from], bootFailures: null, lastRollback: { from, to: RUNNING, reason: '  exited 65 at startup  ', at } }));
    state('1.1.0');
    expect(u.pendingRollbackReport()).toEqual({ version: '1.1.0', reason: 'exited 65 at startup', at });
    u.ackRollbackReport(at);
    expect(readFileSync(join(t.updatesDir, 'rollback-ack'), 'utf8')).toBe(`${at}\n`);
    expect(u.pendingRollbackReport()).toBeNull();

    writeFileSync(join(t.updatesDir, 'rollback-ack'), 'older\n');
    state('not a version');
    expect(u.pendingRollbackReport()).toBeNull();
    expect(readFileSync(join(t.updatesDir, 'rollback-ack'), 'utf8')).toBe(`${at}\n`);
    expect(t.logs.at(-1)).toMatch(/not reportable/);
  });
});
