// What the agent and the launcher agree on: exit codes, file names in the update area, environment and
// the launcher state file. `test/fixtures/release/contract.json` mirrors this; both sides assert it.
import { z } from 'zod';

/** Exit codes of `gomfeed run` as the launcher reads them. Any other code, or death by a signal, is a crash. */
export const EXIT = {
  /** Normal stop, revoked, or drained on request: the launcher exits 0 and the OS does not restart it. */
  stopped: 0,
  /** The agent's own integrity check failed: the launcher marks the version bad and rolls back at once. */
  integrityFailed: 65,
  /** Restart for update: the version to switch to is in `<updates>/next`. */
  restartForUpdate: 75,
  /** Not ready (not enrolled, or another agent holds the lock): never counted against the version. */
  notReady: 78,
} as const;

/** Names inside `<local>/updates`. Only the launcher writes `current`, `previous` and the state file. */
export const UPDATE_FILES = {
  versionsDir: 'versions',
  current: 'current',
  previous: 'previous',
  next: 'next',
  launcherState: 'launcher-state.json',
  rollbackAck: 'rollback-ack',
  launcherLock: 'launcher.lock',
  stagingPrefix: 'staging-',
} as const;

/** Names inside the data dir. */
export const DATA_FILES = {
  agentLock: 'agent.lock',
  drainRequest: 'drain-request',
} as const;

/** Environment the launcher sets for the agent it starts. */
export const LAUNCHER_ENV = {
  installRoot: 'AGENT_INSTALL_ROOT',
  version: 'AGENT_VERSION',
  home: 'GOMFEED_AGENT_HOME',
} as const;

/** A crash within this many seconds of the start counts as a failed start. */
export const STARTUP_WINDOW_SECONDS = 120;
/** Failed starts in a row after which the launcher marks the version bad and rolls back. */
export const BOOT_FAILURE_LIMIT = 3;

export const LastRollback = z.object({
  from: z.string(),
  to: z.string(),
  reason: z.string(),
  at: z.string(),
});
export type LastRollback = z.infer<typeof LastRollback>;

/**
 * `<updates>/launcher-state.json`, written by the launcher (temp file, then rename). The agent only reads
 * it and tolerates fields it does not know; a field it cannot read counts as absent.
 */
export const LauncherState = z.looseObject({
  schema: z.literal(1),
  bad: z.array(z.string()).catch([]),
  bootFailures: z.object({ version: z.string(), count: z.number().int().nonnegative() }).nullable().catch(null),
  lastRollback: LastRollback.nullable().catch(null),
});
export type LauncherState = z.infer<typeof LauncherState>;

export const EMPTY_LAUNCHER_STATE: LauncherState = { schema: 1, bad: [], bootFailures: null, lastRollback: null };
