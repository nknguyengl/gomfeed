// Runs the real CLI entry as a child process against a fake hub. Nothing here starts Chrome.
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AgentConfig, saveConfig, saveDeviceSecret } from '../src/config.ts';
import { MANIFEST_FILE, RELEASE_PLATFORMS, SIGNATURE_FILE, buildManifest, currentPlatform, signDetached } from '../src/integrity.ts';
import { AgentStatusJson, AuthStatusJson, DoctorJson, ProfileStatusJson } from '@gomfeed/contracts/agent';
import { AGENT_VERSION } from '../src/version.ts';
import { bundleAgent } from '../scripts/package-version.ts';
import { IDS, PROFILE, SECRET, TOKEN, err, ok, poll, startFakeHub, tempDir, testReleaseKey, waitFor, type HubHandler } from './helpers.ts';

const MAIN = resolve(import.meta.dirname, '..', 'src', 'main.ts');
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function enrolledHome(handler: HubHandler) {
  const hub = await startFakeHub(handler);
  cleanups.push(() => hub.close());
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  saveConfig(join(dir, 'config.json'), AgentConfig.parse({ hubUrl: hub.url, agentId: IDS.agent, workspaceId: IDS.workspace, profiles: [PROFILE] }));
  saveDeviceSecret(join(dir, 'credentials'), SECRET);
  return { hub, dir, env: { ...process.env, GOMFEED_AGENT_HOME: dir } };
}

function runAgent(env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [MAIN, 'run'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
  const exit = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
  // Waits for the exit: Windows will not delete the data dir while the agent still holds files in it.
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGKILL');
    await exit;
  });
  return { child, exit, output: () => out };
}

