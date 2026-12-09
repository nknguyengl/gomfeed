import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JobId } from '@gomfeed/contracts/agent';
import { uploadArtifact, validateArtifact } from '../src/artifacts.ts';
import { HubUrl, loadConfig, saveConfig, setWrites } from '../src/config.ts';
import { createHubClient, isTransient } from '../src/hub-client.ts';
import { acquireLock, lockHolder } from '../src/instance-lock.ts';
import { startHeartbeat, JobAbort } from '../src/lease.ts';
import { dataDirFor, resolvePaths } from '../src/paths.ts';
import { AGENT_VERSION, compareVersions, isBelow } from '../src/version.ts';
import { IDS, SECRET, err, lease, ok, startFakeHub, tempDir, waitFor } from './helpers.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

describe('paths', () => {
  it('uses the per-OS data dir, overridable by GOMFEED_AGENT_HOME', () => {
    expect(dataDirFor({ env: {}, platform: 'darwin', home: '/Users/me' })).toBe('/Users/me/Library/Application Support/gomfeed-agent');
    expect(dataDirFor({ env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, platform: 'win32', home: 'C:\\Users\\me' })).toBe('C:\\Users\\me\\AppData\\Roaming\\gomfeed-agent');
    expect(dataDirFor({ env: { XDG_DATA_HOME: '/xdg' }, platform: 'linux', home: '/home/me' })).toBe('/xdg/gomfeed-agent');
    expect(dataDirFor({ env: {}, platform: 'linux', home: '/home/me' })).toBe('/home/me/.local/share/gomfeed-agent');
    expect(dataDirFor({ env: { GOMFEED_AGENT_HOME: '/custom' }, platform: 'darwin', home: '/Users/me' })).toBe('/custom');
  });

  it('keeps the Chrome profiles in the per-user local dir, never in the install root or the user home', () => {
    const src = resolvePaths({ env: { GOMFEED_AGENT_HOME: '/data' }, platform: 'darwin', home: '/Users/me', moduleDir: '/repo/apps/agent/src' });
    expect(src).toMatchObject({ packaged: false, installDir: '/data', versionDir: null, launcher: null, browsersDir: '/data/browsers' });
    expect(src.commandHostEntry).toBe('/repo/apps/agent/src/browser/command-host.ts');

    const win = resolvePaths({ env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', LOCALAPPDATA: 'D:\\Local', AGENT_INSTALL_ROOT: 'C:\\Program Files\\GomfeedAgent' }, platform: 'win32', home: 'C:\\Users\\me', moduleDir: 'C:\\Program Files\\GomfeedAgent\\versions\\1.0.0' });
    expect(win).toMatchObject({
      dataDir: 'C:\\Users\\me\\AppData\\Roaming\\gomfeed-agent',
      localDir: 'D:\\Local\\gomfeed-agent',
      updatesDir: 'D:\\Local\\gomfeed-agent\\updates',
      browsersDir: 'D:\\Local\\gomfeed-agent\\browsers',
      installDir: 'C:\\Program Files\\GomfeedAgent',
      launcher: 'C:\\Program Files\\GomfeedAgent\\launcher.exe',
    });
  });

  it('a version downloaded into the update area still finds the launcher through AGENT_INSTALL_ROOT', () => {
    const env = { GOMFEED_AGENT_HOME: '/Users/me/data', AGENT_INSTALL_ROOT: '/Library/Application Support/gomfeed-agent' };
    const fromUpdates = resolvePaths({ env, platform: 'darwin', home: '/Users/me', moduleDir: '/Users/me/data/updates/versions/1.3.0' });
    expect(fromUpdates).toMatchObject({
      packaged: true,
      versionDir: '/Users/me/data/updates/versions/1.3.0',
      installDir: '/Library/Application Support/gomfeed-agent',
      launcher: '/Library/Application Support/gomfeed-agent/launcher',
      commandHostEntry: '/Users/me/data/updates/versions/1.3.0/command-host.mjs',
      browsersDir: '/Users/me/data/browsers',
      drainRequestFile: '/Users/me/data/drain-request',
    });
    // Started without the launcher: the root is the directory above versions/.
    const bare = resolvePaths({ env: { GOMFEED_AGENT_HOME: '/data' }, platform: 'darwin', home: '/Users/me', moduleDir: '/opt/agent/versions/1.0.0' });
    expect(bare).toMatchObject({ installDir: '/opt/agent', launcher: '/opt/agent/launcher', browsersDir: '/data/browsers' });
  });
});

describe('version', () => {
  it('compares semver with pre-releases and fails closed on garbage', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.10')).toBeLessThan(0);
    expect(isBelow('0.1.0', '0.2.0')).toBe(true);
    expect(isBelow('0.2.0', '0.1.0')).toBe(false);
    expect(isBelow('0.1.0', 'garbage')).toBe(true);
    expect(AGENT_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('hub URL', () => {
  it('allows https anywhere and http only on loopback, origin only', () => {
    expect(HubUrl.parse('https://hub.example.com/')).toBe('https://hub.example.com');
    expect(HubUrl.parse('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    for (const bad of ['http://hub.example.com', 'https://u:p@hub.example.com', 'https://hub.example.com/x', 'ftp://x']) {
      expect(HubUrl.safeParse(bad).success).toBe(false);
    }
  });
});

describe('posting switch in the config', () => {
  const base = { hubUrl: 'https://hub.example.com', agentId: IDS.agent, workspaceId: IDS.workspace, profiles: ['Work 1'] };

  it('reads a config written before the switch existed as posting off', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify(base));
    expect(loadConfig(file).writes).toBe(false);
  });

  it('turns posting on and off, keeping the rest of the config', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'config.json');
    saveConfig(file, base);
    expect(setWrites(file, true)).toMatchObject({ ...base, writes: true });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...base, writes: true });
    expect(loadConfig(file).writes).toBe(true);
    setWrites(file, false);
    expect(loadConfig(file)).toEqual({ ...base, writes: false });
  });

  it('refuses a switch value that is not a boolean', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ ...base, writes: 'yes' }));
    expect(() => loadConfig(file)).toThrow(/invalid/);
  });
});

