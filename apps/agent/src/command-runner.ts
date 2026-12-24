// The command host as a child process, one per command:
//   node <command host> --profile=<name> <site> <command> --k=v ... -f json [-- positional ...]
// It prints one JSON envelope and exits with the status the agent maps to an ErrorCode.
import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { isErrorCode, isReadWarningCode, type ErrorCode, type ReadWarningCode } from '@gomfeed/contracts/agent';
import { AgentError } from './agent-error.ts';

export interface SpawnResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The caller's signal fired; the child was killed and its output is incomplete. */
  aborted: boolean;
}
export interface SpawnOptions {
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}
export type SpawnFn = (cmd: string, args: string[], opts: SpawnOptions) => Promise<SpawnResult>;

/** Output beyond this is dropped; a feed envelope of 100 rows is far below it. */
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** How long a stopped child gets to exit on SIGTERM before it is killed outright: long enough for the host to close the Chrome it started (5 s grace). */
export const KILL_GRACE_MS = 8_000;

/** On the agent's own shutdown: just long enough for the host to send Chrome `Browser.close`, well inside `gomfeed run`'s exit grace. */
export const HARD_STOP_GRACE_MS = 600;

type ExecFileFn = (file: string, args: string[], callback: (err: Error | null) => void) => unknown;

export interface SpawnFactoryOptions {
  platform?: NodeJS.Platform;
  graceMs?: number;
  /** Runs `taskkill` on Windows; injectable for tests. */
  execFile?: ExecFileFn;
  log?: (msg: string) => void;
  /**
   * The agent's own shutdown. When it aborts, a running child gets SIGTERM and only `HARD_STOP_GRACE_MS`
   * before SIGKILL (taskkill at once on Windows): `gomfeed run` hard-exits shortly after a SIGTERM/SIGINT,
   * and a child still in a longer grace at that moment would outlive the agent as an orphan.
   */
  hardStop?: AbortSignal;
}

type KillOptions = Required<Pick<SpawnFactoryOptions, 'platform' | 'graceMs' | 'execFile'>> & { log?: (msg: string) => void };

/**
 * Stops `child` and everything it started; `force` shortens the SIGTERM grace to `HARD_STOP_GRACE_MS`. POSIX: SIGTERM, then SIGKILL after the grace. Windows has no
 * SIGTERM and `kill()` would leave grandchildren behind, so the whole tree goes at once with taskkill.
 */
export function terminateChild(child: ChildProcess, opts: KillOptions, force = false): void {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (exited()) return;
  if (opts.platform === 'win32') {
    if (child.pid === undefined) return;
    opts.execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], (err) => {
      if (err && !exited()) {
        opts.log?.(`taskkill of the command host (pid ${child.pid}) failed: ${err.message}`);
        child.kill();
      }
    });
    return;
  }
  child.kill('SIGTERM');
  const escalate = setTimeout(
    () => {
      if (!exited()) child.kill('SIGKILL');
    },
    force ? Math.min(HARD_STOP_GRACE_MS, opts.graceMs) : opts.graceMs,
  );
  child.once('exit', () => clearTimeout(escalate));
}

/**
 * Runs a child and collects its output. When `signal` aborts or the timeout hits, the child is stopped
 * (see `terminateChild`) and the promise settles only once it has exited, so the caller never starts
 * the next job while the previous one is still running.
 */
