// The commands the desktop app runs for a member: profiles, logging in again elsewhere, logging out with a revoke.
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AuthStatusJson, LoginResultJson, ProfileListJson } from '@gomfeed/contracts/agent';
import { AgentConfig, loadConfig, saveConfig, saveDeviceSecret } from '../src/config.ts';
import { login } from '../src/cli/login.ts';
import { restartIfRunning } from '../src/cli/daemon.ts';
import { addProfile, removeProfile } from '../src/cli/profile.ts';
import { LAUNCHD_LABEL, launchdPlist, launchdPlistPath, serviceSpec, type ExecFn } from '../src/service-install.ts';
import { IDS, SECRET, TOKEN, err, ok, startFakeHub, tempDir, testPaths, type HubHandler } from './helpers.ts';

const MAIN = resolve(import.meta.dirname, '..', 'src', 'main.ts');
const NEW_AGENT = '0d0d0d0d-0000-4000-8000-0000000000d2';
const NEW_SECRET = `dev_${'n'.repeat(43)}`;
const OLD_BEARER = `Bearer ${IDS.agent}:${SECRET}`;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function loggedIn(handler: HubHandler, profiles = ['Default', 'Sales']) {
  const hub = await startFakeHub(handler);
  cleanups.push(() => hub.close());
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const paths = testPaths(dir);
  saveConfig(paths.configFile, AgentConfig.parse({ hubUrl: hub.url, agentId: IDS.agent, workspaceId: IDS.workspace, profiles }));
  saveDeviceSecret(paths.credentialsFile, SECRET);
  // A temp HOME keeps logout away from the real LaunchAgents; on Windows GOMFEED_AGENT_HOME alone keeps it off the task.
  const env = { ...process.env, GOMFEED_AGENT_HOME: paths.dataDir, HOME: dir, USERPROFILE: dir };
  // Async: the fake hub answers from this process, so a sync spawn would block it.
  const cli = (input: string, ...a: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(process.execPath, [MAIN, ...a], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
      child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
      child.on('close', (status) => done({ status, stdout, stderr }));
      child.stdin.end(input);
    });
  const noRestart = { paths, restart: async () => undefined, say: () => undefined };
  return { hub, paths, cli, noRestart };
}

const enrolled = ok({ agentId: NEW_AGENT, workspaceId: IDS.workspace, deviceSecret: NEW_SECRET });
const lastLine = (out: string) => out.trim().split('\n').at(-1)!;