describe('hub client', () => {
  it('parses responses with the contract and classifies failures', async () => {
    let reply = ok({ job: null, minVersion: '0.1.0', rotate: false, extra: 1 });
    const hub = await startFakeHub(() => reply);
    cleanups.push(() => hub.close());
    const client = createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }), timeoutMs: 1_000 });
    await expect(client.poll({ version: '0.1.0', waitMs: 1, writes: false })).rejects.toMatchObject({ protocol: true });
    reply = err(503, 'BUSY', 'draining');
    const e = await client.poll({ version: '0.1.0', waitMs: 1, writes: false }).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 503, code: 'BUSY' });
    expect(isTransient(e)).toBe(true);
    expect((e as Error).message).not.toContain(SECRET);
    await hub.close();
    const down = await client.poll({ version: '0.1.0', waitMs: 1, writes: false }).catch((x: unknown) => x);
    expect(down).toMatchObject({ status: 0 });
  });

  it('an aborted poll rejects with the abort reason, not as a hub error', async () => {
    const hub = await startFakeHub(() => 'hang');
    cleanups.push(() => hub.close());
    const client = createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }) });
    const c = new AbortController();
    const pending = client.poll({ version: '0.1.0', waitMs: 25_000, writes: false }, c.signal);
    await waitFor(() => hub.requests.length === 1);
    c.abort(new Error('bye'));
    await expect(pending).rejects.toThrow('bye');
  });
});

describe('artifacts', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

  it('checks type, size and content', () => {
    expect(() => validateArtifact('image/png', png)).not.toThrow();
    expect(() => validateArtifact('image/png', new Uint8Array([1, 2, 3]))).toThrow();
    expect(() => validateArtifact('text/html', png)).toThrow();
    expect(() => validateArtifact('application/json', new TextEncoder().encode('{"a":1}'))).not.toThrow();
    expect(() => validateArtifact('application/json', new TextEncoder().encode('{nope'))).toThrow();
    expect(() => validateArtifact('image/png', new Uint8Array(0))).toThrow();
    expect(() => validateArtifact('image/png', new Uint8Array(5 * 1024 * 1024 + 1))).toThrow();
  });

  it('presigns then PUTs the bytes, with the bearer only on the hub origin', async () => {
    const hub = await startFakeHub((req) =>
      req.path === '/artifacts/presign'
        ? ok({ artifactId: IDS.key, method: 'PUT', url: `/agent/v1/artifacts/${IDS.key}`, headers: { 'content-type': 'image/png' } })
        : ok(),
    );
    cleanups.push(() => hub.close());
    const client = createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }) });
    const id = await uploadArtifact(client, { jobId: JobId.parse(IDS.job), leaseToken: IDS.lease, contentType: 'image/png', body: png });
    expect(id).toBe(IDS.key);
    expect(hub.paths()).toEqual(['POST /artifacts/presign', `PUT /artifacts/${IDS.key}`]);
    expect(hub.requests[0]!.body).toEqual({ jobId: IDS.job, leaseToken: IDS.lease, contentType: 'image/png', size: png.byteLength });
  });
});

describe('heartbeat', () => {
  it('aborts with cancelled, lease-lost or revoked, and keeps beating through other errors', async () => {
    const answers = [err(500), lease(true)];
    const hub = await startFakeHub(() => answers.shift() ?? lease());
    cleanups.push(() => hub.close());
    const client = createHubClient({ hubUrl: hub.url, credentials: () => ({ agentId: IDS.agent, deviceSecret: SECRET }) });
    const controller = new AbortController();
    const hb = startHeartbeat({ client, jobId: IDS.job, leaseToken: IDS.lease, controller, intervalMs: 10 });
    await waitFor(() => controller.signal.aborted);
    hb.stop();
    expect(controller.signal.reason).toBeInstanceOf(JobAbort);
    expect((controller.signal.reason as JobAbort).reason).toBe('cancelled');

    for (const [status, reason] of [
      [409, 'lease-lost'],
      [401, 'revoked'],
    ] as const) {
      hub.setHandler(() => err(status));
      const c = new AbortController();
      const h = startHeartbeat({ client, jobId: IDS.job, leaseToken: IDS.lease, controller: c, intervalMs: 10 });
      await waitFor(() => c.signal.aborted);
      h.stop();
      expect((c.signal.reason as JobAbort).reason).toBe(reason);
    }
  });
});

describe('instance lock', () => {
  it('refuses a second holder and takes over a stale lock', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const file = join(dir, 'agent.lock');
    writeFileSync(file, '999999');
    expect(lockHolder(file, () => true)).toBe(999999);
    expect(() => acquireLock(file, () => true)).toThrow(/already running \(pid 999999\)/);
    const release = acquireLock(file, () => false); // pid 999999 is gone: take over
    expect(readFileSync(file, 'utf8')).toBe(String(process.pid));
    release();
    expect(existsSync(file)).toBe(false);
    expect(lockHolder(file)).toBeNull();
  });
});
