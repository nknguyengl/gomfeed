// `gomfeed daemon ...`: the background service that runs the agent (a LaunchAgent on macOS, a Scheduled
// Task on Windows), its autostart at login, and its logs.
import { AgentError } from '../agent-error.ts';
import { configExists, loadConfig } from '../config.ts';
import { lockHolder } from '../instance-lock.ts';
import type { AgentPaths } from '../paths.ts';
import { daemonStatus, drainRunningAgent, runDaemonAction, serviceSpec, type DaemonAction, type DrainOptions, type ServiceEnv } from '../service-install.ts';
import { AGENT_VERSION } from '../version.ts';
import { followLogs, serviceLogFiles, tailLogs } from './daemon-logs.ts';
import { cmdRun } from './run.ts';
import { args, USAGE } from './shared.ts';

const DEFAULT_LOG_LINES = 100;

export const drainOptions = (paths: AgentPaths): DrainOptions => ({ lockFile: paths.lockFile, drainFile: paths.drainRequestFile, progress: (msg) => console.log(msg) });

const hasService = (platform: NodeJS.Platform) => platform === 'darwin' || platform === 'win32';

/** A daemon that cannot log in would only fail and be restarted: refuse to start one before `gomfeed login`. */
function requireLogin(paths: AgentPaths): void {
  if (!configExists(paths.configFile)) throw new AgentError('NEED_SETUP', 'this machine is not logged in', 'run `gomfeed login` (or `gomfeed setup`) first');
  loadConfig(paths.configFile);
}

/** Runs a service action and prints its result line. */
export async function daemonAction(action: DaemonAction, paths: AgentPaths, env?: ServiceEnv): Promise<void> {
  const needsSpec = action === 'start' || action === 'restart' || action === 'autostart-enable' || action === 'autostart-disable';
  if (needsSpec) requireLogin(paths);
  const spec = needsSpec ? serviceSpec(paths) : null;
  console.log(await runDaemonAction(action, { dataDir: paths.dataDir, spec }, env, drainOptions(paths)));
}

/** Whether the background service is running now (an agent started by hand holds the lock too). */
export function daemonRunning(paths: AgentPaths, env?: ServiceEnv): boolean {
  if (!hasService(env?.platform ?? process.platform)) return false;
  return daemonStatus(paths.dataDir, env).state === 'running';
}

/**
 * After the config changed: restarts the background service when it runs (it lets the job in hand finish
 * first), so the agent reads the new config. An agent started by hand is only told about.
 */
export async function restartIfRunning(paths: AgentPaths, say: (line: string) => void, env?: ServiceEnv): Promise<void> {
  if (ownService(paths, env) && daemonStatus(paths.dataDir, env).state === 'running') {
    requireLogin(paths);
    say(await runDaemonAction('restart', { dataDir: paths.dataDir, spec: serviceSpec(paths) }, env, { ...drainOptions(paths), progress: say }));
    return;
  }
  if (lockHolder(paths.lockFile) !== null) say('the running agent still uses the previous profiles: restart it to use the new ones');
}

/**
 * Whether the service of this user is set up for this data dir. The service manager knows it by a fixed
 * name only, so another data dir (a test, a second agent) must never stop or restart it: on Windows one
 * with GOMFEED_AGENT_HOME set never is, on macOS its plist sits in this HOME or this data dir.
 */
function ownService(paths: AgentPaths, env?: ServiceEnv): boolean {
  const platform = env?.platform ?? process.platform;
  const vars = env?.env ?? process.env;
  return hasService(platform) && !(platform === 'win32' && vars.GOMFEED_AGENT_HOME?.trim()) && daemonStatus(paths.dataDir, env).autostart !== 'not set up';
}

/** `auth logout`: removes the service (it would fail without a login) after the agent finished its job. */
export async function stopForLogout(paths: AgentPaths, env?: ServiceEnv): Promise<void> {
  if (ownService(paths, env)) {
    await daemonAction('remove', paths, env);
    return;
  }
  await drainRunningAgent(drainOptions(paths));
}