describe('profile add and remove', () => {
  it('sends the new list to the hub before saving it, keeping the agent', async () => {
    const { hub, paths, noRestart } = await loggedIn((req) => (req.path === '/profiles' ? ok({ profiles: (req.body as { profiles: string[] }).profiles }) : err(404, 'NOT_FOUND')));
    expect(await addProfile('Support', noRestart)).toEqual(['Default', 'Sales', 'Support']);
    expect(hub.requests.at(-1)).toMatchObject({ method: 'PUT', path: '/profiles', auth: OLD_BEARER, body: { profiles: ['Default', 'Sales', 'Support'] } });
    expect(loadConfig(paths.configFile)).toMatchObject({ agentId: IDS.agent, profiles: ['Default', 'Sales', 'Support'] });

    expect(await removeProfile('Sales', noRestart)).toEqual(['Default', 'Support']);
    expect(loadConfig(paths.configFile).profiles).toEqual(['Default', 'Support']);
  });

  it('changes nothing when the hub refuses, is too old or cannot be reached', async () => {
    const { hub, paths, noRestart } = await loggedIn(() => err(400, 'BAD_INPUT', 'no'));
    await expect(addProfile('Support', noRestart)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    hub.setHandler(() => err(404, 'NOT_FOUND', 'Cannot PUT'));
    await expect(addProfile('Support', noRestart)).rejects.toMatchObject({ code: 'NEED_SETUP', message: 'the Gomfeed server is too old for this' });
    await hub.close();
    await expect(removeProfile('Sales', noRestart)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN' });
    expect(loadConfig(paths.configFile).profiles).toEqual(['Default', 'Sales']);
  });

  it('refuses a bad or repeated name and taking away the last profile, without asking the hub', async () => {
    const { hub, noRestart } = await loggedIn(() => ok({ profiles: [] }), ['Default']);
    await expect(addProfile('default', noRestart)).rejects.toMatchObject({ code: 'BAD_INPUT', message: expect.stringContaining('already') });
    await expect(addProfile('../x', noRestart)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(addProfile('Work=abc', noRestart)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(removeProfile('Nobody', noRestart)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(removeProfile('Default', noRestart)).rejects.toMatchObject({ code: 'BAD_INPUT', message: expect.stringContaining('only profile') });
    expect(hub.requests).toEqual([]);
  });

  it('keeps a change the hub took when the restart after it fails', async () => {
    const { paths } = await loggedIn((req) => (req.path === '/profiles' ? ok({ profiles: (req.body as { profiles: string[] }).profiles }) : err(404, 'NOT_FOUND')));
    const restart = async () => {
      throw new Error('launchctl failed');
    };
    expect(await addProfile('Support', { paths, say: () => undefined, restart })).toEqual(['Default', 'Sales', 'Support']);
    expect(loadConfig(paths.configFile).profiles).toEqual(['Default', 'Sales', 'Support']);
  });

  it('restarts a running agent once the list is saved', async () => {
    const { paths } = await loggedIn((req) => ok({ profiles: (req.body as { profiles: string[] }).profiles }));
    const seen: string[][] = [];
    await addProfile('Support', { paths, say: () => undefined, restart: async () => void seen.push(loadConfig(paths.configFile).profiles) });
    expect(seen).toEqual([['Default', 'Sales', 'Support']]);
  });

  it('prints the list as JSON on the command line, and keeps the removed profile\'s Chrome folder', async () => {
    const { cli } = await loggedIn((req) => ok({ profiles: (req.body as { profiles: string[] }).profiles }));
    const added = await cli('', 'profile', 'add', 'Support', '--json');
    expect(added.status, added.stderr).toBe(0);
    expect(ProfileListJson.parse(JSON.parse(added.stdout))).toEqual({ profiles: ['Default', 'Sales', 'Support'] });
    const removed = await cli('', 'profile', 'remove', 'Sales');
    expect(removed.status, removed.stderr).toBe(0);
    expect(removed.stdout).toMatch(/removed profile Sales; its Chrome folder is kept at .*Sales/);
    expect(await cli('', 'profile', 'rename', 'Sales')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^BAD_INPUT: /m) });
  });
});

describe('logging in again', () => {
  it('keeps the previous profiles unless --profile is given', async () => {
    const { paths, hub } = await loggedIn(() => enrolled);
    const readToken = async () => TOKEN;
    expect((await login({ url: hub.url, token: true, force: true }, { paths, readToken })).profiles).toEqual(['Default', 'Sales']);
    expect(hub.requests[0]).toMatchObject({ path: '/enroll', body: { profiles: ['Default', 'Sales'] } });
    expect((await login({ url: hub.url, token: true, force: true, profiles: ['Default'] }, { paths, readToken })).profiles).toEqual(['Default']);
  });

  it('--revoke-previous revokes the old agent with its own key after the new login', async () => {
    const { hub, paths, cli } = await loggedIn((req) => (req.path === '/enroll' ? enrolled : req.path === '/leave' ? ok({ revoked: true }) : err(404, 'NOT_FOUND')));
    const r = await cli(`${TOKEN}\n`, 'login', '--url', hub.url, '--token', '--force', '--revoke-previous', '--json');
    expect(r.status, r.stderr).toBe(0);
    expect(hub.paths()).toEqual(['POST /enroll', 'POST /leave']);
    expect(hub.requests[1]!.auth).toBe(OLD_BEARER);
    expect(LoginResultJson.parse(JSON.parse(lastLine(r.stdout)))).toEqual({
      agentId: NEW_AGENT,
      workspaceId: IDS.workspace,
      profiles: ['Default', 'Sales'],
      previous: { agentId: IDS.agent, outcome: 'revoked', reason: null },
    });
    expect(loadConfig(paths.configFile).agentId).toBe(NEW_AGENT);
    expect(r.stdout).not.toContain(NEW_SECRET);
  });

  it('says when the old agent was already gone or had to be kept, and keeps the new login either way', async () => {
    const { hub, cli } = await loggedIn((req) => (req.path === '/enroll' ? enrolled : err(401, 'NEED_LOGIN', 'revoked')));
    const gone = await cli(`${TOKEN}\n`, 'login', '--url', hub.url, '--token', '--force', '--revoke-previous');
    expect(gone.status, gone.stderr).toBe(0);
    expect(gone.stdout).toContain('previous agent: already gone');

    // The new login's key is the "previous" one now; an older hub has no /leave.
    hub.setHandler((req) => (req.path === '/enroll' ? enrolled : err(404, 'NOT_FOUND', 'Cannot POST')));
    const kept = await cli(`${TOKEN}\n`, 'login', '--url', hub.url, '--token', '--force', '--revoke-previous', '--json');
    expect(kept.status, kept.stderr).toBe(0);
    expect(LoginResultJson.parse(JSON.parse(lastLine(kept.stdout))).previous).toEqual({ agentId: NEW_AGENT, outcome: 'kept', reason: 'the Gomfeed server is too old to revoke it' });
  });

  it('stays on the Gomfeed the previous login used when no --url is given', async () => {
    const { hub, paths, cli } = await loggedIn((req) => (req.path === '/enroll' ? enrolled : req.path === '/leave' ? ok({ revoked: true }) : err(404, 'NOT_FOUND')));
    const r = await cli(`${TOKEN}\n`, 'login', '--token', '--force', '--revoke-previous', '--json');
    expect(r.status, r.stderr).toBe(0);
    expect(hub.paths()).toEqual(['POST /enroll', 'POST /leave']);
    expect(loadConfig(paths.configFile).hubUrl).toBe(hub.url);
  });

  it('never revokes the old agent when the new login fails', async () => {
    const { hub, paths, cli } = await loggedIn(() => err(401, 'NEED_LOGIN', 'bad token'));
    const r = await cli(`${TOKEN}\n`, 'login', '--url', hub.url, '--token', '--force', '--revoke-previous');
    expect(r.status).not.toBe(0);
    expect(hub.paths()).toEqual(['POST /enroll']);
    expect(loadConfig(paths.configFile).agentId).toBe(IDS.agent);
  });
});

describe('auth', () => {
  it('logout --revoke revokes on the server first, then logs out', async () => {
    const { hub, paths, cli } = await loggedIn(() => ok({ revoked: true }));
    const r = await cli('', 'auth', 'logout', '--revoke');
    expect(r.status, r.stderr).toBe(0);
    expect(hub.paths()).toEqual(['POST /leave']);
    expect(r.stdout).toContain('revoked on the Gomfeed server');
    expect(existsSync(paths.configFile)).toBe(false);
    expect(existsSync(paths.credentialsFile)).toBe(false);
  });

  it('logout --revoke changes nothing when the server cannot be told, and logs out when the agent was already gone', async () => {
    const { hub, paths, cli } = await loggedIn(() => err(404, 'NOT_FOUND', 'Cannot POST'));
    expect(await cli('', 'auth', 'logout', '--revoke')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^NEED_SETUP: the Gomfeed server is too old/m) });
    expect(existsSync(paths.configFile)).toBe(true);
    hub.setHandler(() => err(503, 'BUSY', 'later'));
    expect(await cli('', 'auth', 'logout', '--revoke')).toMatchObject({ status: 2, stderr: expect.stringMatching(/^UPSTREAM_BROKEN: /m) });
    expect(existsSync(join(paths.dataDir, 'credentials'))).toBe(true);

    hub.setHandler(() => err(401, 'NEED_LOGIN', 'revoked'));
    const r = await cli('', 'auth', 'logout', '--revoke');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('already revoked');
    expect(existsSync(paths.configFile)).toBe(false);
  });

  it('status --json names the workspace and its owner, and leaves them null when the server cannot say', async () => {
    const { hub, cli } = await loggedIn(() => ok({ agentId: IDS.agent, workspaceId: IDS.workspace, workspaceName: 'Cửa hàng An', ownerName: 'An' }));
    const named = AuthStatusJson.parse(JSON.parse((await cli('', 'auth', 'status', '--json')).stdout));
    expect(named).toMatchObject({ loggedIn: true, workspaceName: 'Cửa hàng An', ownerName: 'An' });
    expect(hub.paths()).toEqual(['GET /identity']);

    hub.setHandler(() => err(404, 'NOT_FOUND', 'Cannot GET'));
    const old = await cli('', 'auth', 'status', '--json');
    expect(old.status, old.stderr).toBe(0);
    expect(AuthStatusJson.parse(JSON.parse(old.stdout))).toMatchObject({ loggedIn: true, workspaceName: null, ownerName: null });
    expect(await cli('', 'auth', 'status', '--revoke')).toMatchObject({ status: 2 });
  });
});

describe('restarting after a profile change', () => {
  it('restarts only the service set up for this data dir, never one another HOME owns under the same name', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const paths = testPaths(dir);
    saveConfig(paths.configFile, AgentConfig.parse({ hubUrl: 'https://hub.example.com', agentId: IDS.agent, workspaceId: IDS.workspace, profiles: ['Default'] }));
    const calls: string[] = [];
    // launchd knows the service by its label only: it answers "running" for whichever agent owns it.
    const exec: ExecFn = (cmd, a) => {
      calls.push([cmd, ...a].join(' '));
      return cmd === 'launchctl' && a[0] === 'print' ? { code: 0, out: 'state = running' } : { code: 0, out: '' };
    };
    const env = { platform: 'darwin' as const, home: join(dir, 'home'), uid: 501, user: 'me', env: {}, exec };
    const lines: string[] = [];
    await restartIfRunning(paths, (l) => lines.push(l), env);
    expect(calls.filter((c) => !c.startsWith('launchctl print'))).toEqual([]);

    // Its own plist in this HOME: the service is this agent's, so it restarts.
    mkdirSync(dirname(launchdPlistPath(env.home)), { recursive: true });
    writeFileSync(launchdPlistPath(env.home), launchdPlist(serviceSpec(paths)));
    await restartIfRunning(paths, (l) => lines.push(l), env);
    expect(calls).toContain(`launchctl bootout gui/501/${LAUNCHD_LABEL}`);
  });
});
