import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { AgentConfig, saveConfig } from '../src/config.ts';
import type { Check } from '../src/doctor.ts';
import { runSetup, type SetupSteps } from '../src/cli/setup.ts';
import { IDS, tempDir } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const CONFIG = AgentConfig.parse({ hubUrl: 'https://gomfeed.example.com', agentId: IDS.agent, workspaceId: IDS.workspace, profiles: ['Work', 'Home'] });

function steps(checks: Check[], over: Partial<SetupSteps> = {}) {
  const calls: string[] = [];
  const s: SetupSteps = {
    login: async (req) => {
      calls.push(`login ${req.token ? 'token' : 'browser'}`);
      return CONFIG;
    },
    openProfile: async (name) => void calls.push(`open ${name}`),
    waitForEnter: async () => (calls.push('enter'), true),
    doctor: async () => (calls.push('doctor'), checks),
    startDaemon: async () => void calls.push('daemon start'),
    say: (line) => calls.push(`say ${line}`),
    ...over,
  };
  return { s, calls, actions: () => calls.filter((c) => !c.startsWith('say ')) };
}

function home() {
  const { dir, cleanup } = tempDir();
  cleanups.push(cleanup);
  return { configFile: join(dir, 'config.json') };
}

describe('gomfeed setup', () => {
  it('logs in, opens the first profile, waits, checks, then starts the daemon', async () => {
    const t = steps([{ name: 'hub', status: 'ok', detail: 'reachable' }, { name: 'profile Work', status: 'warn', detail: 'not logged in to X' }]);
    expect(await runSetup({ token: true }, home(), t.s)).toBe(0);
    expect(t.actions()).toEqual(['login token', 'open Work', 'enter', 'doctor', 'daemon start']);
    expect(t.calls).toContain('say WARN profile Work: not logged in to X');
  });

  it('skips the login when this machine is logged in, unless --force', async () => {
    const paths = home();
    saveConfig(paths.configFile, CONFIG);
    const t = steps([]);
    expect(await runSetup({}, paths, t.s)).toBe(0);
    expect(t.actions()[0]).toBe('open Work');
    expect(t.calls.some((c) => /already logged in as agent/.test(c))).toBe(true);
    const forced = steps([]);
    await runSetup({ force: true }, paths, forced.s);
    expect(forced.actions()[0]).toBe('login browser');
  });

  it('stops before the daemon when a check fails, and does not wait without a terminal', async () => {
    const t = steps([{ name: 'chrome', status: 'fail', detail: 'Chrome not found' }], { waitForEnter: async () => false });
    expect(await runSetup({}, home(), t.s)).toBe(1);
    expect(t.actions()).toEqual(['login browser', 'open Work', 'doctor']);
    expect(t.calls.some((c) => c.includes('not waiting'))).toBe(true);
    expect(t.calls.at(-1)).toMatch(/daemon was not started/);
  });
});
