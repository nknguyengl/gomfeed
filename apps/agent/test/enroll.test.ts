import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { loadConfig, loadDeviceSecret } from '../src/config.ts';
import { enroll, parseProfileSpec } from '../src/enroll.ts';
import { IDS, SECRET, TOKEN, err, ok, startFakeHub, tempDir, testPaths, type FakeHub } from './helpers.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup(reply = ok({ agentId: IDS.agent, workspaceId: IDS.workspace, deviceSecret: SECRET })) {
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  const hub: FakeHub = await startFakeHub(() => reply);
  cleanups.push(() => hub.close());
  return { hub, paths: testPaths(dir) };
}

describe('enroll', () => {
  it('writes the config and a 0600 credentials file, sending only the profile names', async () => {
    const { hub, paths } = await setup();
    const config = await enroll(
      { hubUrl: `${hub.url}/`, token: TOKEN, profiles: [parseProfileSpec('Work 1=ctx_abc'), parseProfileSpec('Personal')] },
      { paths, version: '0.1.0', hostname: 'mac-1', platform: 'darwin' },
    );
    expect(config).toEqual({ hubUrl: hub.url, agentId: IDS.agent, workspaceId: IDS.workspace, profiles: ['Work 1', 'Personal'], writes: false });
    expect(loadConfig(paths.configFile)).toEqual(config);
    expect(loadDeviceSecret(paths.credentialsFile)).toBe(SECRET);
    if (process.platform !== 'win32') expect(statSync(paths.credentialsFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(paths.configFile, 'utf8')).not.toContain(SECRET);
    expect(hub.requests[0]).toMatchObject({
      method: 'POST',
      path: '/enroll',
      auth: undefined,
      body: { token: TOKEN, hostname: 'mac-1', os: 'darwin', version: '0.1.0', profiles: ['Work 1', 'Personal'] },
    });
  });

  it('refuses a second enrollment unless forced', async () => {
    const { hub, paths } = await setup();
    const opts = { hubUrl: hub.url, token: TOKEN, profiles: [parseProfileSpec('Work 1')] };
    await enroll(opts, { paths, version: '0.1.0' });
    await expect(enroll(opts, { paths, version: '0.1.0' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(enroll({ ...opts, force: true }, { paths, version: '0.1.0' })).resolves.toMatchObject({ agentId: IDS.agent });
  });

  it('validates input without sending it, and never echoes the token', async () => {
    const { hub, paths } = await setup();
    const bad = 'enr_short';
    const e: unknown = await enroll({ hubUrl: hub.url, token: bad, profiles: [parseProfileSpec('Work 1')] }, { paths, version: '0.1.0' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).not.toContain(bad);
    await expect(enroll({ hubUrl: 'http://hub.example.com', token: TOKEN, profiles: [parseProfileSpec('A')] }, { paths, version: '0.1.0' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(enroll({ hubUrl: hub.url, token: TOKEN, profiles: [] }, { paths, version: '0.1.0' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    expect(() => parseProfileSpec('../etc')).toThrow();
    // Names that would share, or cannot be, a Chrome profile folder on macOS or Windows.
    for (const profiles of [['Work', 'work'], ['CON'], ['Work.']]) {
      await expect(enroll({ hubUrl: hub.url, token: TOKEN, profiles: profiles.map((p) => parseProfileSpec(p)) }, { paths, version: '0.1.0' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    }
    expect(hub.requests).toHaveLength(0);
    expect(existsSync(paths.configFile)).toBe(false);
  });

  it('writes nothing when the hub refuses the token', async () => {
    const { hub, paths } = await setup(err(401, 'FORBIDDEN', 'token used'));
    await expect(enroll({ hubUrl: hub.url, token: TOKEN, profiles: [parseProfileSpec('A')] }, { paths, version: '0.1.0' })).rejects.toMatchObject({ status: 401 });
    expect(existsSync(paths.configFile)).toBe(false);
    expect(existsSync(paths.credentialsFile)).toBe(false);
  });
});

describe('parseProfileSpec', () => {
  it('takes a name, and still accepts the older Name=<id> form, dropping the id', () => {
    expect(parseProfileSpec(' Personal ')).toEqual({ name: 'Personal', droppedId: false });
    expect(parseProfileSpec('Work 1=ctx_abc')).toEqual({ name: 'Work 1', droppedId: true });
    expect(() => parseProfileSpec('../x=ctx')).toThrow(/invalid profile name/);
  });
});
