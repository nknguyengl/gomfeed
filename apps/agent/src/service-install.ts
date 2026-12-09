// `gomfeed daemon ...`: the background agent as a per-user LaunchAgent on macOS and a Scheduled Task on
// Windows. The service starts `<install>/launcher run` (the launcher restarts the agent; the agent never
// respawns itself); an agent running from source starts `node <repo>/apps/agent/src/main.ts run` instead.
// Autostart on macOS is where the plist lives: in ~/Library/LaunchAgents it loads at login, in
// `<data>/service/` it is only loaded by `daemon start`. On Windows it is the task's logon trigger.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError } from './agent-error.ts';
import { lockHolder } from './instance-lock.ts';
import type { AgentPaths } from './paths.ts';

export const LAUNCHD_LABEL = 'com.gomfeed.agent';
export const WINDOWS_TASK = 'GomfeedAgent';

export type DaemonAction = 'start' | 'stop' | 'restart' | 'remove' | 'autostart-enable' | 'autostart-disable';
export type ExecFn = (cmd: string, args: string[]) => { code: number | null; out: string };

export interface ServiceSpec {
  program: string;
  args: string[];
  workingDir: string;
  dataDir: string;
  logsDir: string;
}

const defaultExec: ExecFn = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trim() };
};

/**
 * The command the OS service runs. Paths are resolved through symlinks: version-manager shims vanish after
 * reboot.
 */
export function serviceSpec(paths: AgentPaths, opts: { node?: string; mainScript?: string; exists?: (p: string) => boolean } = {}): ServiceSpec {
  const base = { dataDir: paths.dataDir, logsDir: paths.logsDir };
  const exists = opts.exists ?? existsSync;
  if (!paths.packaged || !paths.launcher) {
    const main = opts.mainScript ?? resolve(dirname(fileURLToPath(import.meta.url)), 'main.ts');
    return { ...base, program: opts.node ?? realpathSync(process.execPath), args: [realpathSync(main), 'run'], workingDir: paths.dataDir };
  }
  if (!exists(paths.launcher)) throw new AgentError('NEED_SETUP', `launcher not found at ${paths.launcher}`, 'install gomfeed again');
  // The launcher's service mode takes no arguments; it starts `agent.mjs run` itself.
  return { ...base, program: paths.launcher, args: [], workingDir: dirname(paths.launcher) };
}

/** Marks a plist this agent wrote; `daemon` never changes or removes one without it. */
export const PLIST_MARKER = '<!-- written by gomfeed -->';
/** The task description that marks a Scheduled Task this agent registered. */
const TASK_DESCRIPTION = 'Gomfeed agent';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function launchdPlist(spec: ServiceSpec): string {
  const args = [spec.program, ...spec.args].map((a) => `    <string>${xml(a)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
${PLIST_MARKER}
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(spec.workingDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>GOMFEED_AGENT_HOME</key>
    <string>${xml(spec.dataDir)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ExitTimeOut</key>
  <integer>30</integer>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(join(spec.logsDir, 'service.out.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(join(spec.logsDir, 'service.err.log'))}</string>
</dict>
</plist>
`;
}

/** Windows command-line quoting for the <Arguments> element. */
const winQuote = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);