function printStatus(paths: AgentPaths): void {
  const pid = lockHolder(paths.lockFile);
  if (hasService(process.platform)) {
    const s = daemonStatus(paths.dataDir);
    console.log(`daemon     ${s.state}`);
    console.log(`autostart  ${s.autostart === 'on' ? 'on (starts at login)' : s.autostart === 'off' ? 'off (starts with `gomfeed daemon start`)' : 'not set up'}`);
  } else {
    console.log(`daemon     no background service on ${process.platform}; use \`gomfeed daemon start --foreground\``);
  }
  console.log(`agent      ${pid === null ? 'not running' : `running (pid ${pid})`}`);
  console.log(`version    ${AGENT_VERSION}`);
  console.log(`login      ${configExists(paths.configFile) ? 'yes' : 'no: run `gomfeed login`'}`);
  console.log(`logs       ${paths.logsDir}`);
}

async function cmdLogs(argv: string[], paths: AgentPaths): Promise<void> {
  const { values, positionals } = args(argv, { follow: { type: 'boolean', short: 'f' }, lines: { type: 'string', short: 'n' } });
  if (positionals.length) throw new AgentError('BAD_INPUT', `unexpected argument "${positionals[0]}"`, USAGE);
  const count = values.lines === undefined ? DEFAULT_LOG_LINES : Number(values.lines);
  if (!Number.isInteger(count) || count < 0) throw new AgentError('BAD_INPUT', '--lines must be a whole number', USAGE);
  const files = serviceLogFiles(paths.logsDir);
  const lines = tailLogs(files, count);
  if (lines.length === 0 && !values.follow) console.log(`no daemon logs yet in ${paths.logsDir}`);
  for (const line of lines) console.log(line);
  if (!values.follow) return;
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    await followLogs(files, (line) => console.log(line), stop.signal);
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

export async function cmdDaemon(argv: string[], paths: AgentPaths): Promise<number> {
  const [sub, ...rest] = argv;
  switch (sub) {
    case 'start': {
      const { values, positionals } = args(rest, { foreground: { type: 'boolean' } });
      if (positionals.length) throw new AgentError('BAD_INPUT', `unexpected argument "${positionals[0]}"`, USAGE);
      if (values.foreground) {
        requireLogin(paths);
        return cmdRun(paths);
      }
      await daemonAction('start', paths);
      return 0;
    }
    case 'stop':
    case 'restart':
    case 'remove':
      if (rest.length) throw new AgentError('BAD_INPUT', `\`daemon ${sub}\` takes no arguments`, USAGE);
      await daemonAction(sub, paths);
      return 0;
    case 'status':
      if (rest.length) throw new AgentError('BAD_INPUT', '`daemon status` takes no arguments', USAGE);
      printStatus(paths);
      return 0;
    case 'logs':
      await cmdLogs(rest, paths);
      return 0;
    case 'autostart': {
      const [what, ...extra] = rest;
      if (extra.length || (what !== 'enable' && what !== 'disable' && what !== 'status')) throw new AgentError('BAD_INPUT', 'expected: daemon autostart enable|disable|status', USAGE);
      if (what === 'status') {
        if (!hasService(process.platform)) throw new AgentError('NEED_SETUP', `no background service on ${process.platform}`);
        const { autostart } = daemonStatus(paths.dataDir);
        console.log(autostart === 'on' ? 'on: the agent starts at login' : autostart === 'off' ? 'off: the agent starts only with `gomfeed daemon start`' : 'not set up: run `gomfeed daemon start`');
        return 0;
      }
      await daemonAction(what === 'enable' ? 'autostart-enable' : 'autostart-disable', paths);
      return 0;
    }
    default:
      throw new AgentError('BAD_INPUT', sub ? `unknown daemon command "${sub}"` : 'expected: daemon start|stop|restart|status|remove|logs|autostart', USAGE);
  }
}
