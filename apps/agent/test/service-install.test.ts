import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '../src/paths.ts';
import {
  LAUNCHD_LABEL,
  PLIST_MARKER,
  WINDOWS_TASK,
  daemonStatus,
  disabledPlistPath,
  drainRunningAgent,
  launchdPlist,
  launchdPlistPath,
  runDaemonAction,
  serviceSpec,
  windowsTaskXml,
  type ExecFn,
  type ServiceSpec,
} from '../src/service-install.ts';
import { tempDir } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const spec: ServiceSpec = {
  program: '/Users/me/Library/Application Support/gomfeed-agent/launcher',
  args: ['run'],
  workingDir: '/Users/me/Library/Application Support/gomfeed-agent',
  dataDir: '/Users/me/Library/Application Support/gomfeed-agent',
  logsDir: '/Users/me/Library/Application Support/gomfeed-agent/logs',
};

function recordingExec(answers: Record<string, { code: number; out: string }> = {}) {
  const calls: string[] = [];
  const exec: ExecFn = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    return answers[`${cmd} ${args[0]}`] ?? { code: 0, out: '' };
  };
  return { calls, exec };
}

/** A Windows `schtasks` that keeps the registered task XML, so /Query answers what /Create registered. */
function fakeSchtasks(extra: Record<string, { code: number; out: string }> = {}) {
  const calls: string[] = [];
  let task: string | null = null;
  const exec: ExecFn = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const key = `${cmd} ${args[0]}`;
    if (extra[key]) return extra[key];
    if (key === 'schtasks /Create') {
      const bytes = readFileSync(args[args.indexOf('/XML') + 1]!);
      task = bytes.subarray(2).toString('utf16le');
    }
    if (key === 'schtasks /Delete') task = null;
    if (key === 'schtasks /Query') return task === null ? { code: 1, out: 'ERROR: not found' } : { code: 0, out: task };
    if (key === 'powershell.exe -NoProfile') return task === null ? { code: 1, out: '' } : { code: 0, out: 'Running\r\n' };
    return { code: 0, out: '' };
  };
  return { calls, exec, task: () => task, setTask: (xml: string) => (task = xml) };
}

describe('service files', () => {
  it('a LaunchAgent that starts the launcher at login and restarts it only after a failure', () => {
    const plist = launchdPlist(spec);
    expect(plist).toContain(`<string>${LAUNCHD_LABEL}</string>`);
    expect(plist).toContain(`<string>${spec.program}</string>\n    <string>run</string>`);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>30<\/integer>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(plist).toMatch(/<key>GOMFEED_AGENT_HOME<\/key>\s*<string>[^<]+gomfeed-agent<\/string>/);
    expect(launchdPlist({ ...spec, program: '/a&b/<x>' })).toContain('<string>/a&amp;b/&lt;x&gt;</string>');
    expect(plist.split('\n')[1]).toBe(PLIST_MARKER);
  });

  it('a Scheduled Task at logon for the current user that runs the launcher', () => {
    const win: ServiceSpec = { ...spec, program: 'C:\\Users\\me\\AppData\\Roaming\\gomfeed-agent\\launcher.exe', workingDir: 'C:\\x', args: [] };
    const xml = windowsTaskXml(win, 'me');
    expect(xml).toContain('<LogonTrigger>');
    expect(xml).toContain('<UserId>me</UserId>');
    expect(xml).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(xml).toContain(`<Command>${win.program}</Command>`);
    expect(xml).not.toContain('<Arguments>');
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(windowsTaskXml({ ...win, args: ['C:\\my dir\\main.ts', 'run'] }, 'me')).toContain('<Arguments>&quot;C:\\my dir\\main.ts&quot; run</Arguments>');
    expect(windowsTaskXml(win, 'me', false)).not.toContain('<LogonTrigger>');
  });

  it('a source checkout runs node with main.ts', () => {
    const paths = resolvePaths({ env: { GOMFEED_AGENT_HOME: '/tmp/agent-data' } });
    expect(paths.packaged).toBe(false);
    const dev = serviceSpec(paths, { node: '/usr/local/bin/node' });
    expect(dev.program).toBe('/usr/local/bin/node');
    expect(dev.args.at(-1)).toBe('run');
    expect(dev.args[0]).toMatch(/main\.ts$/);
  });

  it('a packaged agent points the service at <install>/launcher', () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    // The real temp dir, so the platform's own path rules apply.
    const paths = resolvePaths({ env: { GOMFEED_AGENT_HOME: join(dir, 'data') }, moduleDir: join(dir, 'versions', '1.2.3') });
    expect(paths.launcher).toBe(join(dir, process.platform === 'win32' ? 'launcher.exe' : 'launcher'));
    expect(() => serviceSpec(paths)).toThrow(/launcher not found/);
    const ok = serviceSpec(paths, { exists: () => true });
    expect(ok.program).toBe(paths.launcher);
    // `launcher run` is a usage error: launchd and Task Scheduler start the launcher bare.
    expect(ok.args).toEqual([]);
  });
});