describe('gomfeed CLI', () => {
  it('prints the package version', () => {
    const r = spawnSync(process.execPath, [MAIN, '--version'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('reports a usage error with exit 2, and knows none of the removed commands', () => {
    const env = { ...process.env, GOMFEED_AGENT_HOME: '/nonexistent-agent-home' };
    for (const argv of [['daemon', 'bogus'], ['login', '--token', '--url'], ['enroll', '--hub', 'https://hub.example.com'], ['service', 'install']]) {
      const r = spawnSync(process.execPath, [MAIN, ...argv], { encoding: 'utf8', env });
      expect(r.status, argv.join(' ')).toBe(2);
      expect(r.stderr).toMatch(/^BAD_INPUT: /);
    }
  });

  it('login --token reads the token from stdin, auth status shows it, and auth logout forgets it', async () => {
    const hub = await startFakeHub((req) => (req.path === '/enroll' ? ok({ agentId: IDS.agent, workspaceId: IDS.workspace, deviceSecret: SECRET }) : err(404, 'NOT_FOUND')));
    cleanups.push(() => hub.close());
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    // A temp HOME keeps logout away from the real LaunchAgents; on Windows GOMFEED_AGENT_HOME alone keeps it off the task.
    const env = { ...process.env, GOMFEED_AGENT_HOME: dir, HOME: dir, USERPROFILE: dir };
    // Async: the fake hub answers from this process, so a sync spawn would block it.
    const cli = (input: string | undefined, ...a: string[]) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
        const child = spawn(process.execPath, [MAIN, ...a], { env, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
        child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
        child.on('close', (status) => done({ status, stdout, stderr }));
        child.stdin.end(input ?? '');
      });

    expect((await cli(undefined, 'auth', 'status')).stdout).toContain('not logged in');
    const login = await cli(`${TOKEN}\n`, 'login', '--url', hub.url, '--token', '--profile', 'Work 1');
    expect(login.status, login.stderr).toBe(0);
    expect(login.stdout).toContain(`logged in as agent ${IDS.agent}`);
    expect(login.stdout + login.stderr).not.toContain(TOKEN);
    expect(hub.requests[0]).toMatchObject({ path: '/enroll', body: { token: TOKEN, profiles: ['Work 1'] } });

    expect(await cli(`${TOKEN}\n`, 'login', '--url', hub.url, '--token')).toMatchObject({ status: 2, stderr: expect.stringMatching(/already/) });
    const status = await cli(undefined, 'auth', 'status');
    expect(status.stdout).toMatch(new RegExp(`^agent\\s+${IDS.agent}`, 'm'));
    expect(status.stdout).toMatch(/^profiles\s+Work 1/m);
    expect(status.stdout).not.toContain(SECRET);

    const logout = await cli(undefined, 'auth', 'logout');
    expect(logout.status, logout.stderr).toBe(0);
    expect(existsSync(join(dir, 'config.json'))).toBe(false);
    expect(existsSync(join(dir, 'credentials'))).toBe(false);
    expect((await cli(undefined, 'auth', 'status')).stdout).toContain('not logged in');
  });

  // Windows has no SIGTERM delivery to a child; the service there stops the task instead.
  it.skipIf(process.platform === 'win32')('exits within a second of SIGTERM while a poll is pending', async () => {
    const { hub, dir, env } = await enrolledHome(() => 'hang');
    const agent = runAgent(env);
    await waitFor(() => hub.requests.some((r) => r.path === '/poll'), 10_000);
    expect(existsSync(join(dir, 'agent.lock'))).toBe(true);
    const t = Date.now();
    agent.child.kill('SIGTERM');
    const code = await agent.exit;
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(code).toBe(0);
    expect(existsSync(join(dir, 'agent.lock'))).toBe(false);
    expect(agent.output()).not.toContain(SECRET);
  });

  it('stops with exit 0 when the hub revokes the agent', async () => {
    const { env } = await enrolledHome(() => err(401, 'FORBIDDEN', 'revoked'));
    const agent = runAgent(env);
    expect(await agent.exit).toBe(0);
    expect(agent.output()).toContain('no longer accepted');
  });

  it('turns posting on and off, says so in status, and the running agent follows without a restart', async () => {
    // An idle hub: every poll answers "no job" after a short wait, so the agent keeps polling.
    const { hub, dir, env } = await enrolledHome(async (req) => {
      if (req.path !== '/poll') return err(404, 'NOT_FOUND');
      await new Promise((r) => setTimeout(r, 30));
      return poll();
    });
    const cli = (...a: string[]) => spawnSync(process.execPath, [MAIN, ...a], { encoding: 'utf8', env });
    const said = () => hub.requests.filter((r) => r.path === '/poll').map((r) => (r.body as { writes: unknown }).writes);
    expect(cli('writes', 'status').stdout).toMatch(/^writes\s+off/m);
    expect(cli('status').stdout).toMatch(/^writes\s+off/m);
    expect(cli('writes', 'maybe').status).toBe(2);

    const agent = runAgent(env);
    await waitFor(() => said().length > 0, 10_000);
    expect(said()[0]).toBe(false);

    const on = cli('writes', 'on');
    expect(on.status).toBe(0);
    expect(on.stdout).toContain('will post the comments the hub approves');
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))).toMatchObject({ writes: true, agentId: IDS.agent });
    expect(cli('writes', 'status').stdout).toMatch(/^writes\s+on/m);
    await waitFor(() => said().at(-1) === true, 10_000);

    expect(cli('writes', 'off').stdout).toContain('OFF');
    await waitFor(() => said().at(-1) === false, 10_000);
    expect(cli('writes', 'status').stdout).toMatch(/^writes\s+off/m);
    agent.child.kill('SIGKILL');
  });

  it('profile open takes one of the agent\'s profiles, says plainly when Chrome is missing, and status points to it', async () => {
    const { dir, env } = await enrolledHome(() => err(404, 'NOT_FOUND'));
    const cli = (...a: string[]) => spawnSync(process.execPath, [MAIN, ...a], { encoding: 'utf8', env: { ...env, GOMFEED_CHROME_PATH: join(dir, 'no-chrome') } });
    expect(cli('status').stdout).toContain(`profile    ${PROFILE} (no Chrome profile yet: run \`gomfeed profile open ${/\s/.test(PROFILE) ? `"${PROFILE}"` : PROFILE}\``);
    expect(cli('profile', 'link', PROFILE, 'ctx')).toMatchObject({ status: 2, stderr: expect.stringContaining('expected: profile open <name>') });
    expect(cli('profile', 'open', 'Nobody')).toMatchObject({ status: 2, stderr: expect.stringContaining('is not one of this agent\'s profiles') });
    const missing = cli('profile', 'open', PROFILE);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/^NEED_SETUP: Google Chrome is not installed/);
  });

  it('prints status, auth status, profile status and doctor as JSON for programs that drive it', async () => {
    const { dir: fresh, cleanup } = tempDir();
    cleanups.push(cleanup);
    const freshCli = (...a: string[]) => spawnSync(process.execPath, [MAIN, ...a], { encoding: 'utf8', env: { ...process.env, GOMFEED_AGENT_HOME: fresh } });
    // Not logged in is an answer, not an error.
    const none = freshCli('status', '--json');
    expect(none.status, none.stderr).toBe(0);
    expect(AgentStatusJson.parse(JSON.parse(none.stdout))).toEqual({ loggedIn: false, version: AGENT_VERSION, dataDir: fresh, localDir: fresh });
    expect(AuthStatusJson.parse(JSON.parse(freshCli('auth', 'status', '--json').stdout))).toEqual({ loggedIn: false });
    // Errors keep the stderr CODE contract under --json.
    expect(freshCli('profile', 'status', '--json')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^NEED_SETUP: config not found/) });
    expect(freshCli('status', 'extra', '--json')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^BAD_INPUT: /) });

    const { dir, env } = await enrolledHome((req) => (req.path === '/whoami' ? ok({ agentId: IDS.agent, workspaceId: IDS.workspace, minVersion: '0.1.0' }) : ok()));
    // Async: the fake hub answers from this process, so a sync spawn would block doctor's calls.
    const cli = (...a: string[]) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
        const child = spawn(process.execPath, [MAIN, ...a], { env: { ...env, GOMFEED_CHROME_PATH: join(dir, 'no-chrome') }, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
        child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
        child.on('close', (status) => done({ status, stdout, stderr }));
      });

    const status = AgentStatusJson.parse(JSON.parse((await cli('status', '--json')).stdout));
    expect(status).toEqual({
      loggedIn: true,
      version: AGENT_VERSION,
      agentId: IDS.agent,
      workspaceId: IDS.workspace,
      hubUrl: expect.any(String),
      running: false,
      pid: null,
      writes: false,
      dataDir: dir,
      localDir: dir,
      logsDir: join(dir, 'logs'),
      profiles: [{ name: PROFILE, chromeProfile: false }],
      pending: 0,
      // Read from the service manager where there is one; this test does not set one up.
      ...(process.platform === 'darwin' || process.platform === 'win32' ? { autostart: expect.stringMatching(/^(on|off|not set up)$/) } : {}),
    });
    const auth = AuthStatusJson.parse(JSON.parse((await cli('auth', 'status', '--json')).stdout));
    expect(auth).toMatchObject({ loggedIn: true, agentId: IDS.agent, profiles: [PROFILE], credentialsError: null });

    // A profile without an open window: login unknown, never ✗.
    const profiles = await cli('profile', 'status', '--json');
    expect(profiles.status, profiles.stderr).toBe(0);
    expect(ProfileStatusJson.parse(JSON.parse(profiles.stdout))).toEqual({ profiles: [{ name: PROFILE, windowOpen: false, networks: null }] });
    expect((await cli('profile', 'status', 'Nobody', '--json')).stderr).toMatch(/^BAD_INPUT: .*is not one of this agent's profiles/);
    expect((await cli('profile', 'open', PROFILE, '--json')).status).toBe(2);

    // Chrome is missing, so a check fails: exit 1 as without --json, and stdout is still one JSON object.
    const doctor = await cli('doctor', '--json');
    expect(doctor.status).toBe(1);
    const report = DoctorJson.parse(JSON.parse(doctor.stdout));
    expect(report.checks.find((c) => c.name === 'chrome')).toMatchObject({ status: 'fail' });
    expect(report.checks.find((c) => c.name === 'credentials')).toMatchObject({ status: 'ok' });
    expect(report.profiles).toEqual([{ name: PROFILE, windowOpen: false, networks: null }]);
  });

  it('refuses a second agent on the same data dir', async () => {
    const { hub, env } = await enrolledHome(() => 'hang');
    const first = runAgent(env);
    await waitFor(() => hub.requests.length > 0, 10_000);
    const second = spawnSync(process.execPath, [MAIN, 'run'], { encoding: 'utf8', env });
    expect(second.status).toBe(78);
    expect(second.stderr).toContain('already running');
    first.child.kill('SIGKILL');
  });

  it('exits 78 (not ready) when run before enrolment, so a launcher never counts it against the version', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const r = spawnSync(process.execPath, [MAIN, 'run'], { encoding: 'utf8', env: { ...process.env, GOMFEED_AGENT_HOME: dir } });
    expect(r.status).toBe(78);
    expect(r.stderr).toMatch(/gomfeed login/);
  });

  it('finishes and exits 0 when the service asks it to drain, and clears a stale request at start', async () => {
    const { hub, dir, env } = await enrolledHome(async (req) => {
      if (req.path !== '/poll') return err(404, 'NOT_FOUND');
      await new Promise((r) => setTimeout(r, 30));
      return poll();
    });
    const drainFile = join(dir, 'drain-request');
    writeFileSync(drainFile, 'stale\n');
    const agent = runAgent(env);
    await waitFor(() => hub.requests.filter((r) => r.path === '/poll').length >= 2, 10_000);
    expect(existsSync(drainFile)).toBe(false);
    writeFileSync(drainFile, `${new Date().toISOString()}\n`);
    expect(await agent.exit).toBe(0);
    expect(agent.output()).toContain('drained on request');
    expect(existsSync(join(dir, 'agent.lock'))).toBe(false);
  });

  // Only the release platforms have a packaged agent; a manifest for any other machine cannot even be built.
  it.skipIf(!(RELEASE_PLATFORMS as readonly string[]).includes(currentPlatform()))('a packaged agent checks its own tree first and exits 65 when it does not match the signed manifest', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const key = testReleaseKey();
    const versionDir = join(dir, 'install', 'versions', AGENT_VERSION);
    const { file: entry } = await bundleAgent(versionDir, { keys: `${key.pub}\n`, releaseUrl: '' });
    const manifest = buildManifest(versionDir, { version: AGENT_VERSION, platform: currentPlatform() });
    writeFileSync(join(versionDir, MANIFEST_FILE), manifest);
    writeFileSync(join(versionDir, SIGNATURE_FILE), signDetached(manifest, key.pem));
    const env = { ...process.env, GOMFEED_AGENT_HOME: join(dir, 'home'), AGENT_INSTALL_ROOT: join(dir, 'install') };
    const run = () => spawnSync(process.execPath, [entry, 'run'], { encoding: 'utf8', env });

    // Intact: past the check, it stops only because it is not enrolled.
    expect(run().status).toBe(78);

    appendFileSync(entry, '\n// changed after signing\n');
    const changed = run();
    expect(changed.status).toBe(65);
    expect(changed.stderr).toMatch(/^INTEGRITY: .*HASH_MISMATCH/);

    const renamed = join(dir, 'install', 'versions', '99.0.0');
    renameSync(versionDir, renamed);
    expect(spawnSync(process.execPath, [join(renamed, 'agent.mjs'), 'run'], { encoding: 'utf8', env }).status).toBe(65);
  }, 30_000);
});