export function createSpawn(factory: SpawnFactoryOptions = {}): SpawnFn {
  const hardStop = factory.hardStop;
  const kill: KillOptions = {
    platform: factory.platform ?? process.platform,
    graceMs: factory.graceMs ?? KILL_GRACE_MS,
    execFile: factory.execFile ?? ((file: string, args: string[], cb: (err: Error | null) => void) => nodeExecFile(file, args, { windowsHide: true }, cb)),
    log: factory.log,
  };
  return (cmd, args, { env, timeoutMs, signal }) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true });
        return;
      }
      const child = nodeSpawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let aborted = false;
      let settled = false;
      const cleanup = () => {
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        hardStop?.removeEventListener('abort', onHardStop);
      };
      const finish = (exitCode: number | null) => {
        if (settled) return;
        cleanup();
        resolve({ exitCode, stdout, stderr, timedOut, aborted });
      };
      // A stopped child settles on `exit`: a grandchild that inherited the pipes may keep `close` from firing.
      const onAbort = () => {
        aborted = true;
        terminateChild(child, kill);
      };
      const onHardStop = () => {
        aborted = true;
        terminateChild(child, kill, true);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        terminateChild(child, kill);
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (hardStop?.aborted) onHardStop();
      else hardStop?.addEventListener('abort', onHardStop, { once: true });
      child.stdout.setEncoding('utf8').on('data', (d: string) => {
        if (stdout.length < MAX_OUTPUT_BYTES) stdout += d;
      });
      child.stderr.setEncoding('utf8').on('data', (d: string) => {
        if (stderr.length < MAX_OUTPUT_BYTES) stderr += d;
      });
      child.on('error', (err) => {
        if (settled) return;
        // `error` after a kill attempt (the process was already gone): it has exited either way.
        if (aborted || timedOut) return finish(null);
        cleanup();
        reject(err);
      });
      child.on('exit', (exitCode) => {
        if (aborted || timedOut) finish(exitCode);
      });
      child.on('close', (exitCode) => finish(exitCode));
    });
}

export const defaultSpawn: SpawnFn = createSpawn();

interface HostErrorBody {
  code?: string;
  message?: string;
  hint?: string;
}
interface Envelope {
  ok: boolean;
  data?: unknown;
  error?: HostErrorBody;
}

/** Whole stdout is the envelope; fall back to the last JSON line if something logged before it. */
export function parseEnvelope(stdout: string): Envelope | null {
  const tryParse = (s: string | undefined): Envelope | null => {
    if (!s) return null;
    try {
      const v: unknown = JSON.parse(s);
      return v !== null && typeof v === 'object' && typeof (v as { ok?: unknown }).ok === 'boolean' ? (v as Envelope) : null;
    } catch {
      return null;
    }
  };
  const trimmed = stdout.trim();
  return tryParse(trimmed) ?? tryParse(trimmed.split('\n').reverse().find((l) => l.trim().startsWith('{')));
}

/** The commands name the shared ErrorCode themselves: `SC_<ErrorCode>`. */
const SC_CODE = /^SC_([A-Z_]+)$/;

/**
 * Exit status + error envelope → ErrorCode; `null` means "no rows" (exit 66). A Chrome that is missing or
 * will not start is exit 78 (NEED_SETUP); a profile held by another command is `SC_BUSY`.
 */
export function mapHostExit(exitCode: number | null, err: HostErrorBody | undefined, stderr = ''): ErrorCode | null {
  const own = SC_CODE.exec(err?.code ?? '')?.[1];
  if (isErrorCode(own)) return own;
  const text = `${err?.code ?? ''} ${err?.message ?? ''} ${err?.hint ?? ''} ${stderr}`;
  if (/checkpoint/i.test(text)) return 'CHECKPOINT';
  switch (exitCode) {
    case 66:
      return null;
    case 75:
      return 'TIMEOUT';
    case 77:
      return 'NEED_LOGIN';
    case 78:
      return 'NEED_SETUP';
    default:
      return 'UPSTREAM_BROKEN';
  }
}

/** Why a run ended without rows, when the command said so (`SC_<ReadWarningCode>` with exit 66); null for a plain empty read. */
export function emptyReason(err: HostErrorBody | undefined): ReadWarningCode | null {
  const own = SC_CODE.exec(err?.code ?? '')?.[1];
  return isReadWarningCode(own) ? own : null;
}

/** The agent's own settings: a child never needs them, and the host gets its directories explicitly. */
const STRIPPED_ENV = ['GOMFEED_AGENT_HOME', 'AGENT_INSTALL_ROOT', 'AGENT_VERSION', 'GOMFEED_BROWSERS_DIR', 'GOMFEED_COMMANDS_ENTRY'];

export interface HostDirs {
  /** `<local>/browsers`: one Chrome data directory per profile. */
  browsersDir: string;
  /** The `browser-commands` entry the host loads its commands from. */
  commandsEntry: string;
}