describe('runDaemonAction', () => {
  const mac = (dir: string, exec: ExecFn) => ({ platform: 'darwin' as const, home: dir, uid: 501, user: 'me', env: {}, exec });

  it('macOS: the first start writes the plist to LaunchAgents and bootstraps it; remove takes both copies away', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const { calls, exec } = recordingExec();
    const data = join(dir, 'data');
    const local = { ...spec, dataDir: data, logsDir: join(data, 'logs') };
    expect(await runDaemonAction('start', { dataDir: data, spec: local }, mac(dir, exec))).toBe('started (autostart on)');
    expect(readFileSync(launchdPlistPath(dir), 'utf8')).toBe(launchdPlist(local));
    expect(calls).toEqual([`launchctl bootout gui/501/${LAUNCHD_LABEL}`, `launchctl bootstrap gui/501 ${launchdPlistPath(dir)}`]);
    await runDaemonAction('remove', { dataDir: data }, mac(dir, exec));
    expect(existsSync(launchdPlistPath(dir))).toBe(false);
    expect(existsSync(disabledPlistPath(data))).toBe(false);
  });

  it('macOS: autostart off keeps the plist in the data dir, and start loads it from there', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const { calls, exec } = recordingExec();
    const data = join(dir, 'data');
    const local = { ...spec, dataDir: data, logsDir: join(data, 'logs') };
    await runDaemonAction('autostart-disable', { dataDir: data, spec: local }, mac(dir, exec));
    expect(existsSync(launchdPlistPath(dir))).toBe(false);
    expect(readFileSync(disabledPlistPath(data), 'utf8')).toBe(launchdPlist(local));
    calls.length = 0;
    expect(await runDaemonAction('restart', { dataDir: data, spec: local }, mac(dir, exec))).toBe('restarted (autostart off)');
    expect(calls.at(-1)).toBe(`launchctl bootstrap gui/501 ${disabledPlistPath(data)}`);
    expect(existsSync(launchdPlistPath(dir))).toBe(false);
    await runDaemonAction('autostart-enable', { dataDir: data, spec: local }, mac(dir, exec));
    expect(existsSync(launchdPlistPath(dir))).toBe(true);
    expect(existsSync(disabledPlistPath(data))).toBe(false);
  });

  it('macOS: stop boots the service out and keeps its registration', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const { calls, exec } = recordingExec();
    writeFileSync(join(dir, 'x'), '');
    expect(await runDaemonAction('stop', { dataDir: dir }, mac(dir, exec))).toBe('stopped');
    expect(calls).toEqual([`launchctl bootout gui/501/${LAUNCHD_LABEL}`]);
    const missing = recordingExec({ 'launchctl bootout': { code: 3, out: 'No such process' } });
    expect(await runDaemonAction('stop', { dataDir: dir }, mac(dir, missing.exec))).toBe('not running');
  });

  it('macOS: refuses to touch a plist gomfeed did not write', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    mkdirSync(join(dir, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(launchdPlistPath(dir), `<plist><string>${LAUNCHD_LABEL}</string></plist>`);
    const { calls, exec } = recordingExec();
    await expect(runDaemonAction('remove', { dataDir: join(dir, 'data') }, mac(dir, exec))).rejects.toThrow(/not written by gomfeed/);
    expect(calls).toEqual([]);
    expect(existsSync(launchdPlistPath(dir))).toBe(true);
  });

  it('macOS: status reads launchctl print and where the plist is', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const none = recordingExec({ 'launchctl print': { code: 113, out: 'not found' } });
    expect(daemonStatus(join(dir, 'data'), mac(dir, none.exec))).toEqual({ state: 'not set up', autostart: 'not set up' });
    const { exec } = recordingExec();
    await runDaemonAction('start', { dataDir: join(dir, 'data'), spec: { ...spec, dataDir: join(dir, 'data'), logsDir: join(dir, 'logs') } }, mac(dir, exec));
    const running = recordingExec({ 'launchctl print': { code: 0, out: 'gui/501/x = {\n\tstate = running\n}' } });
    expect(daemonStatus(join(dir, 'data'), mac(dir, running.exec))).toEqual({ state: 'running', autostart: 'on' });
    expect(daemonStatus(join(dir, 'data'), mac(dir, none.exec))).toEqual({ state: 'not running', autostart: 'on' });
  });

  it('Windows: registers a UTF-16 task file with schtasks, toggles the logon trigger and refuses a custom data dir', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const sch = fakeSchtasks();
    const local = { ...spec, dataDir: dir, logsDir: join(dir, 'logs') };
    const env = { platform: 'win32' as const, home: dir, uid: 0, user: 'me', env: {}, exec: sch.exec };
    expect(await runDaemonAction('start', { dataDir: dir, spec: local }, env)).toBe('started (autostart on)');
    const file = join(dir, 'service-task.xml');
    const bytes = readFileSync(file);
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(bytes.subarray(2).toString('utf16le')).toBe(windowsTaskXml(local, 'me'));
    expect(sch.calls.slice(1)).toEqual([`schtasks /End /TN ${WINDOWS_TASK}`, `schtasks /Create /TN ${WINDOWS_TASK} /XML ${file} /F`, `schtasks /Run /TN ${WINDOWS_TASK}`]);
    expect(daemonStatus(dir, env)).toEqual({ state: 'running', autostart: 'on' });
    await runDaemonAction('autostart-disable', { dataDir: dir, spec: local }, env);
    expect(sch.task()).not.toContain('<LogonTrigger>');
    expect(await runDaemonAction('restart', { dataDir: dir, spec: local }, env)).toBe('restarted (autostart off)');
    expect(daemonStatus(dir, env).autostart).toBe('off');
    await runDaemonAction('remove', { dataDir: dir }, env);
    expect(sch.task()).toBeNull();
    await expect(runDaemonAction('start', { dataDir: dir, spec: local }, { ...env, env: { GOMFEED_AGENT_HOME: dir } })).rejects.toThrow(/GOMFEED_AGENT_HOME/);
  });

  it('Windows: refuses a task of the same name it did not register', async () => {
    const sch = fakeSchtasks();
    sch.setTask('<Task><RegistrationInfo><Description>someone else</Description></RegistrationInfo></Task>');
    const env = { platform: 'win32' as const, home: '/h', uid: 0, user: 'me', env: {}, exec: sch.exec };
    await expect(runDaemonAction('remove', { dataDir: '/h' }, env)).rejects.toThrow(/not registered by gomfeed/);
    expect(sch.calls.some((c) => c.includes('/Delete'))).toBe(false);
  });

  it('reports a failing start and refuses unsupported platforms', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const sch = fakeSchtasks({ 'schtasks /Create': { code: 1, out: 'Access is denied.' } });
    await expect(runDaemonAction('start', { dataDir: dir, spec: { ...spec, dataDir: dir } }, { platform: 'win32', home: dir, uid: 0, user: 'me', env: {}, exec: sch.exec })).rejects.toThrow(/Access is denied/);
    const { exec } = recordingExec();
    await expect(runDaemonAction('stop', { dataDir: dir }, { platform: 'linux', home: dir, uid: 0, user: 'me', env: {}, exec })).rejects.toThrow(/no background service/);
    expect(() => daemonStatus(dir, { platform: 'linux', home: dir, uid: 0, user: 'me', env: {}, exec })).toThrow(expect.objectContaining({ hint: expect.stringMatching(/--foreground/) }));
  });
});