/** Written as UTF-16LE with BOM by the installer: schtasks rejects some UTF-8 task files. */
export function windowsTaskXml(spec: ServiceSpec, userId: string, autostart = true): string {
  const trigger = autostart
    ? `
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xml(userId)}</UserId>
    </LogonTrigger>
  </Triggers>`
    : '';
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${TASK_DESCRIPTION}</Description>
  </RegistrationInfo>${trigger}
  <Principals>
    <Principal id="Author">
      <UserId>${xml(userId)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Hidden>true</Hidden>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(spec.program)}</Command>
${spec.args.length ? `      <Arguments>${xml(spec.args.map(winQuote).join(' '))}</Arguments>\n` : ''}      <WorkingDirectory>${xml(spec.workingDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

export interface ServiceEnv {
  platform: NodeJS.Platform;
  home: string;
  uid: number;
  user: string;
  env: NodeJS.ProcessEnv;
  exec: ExecFn;
}

const defaultEnv = (): ServiceEnv => ({
  platform: process.platform,
  home: homedir(),
  uid: process.getuid?.() ?? 0,
  user: userInfo().username,
  env: process.env,
  exec: defaultExec,
});

function must(r: { code: number | null; out: string }, what: string): string {
  if (r.code !== 0) throw new AgentError('NEED_SETUP', `${what} failed (${r.code}): ${r.out}`);
  return r.out;
}

const write = (file: string, content: string | Buffer) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

export interface DrainOptions {
  lockFile: string;
  drainFile: string;
  progress: (msg: string) => void;
  holder?: (lockFile: string) => number | null;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
}

const DRAIN_TIMEOUT_MS = 10 * 60_000;
const DRAIN_POLL_MS = 1_000;
const DRAIN_PROGRESS_MS = 15_000;

/**
 * Asks a running agent to hand over its results and exit, and waits for it: stopping the service kills
 * the process (Windows sends no signal at all), which would cut a job short. A running job is finished
 * first. After the timeout the service is stopped anyway.
 */
export async function drainRunningAgent(o: DrainOptions): Promise<void> {
  const holder = o.holder ?? ((file: string) => lockHolder(file));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = o.timeoutMs ?? DRAIN_TIMEOUT_MS;
  const pollMs = o.pollMs ?? DRAIN_POLL_MS;
  const pid = holder(o.lockFile);
  if (pid === null) return;
  write(o.drainFile, `${new Date().toISOString()}\n`);
  o.progress(`asked the running agent (pid ${pid}) to finish its current job and exit; waiting up to ${Math.round(timeoutMs / 60_000)} min`);
  try {
    let waited = 0;
    let reported = 0;
    while (holder(o.lockFile) !== null) {
      if (waited >= timeoutMs) {
        o.progress(`the agent did not exit within ${Math.round(timeoutMs / 60_000)} min; stopping it anyway`);
        return;
      }
      await sleep(pollMs);
      waited += pollMs;
      if (waited - reported >= DRAIN_PROGRESS_MS) {
        reported = waited;
        o.progress(`still waiting for the agent to exit (${Math.round(waited / 1000)}s)`);
      }
    }
    o.progress('the agent exited');
  } finally {
    rmSync(o.drainFile, { force: true });
  }
}

export const launchdPlistPath = (home: string) => join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
/** Where the plist waits while autostart is off: loaded by `daemon start`, not at login. */
export const disabledPlistPath = (dataDir: string) => join(dataDir, 'service', `${LAUNCHD_LABEL}.plist`);

export type Autostart = 'on' | 'off' | 'not set up';

export interface DaemonStatus {
  /** The service manager's view: `running`, `not running`, `not set up`, or its own state word. */
  state: string;
  autostart: Autostart;
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** A plist file this agent may change: missing, or written by it. */
function ownPlist(file: string): boolean {
  const text = readText(file);
  if (text === null) return true;
  if (text.includes(PLIST_MARKER) && text.includes(`<string>${LAUNCHD_LABEL}</string>`)) return true;
  throw new AgentError('NEED_SETUP', `${file} was not written by gomfeed; leaving it alone`, 'remove it yourself if it is not needed');
}

/** The registered task's XML, or null when there is none. Refuses a task of the same name it did not register. */
function ownTask(exec: ExecFn): string | null {
  const r = exec('schtasks', ['/Query', '/TN', WINDOWS_TASK, '/XML']);
  if (r.code !== 0) return null;
  if (!r.out.includes(`<Description>${TASK_DESCRIPTION}</Description>`)) {
    throw new AgentError('NEED_SETUP', `the scheduled task ${WINDOWS_TASK} was not registered by gomfeed; leaving it alone`, 'remove it in Task Scheduler if it is not needed');
  }
  return r.out;
}

const unsupported = (platform: string) =>
  new AgentError('NEED_SETUP', `no background service on ${platform}`, 'run `gomfeed daemon start --foreground` under your own supervisor (systemd --user, for example)');

export function daemonStatus(dataDir: string, env: ServiceEnv = defaultEnv()): DaemonStatus {
  const { exec } = env;
  if (env.platform === 'darwin') {
    const enabled = existsSync(launchdPlistPath(env.home));
    const disabled = existsSync(disabledPlistPath(dataDir));
    const autostart: Autostart = enabled ? 'on' : disabled ? 'off' : 'not set up';
    const r = exec('launchctl', ['print', `gui/${env.uid}/${LAUNCHD_LABEL}`]);
    const state = r.code === 0 ? (r.out.match(/^\s*state = (.+)$/m)?.[1] ?? 'loaded') : autostart === 'not set up' ? 'not set up' : 'not running';
    return { state, autostart };
  }
  if (env.platform === 'win32') {
    const task = ownTask(exec);
    if (task === null) return { state: 'not set up', autostart: 'not set up' };
    // schtasks translates its Status column on a localized Windows; the ScheduledTask State enum
    // (Ready, Running, Disabled, Queued) reads the same in every language.
    const r = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-ScheduledTask -TaskName '${WINDOWS_TASK}').State`]);
    const state = (r.code === 0 && r.out.trim().toLowerCase()) || 'registered';
    return { state, autostart: task.includes('<LogonTrigger>') ? 'on' : 'off' };
  }
  throw unsupported(env.platform);
}

/**
 * Returns a human-readable result line. `spec` is needed by `start`, `restart` and the autostart actions.
 * With `drain`, everything that stops the agent first lets it finish its job (see drainRunningAgent).
 */
export async function runDaemonAction(action: DaemonAction, where: { dataDir: string; spec?: ServiceSpec | null }, env: ServiceEnv = defaultEnv(), drain?: DrainOptions): Promise<string> {
  const { exec } = env;
  const needSpec = (): ServiceSpec => {
    if (!where.spec) throw new AgentError('BAD_INPUT', `daemon ${action} needs a service spec`);
    return where.spec;
  };
  const drained = async () => {
    if (drain) await drainRunningAgent(drain);
  };

  if (env.platform === 'darwin') {
    const enabledFile = launchdPlistPath(env.home);
    const disabledFile = disabledPlistPath(where.dataDir);
    const target = `gui/${env.uid}/${LAUNCHD_LABEL}`;
    ownPlist(enabledFile);
    ownPlist(disabledFile);
    const place = (file: string, other: string) => {
      write(file, launchdPlist(needSpec()));
      rmSync(other, { force: true });
    };
    switch (action) {
      case 'start':
      case 'restart': {
        const spec = needSpec();
        // Autostart stays as it was; the first start turns it on.
        const off = existsSync(disabledFile) && !existsSync(enabledFile);
        mkdirSync(spec.logsDir, { recursive: true });
        if (off) place(disabledFile, enabledFile);
        else place(enabledFile, disabledFile);
        await drained();
        exec('launchctl', ['bootout', target]); // not loaded is fine
        must(exec('launchctl', ['bootstrap', `gui/${env.uid}`, off ? disabledFile : enabledFile]), 'launchctl bootstrap');
        return `${action === 'start' ? 'started' : 'restarted'} (autostart ${off ? 'off' : 'on'})`;
      }
      case 'stop': {
        await drained();
        const r = exec('launchctl', ['bootout', target]);
        return r.code === 0 ? 'stopped' : 'not running';
      }
      case 'remove':
        await drained();
        exec('launchctl', ['bootout', target]);
        rmSync(enabledFile, { force: true });
        rmSync(disabledFile, { force: true });
        return 'removed the background service';
      case 'autostart-enable':
        place(enabledFile, disabledFile);
        return `autostart on: starts at login (${enabledFile})`;
      case 'autostart-disable':
        place(disabledFile, enabledFile);
        return 'autostart off: starts only with `gomfeed daemon start`';
    }
  }

  if (env.platform === 'win32') {
    const existing = ownTask(exec);
    const register = (autostart: boolean) => {
      const spec = needSpec();
      // A Scheduled Task cannot carry environment variables; the service would use another data dir.
      if (env.env.GOMFEED_AGENT_HOME?.trim()) {
        throw new AgentError('NEED_SETUP', 'GOMFEED_AGENT_HOME is set, but the Windows service cannot pass it on', 'unset it and log in again in the default data dir');
      }
      const file = join(spec.dataDir, 'service-task.xml');
      write(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(windowsTaskXml(spec, env.user, autostart), 'utf16le')]));
      return file;
    };
    switch (action) {
      case 'start':
      case 'restart': {
        const autostart = existing === null || existing.includes('<LogonTrigger>');
        const file = register(autostart);
        await drained();
        exec('schtasks', ['/End', '/TN', WINDOWS_TASK]); // a running instance would make /Run a no-op
        must(exec('schtasks', ['/Create', '/TN', WINDOWS_TASK, '/XML', file, '/F']), 'schtasks /Create');
        must(exec('schtasks', ['/Run', '/TN', WINDOWS_TASK]), 'schtasks /Run');
        return `${action === 'start' ? 'started' : 'restarted'} (autostart ${autostart ? 'on' : 'off'})`;
      }
      case 'stop':
        if (existing === null) return 'not running';
        await drained();
        exec('schtasks', ['/End', '/TN', WINDOWS_TASK]);
        return 'stopped';
      case 'remove':
        if (existing === null) return 'removed the background service';
        await drained();
        exec('schtasks', ['/End', '/TN', WINDOWS_TASK]);
        exec('schtasks', ['/Delete', '/TN', WINDOWS_TASK, '/F']);
        return 'removed the background service';
      case 'autostart-enable':
      case 'autostart-disable': {
        const on = action === 'autostart-enable';
        must(exec('schtasks', ['/Create', '/TN', WINDOWS_TASK, '/XML', register(on), '/F']), 'schtasks /Create');
        return on ? 'autostart on: starts at logon' : 'autostart off: starts only with `gomfeed daemon start`';
      }
    }
  }

  throw unsupported(env.platform);
}
