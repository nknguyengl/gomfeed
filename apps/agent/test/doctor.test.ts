import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { profileDir } from '../src/browser/chrome.ts';
import { AgentConfig, saveConfig, saveDeviceSecret } from '../src/config.ts';
import { doctorReport, loggedInNetworks, profileLogins, runDoctor, type DoctorDeps } from '../src/doctor.ts';
import { resolvePaths } from '../src/paths.ts';
import { IDS, PROFILE, SECRET, err, ok, startFakeHub, tempDir, testPaths, testReleaseKey, writeSignedVersion, type HubHandler } from './helpers.ts';

const whoami = (over: Record<string, string> = {}) => ok({ agentId: IDS.agent, workspaceId: IDS.workspace, minVersion: '0.1.0', ...over });

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup(hubHandler: HubHandler) {
  const hub = await startFakeHub(hubHandler);
  cleanups.push(() => hub.close());
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const paths = testPaths(dir);
  saveConfig(paths.configFile, AgentConfig.parse({ hubUrl: hub.url, agentId: IDS.agent, workspaceId: IDS.workspace, profiles: [PROFILE, 'Spare', 'Closed'] }));
  saveDeviceSecret(paths.credentialsFile, SECRET);
  return { hub, paths };
}

/** A stand-in for a Chrome window open on `userDataDir`: its port file and `/json/version`. */
async function openWindow(userDataDir: string, pages?: string[]): Promise<string> {
  const server: Server = createServer((req, res) => {
    const list = req.url === '/json/list' && pages;
    res.writeHead(req.url === '/json/version' || list ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(list ? pages.map((type) => ({ type })) : { webSocketDebuggerUrl: `ws://127.0.0.1/devtools/browser/abc` }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => server.close(r)));
  const port = (server.address() as AddressInfo).port;
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(join(userDataDir, 'DevToolsActivePort'), `${port}\n/devtools/browser/abc\n`);
  return `http://127.0.0.1:${port}`;
}

const chrome = { chromePath: () => '/chrome', chromeVersion: () => 'Google Chrome 158.0.1' } satisfies Partial<DoctorDeps>;
const byName = (checks: { name: string; status: string }[]) => Object.fromEntries(checks.map((c) => [c.name, c.status]));

describe('doctor', () => {
  it('checks the hub, credentials, Chrome, and each profile\'s directory and login', async () => {
    const { hub, paths } = await setup((req) => (req.path === '/whoami' ? whoami() : ok()));
    const endpoint = await openWindow(profileDir(paths.browsersDir, PROFILE));
    mkdirSync(profileDir(paths.browsersDir, 'Closed'), { recursive: true });
    const attached: string[] = [];
    const checks = await runDoctor({
      paths,
      version: '0.1.0',
      ...chrome,
      windowCookies: async (url) => {
        attached.push(url);
        return [
          { name: 'c_user', domain: '.facebook.com' },
          { name: 'auth_token', domain: '.x.com' },
          { name: 'sessionid', domain: '.example.com' },
        ];
      },
    });
    expect(byName(checks)).toEqual({
      install: 'ok',
      config: 'ok',
      writes: 'ok',
      hub: 'ok',
      credentials: 'ok',
      chrome: 'ok',
      [`profile ${PROFILE}`]: 'ok',
      [`profile ${PROFILE} login`]: 'ok',
      'profile Spare': 'warn',
      'profile Closed': 'ok',
      'profile Closed login': 'ok',
    });
    const detail = (name: string) => checks.find((c) => c.name === name)?.detail;
    expect(detail('chrome')).toBe('Google Chrome 158.0.1 (/chrome)');
    expect(detail(`profile ${PROFILE} login`)).toBe('logged in to Facebook, X');
    expect(detail('profile Spare')).toContain('gomfeed profile open Spare');
    expect(detail('profile Closed login')).toMatch(/^unknown while its window is closed/);
    // Only the open window is attached to; a closed profile is never started.
    expect(attached).toEqual([endpoint]);
    expect(detail('writes')).toMatch(/^off:/);
    expect(detail('install')).toMatch(/running from source/);
    // whoami has no side effects: the doctor never polls, so it cannot lease a job.
    expect(hub.requests.some((r) => r.path === '/poll')).toBe(false);
  });

  it('reports a Chrome left running with every window closed as closed, without reading its cookies', async () => {
    const { paths } = await setup((req) => (req.path === '/whoami' ? whoami() : ok()));
    await openWindow(profileDir(paths.browsersDir, PROFILE), ['service_worker']);
    let read = false;
    const checks = await runDoctor({
      paths,
      version: '0.1.0',
      ...chrome,
      windowCookies: async () => {
        read = true;
        return [];
      },
    });
    expect(checks.find((c) => c.name === `profile ${PROFILE} login`)).toMatchObject({ status: 'ok', detail: expect.stringMatching(/^unknown while its window is closed/) });
    expect(read).toBe(false);
  });

  it('fails without Chrome, and warns for an open window logged in nowhere or one it cannot read', async () => {
    const { paths } = await setup((req) => (req.path === '/whoami' ? whoami() : ok()));
    await openWindow(profileDir(paths.browsersDir, PROFILE));
    const none = await runDoctor({ paths, version: '0.1.0', chromePath: () => null, windowCookies: async () => [{ name: 'c_user', domain: 'evilfacebook.com' }] });
    expect(none.find((c) => c.name === 'chrome')).toMatchObject({ status: 'fail', detail: expect.stringContaining('not installed') });
    expect(none.find((c) => c.name === `profile ${PROFILE} login`)).toMatchObject({ status: 'warn', detail: expect.stringContaining('not logged in') });
    const broken = await runDoctor({ paths, version: '0.1.0', ...chrome, windowCookies: async () => Promise.reject(new Error('socket hang up')) });
    expect(broken.find((c) => c.name === `profile ${PROFILE} login`)).toMatchObject({ status: 'warn', detail: expect.stringContaining('socket hang up') });
  });

  it('reports each profile\'s login state beside the checks, and the light poll reads only open windows', async () => {
    const { hub, paths } = await setup((req) => (req.path === '/whoami' ? whoami() : ok()));
    await openWindow(profileDir(paths.browsersDir, PROFILE));
    mkdirSync(profileDir(paths.browsersDir, 'Closed'), { recursive: true });
    const windowCookies = async () => [{ name: 'reddit_session', domain: '.reddit.com' }];
    const report = await doctorReport({ paths, version: '0.1.0', ...chrome, windowCookies });
    expect(report.profiles.map(({ name, windowOpen, networks }) => ({ name, windowOpen, networks }))).toEqual([
      { name: PROFILE, windowOpen: true, networks: ['Reddit'] },
      { name: 'Spare', windowOpen: false, networks: null },
      { name: 'Closed', windowOpen: false, networks: null },
    ]);
    const before = hub.requests.length;
    expect(await profileLogins({ paths, windowCookies }, [PROFILE, 'Closed'])).toEqual([
      { name: PROFILE, windowOpen: true, networks: ['Reddit'] },
      { name: 'Closed', windowOpen: false, networks: null },
    ]);
    // An open window it cannot read is unknown too, with the reason kept.
    expect(await profileLogins({ paths, windowCookies: async () => Promise.reject(new Error('socket hang up')) }, [PROFILE])).toEqual([
      { name: PROFILE, windowOpen: true, networks: null, readError: 'socket hang up' },
    ]);
    expect(hub.requests.length).toBe(before);
  });

  it('says when a job is using a profile', async () => {
    const { paths } = await setup((req) => (req.path === '/whoami' ? whoami() : ok()));
    mkdirSync(profileDir(paths.browsersDir, PROFILE), { recursive: true });
    writeFileSync(`${profileDir(paths.browsersDir, PROFILE)}.lock`, String(process.pid));
    const checks = await runDoctor({ paths, version: '0.1.0', ...chrome });
    expect(checks.find((c) => c.name === `profile ${PROFILE}`)?.detail).toContain(`a job is using it now (pid ${process.pid})`);
  });

  it('warns when the hub minimum is above this version, and fails for another agent id', async () => {
    let answer = whoami({ minVersion: '9.0.0' });
    const { paths } = await setup((req) => (req.path === '/whoami' ? answer : ok()));
    const outdated = await runDoctor({ paths, version: '0.1.0', ...chrome });
    expect(outdated.find((c) => c.name === 'credentials')).toMatchObject({ status: 'warn', detail: expect.stringContaining('9.0.0') });
    answer = whoami({ agentId: IDS.workspace });
    const other = await runDoctor({ paths, version: '0.1.0', ...chrome });
    expect(other.find((c) => c.name === 'credentials')).toMatchObject({ status: 'fail', detail: expect.stringContaining('login --force') });
  });

  it('flags a revoked agent', async () => {
    const { paths } = await setup(() => err(401, 'NEED_LOGIN'));
    const stopped = await runDoctor({ paths, version: '0.1.0', ...chrome });
    expect(stopped.find((c) => c.name === 'credentials')).toMatchObject({ status: 'fail', detail: expect.stringContaining('revoked') });
    expect(byName(stopped)['profile Spare']).toBe('warn');
  });

  describe('loggedInNetworks', () => {
    it('matches each network\'s login cookie on its own domain only', () => {
      expect(loggedInNetworks([{ name: 'sessionid', domain: '.instagram.com' }, { name: 'sessionid', domain: 'www.threads.com' }, { name: 'reddit_session', domain: '.reddit.com' }, { name: 'sessionid', domain: '.tiktok.com' }])).toEqual(['Instagram', 'Threads', 'Reddit', 'TikTok']);
      expect(loggedInNetworks([{ name: 'auth_token', domain: 'notx.com' }, { name: 'c_user', domain: 'facebook.com.evil' }])).toEqual([]);
    });
  });

  describe('install check of a packaged agent', () => {
    const PLATFORM = 'darwin-arm64';

    function packaged(opts: { fromUpdates?: boolean } = {}) {
      const { dir, cleanup } = tempDir();
      cleanups.push(cleanup);
      const key = testReleaseKey();
      const data = join(dir, 'data');
      const root = opts.fromUpdates ? join(data, 'updates') : join(dir, 'install');
      const versionDir = writeSignedVersion(join(root, 'versions'), '1.2.3', PLATFORM, key.pem);
      const paths = resolvePaths({ env: { GOMFEED_AGENT_HOME: data, AGENT_INSTALL_ROOT: join(dir, 'install') }, platform: process.platform, home: dir, moduleDir: versionDir });
      return { key, paths, versionDir };
    }

    const install = (opts: { keys: string[]; url?: string | null }, p: ReturnType<typeof packaged>) =>
      runDoctor({ paths: p.paths, version: '1.2.3', ...chrome, releaseKeys: opts.keys, releaseUrl: () => opts.url ?? null, platform: PLATFORM }).then((checks) => ({
        install: checks.find((c) => c.name === 'install'),
        update: checks.find((c) => c.name === 'self-update'),
      }));

    it('reports where the version runs from and that its files match the signed manifest', async () => {
      const base = packaged();
      const { install: fromBase, update } = await install({ keys: [base.key.pub], url: 'https://example.test/agent-releases/' }, base);
      expect(fromBase).toMatchObject({ status: 'ok', detail: expect.stringMatching(/1\.2\.3 from the install root .* 3 files match/) });
      expect(update).toMatchObject({ status: 'ok', detail: expect.stringContaining('https://example.test/agent-releases/') });

      const downloaded = packaged({ fromUpdates: true });
      expect((await install({ keys: [downloaded.key.pub], url: 'https://example.test/r/' }, downloaded)).install?.detail).toContain('from the update area');
    });

    it('fails for a changed file, and says plainly when no key is pinned or no release URL is set', async () => {
      const p = packaged();
      const noUrl = await install({ keys: [p.key.pub], url: null }, p);
      expect(noUrl.update).toMatchObject({ status: 'warn', detail: expect.stringContaining('no release URL') });

      const unpinned = await install({ keys: [] }, p);
      expect(unpinned.install).toMatchObject({ status: 'fail', detail: expect.stringContaining('pins no release public key') });
      expect(unpinned.update).toMatchObject({ status: 'warn', detail: expect.stringContaining('no pinned release key') });

      appendFileSync(join(p.versionDir, 'agent.mjs'), 'tampered();\n');
      expect((await install({ keys: [p.key.pub], url: 'https://example.test/r/' }, p)).install).toMatchObject({ status: 'fail', detail: expect.stringContaining('HASH_MISMATCH') });
    });

    it('shows an unacknowledged rollback and the versions skipped as bad', async () => {
      const p = packaged();
      mkdirSync(p.paths.updatesDir, { recursive: true });
      const at = '2026-12-01T08:00:00.000Z';
      writeFileSync(
        join(p.paths.updatesDir, 'launcher-state.json'),
        JSON.stringify({ schema: 1, bad: ['1.2.4'], bootFailures: null, lastRollback: { from: '1.2.4', to: '1.2.3', reason: 'crashed 3 times at startup', at } }),
      );
      const { update } = await install({ keys: [p.key.pub], url: 'https://example.test/r/' }, p);
      expect(update).toMatchObject({ status: 'warn', detail: expect.stringMatching(/skipped: 1\.2\.4.*rolled back from 1\.2\.4 to 1\.2\.3/) });
      writeFileSync(join(p.paths.updatesDir, 'rollback-ack'), `${at}\n`);
      expect((await install({ keys: [p.key.pub], url: 'https://example.test/r/' }, p)).update?.status).toBe('ok');
    });
  });
});