describe('draining a running agent before the service stops it', () => {
  /** A fake agent holding the lock until it has seen the drain request `exitAfter` times. */
  function fakeAgent(dir: string, exitAfter: number) {
    const lockFile = join(dir, 'agent.lock');
    const drainFile = join(dir, 'drain-request');
    const events: string[] = [];
    let seen = 0;
    writeFileSync(lockFile, '4242');
    const holder = () => {
      if (!existsSync(lockFile)) return null;
      if (existsSync(drainFile) && ++seen > exitAfter) {
        events.push('agent exited');
        return null;
      }
      return 4242;
    };
    const progress: string[] = [];
    return { events, progress, drain: { lockFile, drainFile, holder, sleep: async () => {}, pollMs: 5_000, progress: (m: string) => progress.push(m) } };
  }

  for (const platform of ['darwin', 'win32'] as const) {
    for (const action of ['restart', 'stop', 'remove'] as const) {
      it(`${platform} ${action}: asks the agent to finish and waits for the lock before stopping the service`, async () => {
        const { dir, cleanup } = tempDir();
        cleanups.push(cleanup);
        const agent = fakeAgent(dir, 4);
        const sch = fakeSchtasks();
        const local = { ...spec, dataDir: dir, logsDir: join(dir, 'logs') };
        if (platform === 'win32') sch.setTask(windowsTaskXml(local, 'me'));
        const exec: ExecFn = (cmd, args) => {
          agent.events.push([cmd, args[0]].join(' '));
          return platform === 'win32' ? sch.exec(cmd, args) : { code: 0, out: '' };
        };
        await runDaemonAction(action, { dataDir: dir, spec: local }, { platform, home: dir, uid: 501, user: 'me', env: {}, exec }, agent.drain);
        const stop = platform === 'darwin' ? 'launchctl bootout' : 'schtasks /End';
        expect(agent.events.indexOf('agent exited')).toBeGreaterThanOrEqual(0);
        expect(agent.events.indexOf('agent exited')).toBeLessThan(agent.events.indexOf(stop));
        expect(existsSync(agent.drain.drainFile)).toBe(false);
        expect(agent.progress[0]).toMatch(/pid 4242/);
        expect(agent.progress.at(-1)).toBe('the agent exited');
      });
    }
  }

  it('does nothing when no agent runs, and gives up after the timeout', async () => {
    const { dir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const progress: string[] = [];
    await drainRunningAgent({ lockFile: join(dir, 'agent.lock'), drainFile: join(dir, 'drain-request'), progress: (m) => progress.push(m) });
    expect(progress).toEqual([]);
    expect(existsSync(join(dir, 'drain-request'))).toBe(false);

    const stuck = { lockFile: join(dir, 'agent.lock'), drainFile: join(dir, 'drain-request'), holder: () => 7, sleep: async () => {}, timeoutMs: 60_000, pollMs: 1_000, progress: (m: string) => progress.push(m) };
    await drainRunningAgent(stuck);
    expect(progress[0]).toMatch(/pid 7/);
    expect(progress.filter((m) => m.startsWith('still waiting'))).toHaveLength(4);
    expect(progress.at(-1)).toMatch(/did not exit within 1 min; stopping it anyway/);
    expect(existsSync(stuck.drainFile)).toBe(false);
  });
});