/** The child's env: the agent's env minus its own settings, plus where the host finds profiles and commands. */
export function hostEnv(base: NodeJS.ProcessEnv, dirs: HostDirs): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of STRIPPED_ENV) delete env[k];
  env.GOMFEED_BROWSERS_DIR = dirs.browsersDir;
  env.GOMFEED_COMMANDS_ENTRY = dirs.commandsEntry;
  return env;
}

/**
 * A failed command run, with what the host itself said: write adapters need the raw envelope code and exit
 * status to tell "refused before anything was sent" from "may have been sent".
 */
export class CommandError extends AgentError {
  readonly hostCode: string | null;
  readonly exitCode: number | null;
  constructor(code: ErrorCode, message: string, hint: string | undefined, hostCode: string | null, exitCode: number | null) {
    super(code, message, hint);
    this.name = 'CommandError';
    this.hostCode = hostCode;
    this.exitCode = exitCode;
  }
}

/** Named options become `--name=value`; booleans are passed as "true"/"false", which the host coerces. */
export type CommandArgs = Record<string, string | number | boolean>;

export interface ReadRows {
  rows: Record<string, unknown>[];
  warnings: string[];
}

export interface CommandRunner {
  /**
   * Runs one command in Chrome profile `profile`; throws AgentError (CommandError when the host ran and
   * failed) with the mapped code. `positionals` go after `--`, so a text starting with "-" stays a value.
   */
  run(site: string, command: string, args: CommandArgs, profile: string, signal?: AbortSignal, positionals?: readonly string[]): Promise<ReadRows>;
}

export interface CommandRunnerOptions extends HostDirs {
  /** The command host script: `src/browser/command-host.ts` from source, `command-host.mjs` packaged. */
  hostEntry: string;
  spawn?: SpawnFn;
  baseEnv?: () => NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Rows beyond this are dropped with a warning (the hub accepts at most 100). */
  maxRows?: number;
}

const WARNING_MAX = 500;
const clip = (s: string) => (s.length > WARNING_MAX ? `${s.slice(0, WARNING_MAX - 1)}…` : s);

export function createCommandRunner(opts: CommandRunnerOptions): CommandRunner {
  const spawn = opts.spawn ?? defaultSpawn;
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const maxRows = opts.maxRows ?? 100;
  return {
    async run(site, command, args, profile, signal, positionals = []) {
      const argv = [opts.hostEntry, `--profile=${profile}`, site, command];
      // One token per option: a value starting with "-" can never be read as another flag.
      for (const [k, v] of Object.entries(args)) argv.push(`--${k}=${String(v)}`);
      argv.push('-f', 'json');
      if (positionals.length > 0) argv.push('--', ...positionals);
      const env = hostEnv((opts.baseEnv ?? (() => process.env))(), opts);
      const res = await spawn(process.execPath, argv, { env, timeoutMs, signal });
      if (res.aborted) throw new AgentError('INTERRUPTED', `${site} ${command} was stopped`);
      if (res.timedOut) throw new AgentError('TIMEOUT', `${site} ${command} timed out after ${timeoutMs / 1000}s`);
      const envelope = parseEnvelope(res.stdout);
      if (res.exitCode === 0 && envelope?.ok) {
        const data = Array.isArray(envelope.data) ? envelope.data : [];
        const warnings: string[] = [];
        const rows: Record<string, unknown>[] = [];
        for (const [i, row] of data.entries()) {
          if (row !== null && typeof row === 'object' && !Array.isArray(row)) rows.push(row as Record<string, unknown>);
          else warnings.push(`skipped row ${i}: not an object`);
        }
        if (rows.length > maxRows) {
          warnings.push(`kept the first ${maxRows} of ${rows.length} rows`);
          rows.length = maxRows;
        }
        return { rows, warnings: warnings.slice(0, 100).map(clip) };
      }
      const code = mapHostExit(res.exitCode, envelope?.error, res.stderr);
      if (code === null) {
        const reason = emptyReason(envelope?.error);
        return { rows: [], warnings: reason ? [reason] : [] };
      }
      const message = envelope?.error?.message ?? (res.stderr.trim().split('\n').at(-1) || `the command host exited with ${res.exitCode}`);
      throw new CommandError(code, clip(message), envelope?.error?.hint, envelope?.error?.code ?? null, res.exitCode);
    },
  };
}
