// `gomfeed run` (hidden; what the launcher starts) and `gomfeed daemon start --foreground`: poll the hub
// and run jobs until stopped. Exits with the codes the launcher reads (release-contract.ts).
import { existsSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AgentError, errorMessage } from '../agent-error.ts';
import { createCommandRunner, createSpawn } from '../command-runner.ts';
import { loadConfig, loadDeviceSecret, saveDeviceSecret } from '../config.ts';
import { createHubClient } from '../hub-client.ts';
import { acquireLock } from '../instance-lock.ts';
import { currentPlatform, releaseKeys, verifyTree } from '../integrity.ts';
import { openJournal } from '../journal.ts';
import type { AgentPaths } from '../paths.ts';
import { runPollLoop } from '../poll-loop.ts';
import { EXIT } from '../release-contract.ts';
import { createSelfUpdater } from '../self-update.ts';
import { AGENT_VERSION } from '../version.ts';
import { createWriteRunner } from '../write-adapters/index.ts';
import { log, printError } from './shared.ts';

/** After SIGTERM/SIGINT the process is gone within this, whatever is still pending. */
const SHUTDOWN_GRACE_MS = 950;

/**
 * A packaged agent checks its own version directory against the signed manifest before anything else.
 * The launcher checked it too; this catches a tree changed in between, or started without the launcher.
 */
function ownIntegrityFailure(paths: AgentPaths): string | null {
  if (!paths.packaged || !paths.versionDir) return null;
  if (basename(paths.versionDir) !== AGENT_VERSION) return `this is agent ${AGENT_VERSION} but it runs from ${paths.versionDir}`;
  try {
    verifyTree(paths.versionDir, { version: AGENT_VERSION, platform: currentPlatform() }, releaseKeys());
    return null;
  } catch (err) {
    return `${(err as { code?: string }).code ?? 'ERROR'}: ${errorMessage(err)}`;
  }
}

export async function cmdRun(paths: AgentPaths): Promise<number> {
  const integrity = ownIntegrityFailure(paths);
  if (integrity) {
    console.error(`INTEGRITY: ${paths.versionDir} does not match its signed manifest (${integrity}); refusing to start`);
    return EXIT.integrityFailed;
  }
  let config: ReturnType<typeof loadConfig>;
  let deviceSecret: string;
  let release: () => void;
  try {
    config = loadConfig(paths.configFile);
    deviceSecret = loadDeviceSecret(paths.credentialsFile);
    release = acquireLock(paths.lockFile);
  } catch (err) {
    // Not enrolled, or another agent holds the lock: not this version's fault, so the launcher must not count it.
    if (!(err instanceof AgentError)) throw err;
    printError(err);
    return EXIT.notReady;
  }
  // A request left from before this start was meant for the process that held the lock then.
  rmSync(paths.drainRequestFile, { force: true });
  const shutdown = new AbortController();
  let signals = 0;
  const onSignal = (sig: NodeJS.Signals) => {
    if (++signals > 1) process.exit(130);
    log(`${sig}: stopping`);
    shutdown.abort();
    // Whatever is still pending (a stuck socket, a child that ignores SIGTERM) must not hold the exit.
    setTimeout(() => {
      release();
      process.exit(0);
    }, SHUTDOWN_GRACE_MS).unref();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  try {
    const client = createHubClient({ hubUrl: config.hubUrl, credentials: () => ({ agentId: config.agentId, deviceSecret }) });
    // On shutdown the command host gets a short SIGTERM grace, well inside SHUTDOWN_GRACE_MS, so it never outlives
    // the agent: enough to send `Browser.close` to a Chrome it started. A Chrome that survives anyway keeps its job
    // marker, and the next job on that profile closes it.
    const runner = createCommandRunner({
      hostEntry: paths.commandHostEntry,
      browsersDir: paths.browsersDir,
      commandsEntry: paths.commandsEntry,
      spawn: createSpawn({ hardStop: shutdown.signal, log }),
    });
    log(`agent ${AGENT_VERSION} (${config.agentId}) polling ${config.hubUrl} with profiles ${config.profiles.join(', ')}; posting ${config.writes ? 'on' : 'off'}`);
    const outcome = await runPollLoop(
      {
        client,
        journal: openJournal(paths.journalFile),
        runner,
        writeRunner: createWriteRunner(runner),
        shotsDir: join(paths.dataDir, 'shots'),
        profiles: config.profiles,
        writes: writesSwitch(paths.configFile),
        version: AGENT_VERSION,
        rotateSecret: async (signal) => {
          const res = await client.rotate(signal);
          saveDeviceSecret(paths.credentialsFile, res.deviceSecret);
          deviceSecret = res.deviceSecret;
        },
        selfUpdate: paths.packaged ? createSelfUpdater({ paths, version: AGENT_VERSION, log }) : undefined,
        drainRequested: () => existsSync(paths.drainRequestFile),
        log,
      },
      shutdown.signal,
    );
    if (outcome === 'update') {
      log('stopped: restarting into the staged version');
      return EXIT.restartForUpdate;
    }
    log(outcome === 'revoked' ? 'stopped: this agent is no longer accepted by the hub' : outcome === 'drained' ? 'stopped: drained on request' : 'stopped');
    // Revoked exits 0 too: a supervisor restarting it would only be rejected again.
    return EXIT.stopped;
  } finally {
    release();
  }
}

/**
 * Asked before every poll and admission. A config that cannot be read turns posting off for that round
 * (fail closed); the warning is logged once until it reads again.
 */
function writesSwitch(file: string): () => boolean {
  let warned = false;
  return () => {
    try {
      const on = loadConfig(file).writes;
      warned = false;
      return on;
    } catch (err) {
      if (!warned) log(`cannot read the posting switch, treating it as off: ${errorMessage(err)}`);
      warned = true;
      return false;
    }
  };
}
