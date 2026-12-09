// Self-update of a packaged agent: fetch the signed release index, download the archive for this platform,
// verify it end to end and stage it for the launcher. Nothing here ever touches the read-only install root;
// the launcher re-verifies the staged tree before it runs it.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, openSync, closeSync, readFileSync, readdirSync, renameSync, rmSync, writeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { AgentHello } from '@gomfeed/contracts/agent';
import { AgentError, errorMessage } from './agent-error.ts';
import { writeFileAtomic } from './config.ts';
import { ReleaseIndex, currentPlatform, isSafeRelativePath, releaseBaseUrl, releaseKeys, verifyDetached, verifyTree } from './integrity.ts';
import type { AgentPaths } from './paths.ts';
import { EMPTY_LAUNCHER_STATE, LauncherState, UPDATE_FILES, type LastRollback } from './release-contract.ts';
import { compareVersions, isBelow } from './version.ts';

export type CheckOutcome = 'staged' | 'none' | 'failed';
export type UpdateFailure = NonNullable<AgentHello['updateFailure']>;

export interface SelfUpdater {
  /**
   * Called while the hub's minVersion is above ours. `staged`: a verified newer version is in
   * `<updates>/versions/<v>` and named in `<updates>/next`; exit for update. Calls inside the hold time
   * after the previous attempt return its outcome without doing anything.
   */
  check(minVersion: string, signal: AbortSignal): Promise<CheckOutcome>;
  /**
   * `gomfeed update`: stages the newest signed release now, whatever the hub's minimum and without the hold
   * times. Resolves `staged` with its version, or `none` with the reason; a download or verification failure
   * rejects with its message.
   */
  checkLatest(signal: AbortSignal): Promise<{ outcome: 'staged' | 'none'; version: string | null; detail: string }>;
  /** Removes staging leftovers and versions no pointer names. Once per process; call it between jobs. */
  cleanup(signal: AbortSignal): Promise<void>;
  /** The launcher's last rollback while it is not acknowledged yet, as the hub wants it. */
  pendingRollbackReport(): UpdateFailure | null;
  ackRollbackReport(at: string): void;
}

export interface SelfUpdaterOptions {
  paths: Pick<AgentPaths, 'packaged' | 'updatesDir'>;
  version: string;
  log: (msg: string) => void;
  platform?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Defaults to the keys pinned at build time. */
  keys?: readonly string[];
  /** Defaults to the URL set at build time or in GOMFEED_RELEASE_URL. */
  baseUrl?: string | null;
  /** Absolute path of the system tar; never looked up on PATH. */
  tar?: string;
}

const INDEX_MAX_BYTES = 64 * 1024;
const INDEX_TIMEOUT_MS = 30_000;
const NONE_HOLD_MS = 60 * 60_000;
const FAILURE_HOLDS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];
const INDEX_FILE = 'index.json';

export const systemTar = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string =>
  platform === 'win32' ? join(env.SystemRoot?.trim() || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';

/** A rejection the caller logs and reports as `failed`; anything else is unexpected and logged as such. */
class UpdateError extends Error {}

const readPointer = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
};

/** The launcher's state file, or the empty state when it is missing or unreadable. */
export function readLauncherState(updatesDir: string): LauncherState {
  try {
    const parsed = LauncherState.safeParse(JSON.parse(readFileSync(join(updatesDir, UPDATE_FILES.launcherState), 'utf8')));
    return parsed.success ? parsed.data : EMPTY_LAUNCHER_STATE;
  } catch {
    return EMPTY_LAUNCHER_STATE;
  }
}

/** The last rollback unless `rollback-ack` already names it. */
export function unackedRollback(updatesDir: string): LastRollback | null {
  const last = readLauncherState(updatesDir).lastRollback;
  if (!last) return null;
  return readPointer(join(updatesDir, UPDATE_FILES.rollbackAck)) === last.at ? null : last;
}

/** Reads a whole response body, refusing more than `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new UpdateError(`response of ${declared} bytes is over the ${max} byte limit`);
  const chunks: Buffer[] = [];
  let total = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      total += chunk.byteLength;
      if (total > max) throw new UpdateError(`response is over the ${max} byte limit`);
      chunks.push(Buffer.from(chunk));
    }
  }
  return Buffer.concat(chunks);
}

const run = (file: string, args: string[], signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { signal, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) reject(new UpdateError(`${file} failed: ${String(stderr).trim().slice(0, 300) || err.message}`));
      else resolve();
    });
  });

const removeQuietly = (path: string): string | null => {
  try {
    rmSync(path, { recursive: true, force: true });
    return null;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? errorMessage(err);
  }
};

export function createSelfUpdater(opts: SelfUpdaterOptions): SelfUpdater {
  const { paths, version, log } = opts;
  const platform = opts.platform ?? currentPlatform();
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const tar = opts.tar ?? systemTar();
  const U = paths.updatesDir;
  const versionsDir = join(U, UPDATE_FILES.versionsDir);

  let holdUntil = 0;
  let last: CheckOutcome = 'none';
  let failures = 0;
  let cleaned = false;
  const said = new Set<string>();
  const once = (msg: string) => {
    if (said.has(msg)) return;
    said.add(msg);
    log(msg);
  };

  const keys = (): readonly string[] => opts.keys ?? releaseKeys();
  const baseUrl = (): string | null => (opts.baseUrl !== undefined ? opts.baseUrl : releaseBaseUrl());

  const finish = (outcome: CheckOutcome): CheckOutcome => {
    last = outcome;
    if (outcome === 'failed') holdUntil = now() + FAILURE_HOLDS_MS[Math.min(failures++, FAILURE_HOLDS_MS.length - 1)]!;
    else if (outcome === 'none') {
      failures = 0;
      holdUntil = now() + NONE_HOLD_MS;
    } else failures = 0;
    return outcome;
  };

  const get = async (url: string, signal: AbortSignal): Promise<Response> => {
    const res = await doFetch(url, { signal, redirect: 'error' });
    if (!res.ok) {
      await res.body?.cancel();
      throw new UpdateError(`${url} answered ${res.status}`);
    }
    return res;
  };

  const fetchIndex = async (base: string, signal: AbortSignal): Promise<ReleaseIndex> => {
    const timed = AbortSignal.any([signal, AbortSignal.timeout(INDEX_TIMEOUT_MS)]);
    const [bytes, sig] = await Promise.all([
      get(new URL(INDEX_FILE, base).href, timed).then((r) => readCapped(r, INDEX_MAX_BYTES)),
      get(new URL(`${INDEX_FILE}.sig`, base).href, timed).then((r) => readCapped(r, INDEX_MAX_BYTES)),
    ]);
    if (!verifyDetached(bytes, sig, keys())) throw new UpdateError('the release index signature does not verify against a pinned key');
    let doc: unknown;
    try {
      doc = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new UpdateError('the release index is not JSON');
    }
    const parsed = ReleaseIndex.safeParse(doc);
    if (!parsed.success) throw new UpdateError('the release index does not match its schema');
    return parsed.data;
  };

  /** Streams the archive to `file`, hashing as it goes; refuses more bytes than the index announced. */
  const download = async (url: string, file: string, entry: { sha256: string; size: number }, signal: AbortSignal) => {
    const res = await get(url, signal);
    const hash = createHash('sha256');
    let total = 0;
    const fd = openSync(file, 'wx');
    try {
      if (res.body) {
        for await (const chunk of res.body) {
          total += chunk.byteLength;
          if (total > entry.size) throw new UpdateError(`the archive is larger than the ${entry.size} bytes the index announced`);
          hash.update(chunk);
          writeSync(fd, chunk);
        }
      }
    } finally {
      closeSync(fd);
    }
    if (total !== entry.size) throw new UpdateError(`the archive has ${total} bytes, the index announced ${entry.size}`);
    if (hash.digest('hex') !== entry.sha256) throw new UpdateError('the archive hash does not match the signed index');
  };

  /** What the latest attempt said, for `checkLatest`'s answer. */
  let lastNote = '';
  const note = (msg: string) => {
    lastNote = msg;
    log(msg);
  };
  let lastTarget: string | null = null;

  const stageNext = (target: string) => {
    writeFileAtomic(join(U, UPDATE_FILES.next), `${target}\n`);
    log(`agent ${target} is staged; restarting to switch to it`);
  };

  /** `minVersion` null: any newer release, without the hub's gate. */
  const attempt = async (minVersion: string | null, signal: AbortSignal): Promise<CheckOutcome> => {
    lastTarget = null;
    lastNote = '';
    const pinned = keys();
    if (pinned.length === 0) {
      lastNote = 'self-update is off: this build pins no release public key; install a newer version with the installer';
      once(lastNote);
      return 'none';
    }
    const base = baseUrl();
    if (!base) {
      lastNote = 'self-update is off: this build has no release URL; install a newer version with the installer';
      once(lastNote);
      return 'none';
    }
    const index = await fetchIndex(base, signal);
    const entry = index.platforms[platform as keyof typeof index.platforms];
    const target = index.version;
    lastTarget = target;
    if (!entry) {
      note(`release ${target} has no build for ${platform}`);
      return 'none';
    }
    const order = compareVersions(target, version);
    if (order === null) throw new UpdateError(`cannot compare release ${target} with ${version}`);
    if (order <= 0) {
      if (order < 0) note(`release index offers ${target}, older than this agent ${version}; refusing to go back`);
      else note(`no release newer than ${version} is published yet`);
      return 'none';
    }
    if (readLauncherState(U).bad.includes(target)) {
      note(`release ${target} failed on this machine before; waiting for a newer one`);
      return 'none';
    }
    if (minVersion !== null && isBelow(target, minVersion)) {
      note(`the newest release ${target} is still below the hub's minimum ${minVersion}; waiting for a newer one`);
      return 'none';
    }
    if (!isSafeRelativePath(entry.archive)) throw new UpdateError(`the index names an unsafe archive path: ${entry.archive}`);
    const archiveUrl = new URL(entry.archive, base).href;
    if (!archiveUrl.startsWith(base)) throw new UpdateError(`the archive ${entry.archive} is outside the release URL`);

    const final = join(versionsDir, target);
    if (existsSync(final)) {
      try {
        verifyTree(final, { version: target, platform }, pinned);
        stageNext(target);
        return 'staged';
      } catch (err) {
        log(`a previous download of ${target} does not verify (${errorMessage(err)}); downloading it again`);
        rmSync(final, { recursive: true, force: true });
      }
    }

    mkdirSync(versionsDir, { recursive: true });
    const staging = join(U, `${UPDATE_FILES.stagingPrefix}${target}-${randomBytes(6).toString('hex')}`);
    const archive = `${staging}.tar.gz`;
    try {
      log(`downloading agent ${target} (${Math.round(entry.size / 1024 / 1024)} MB)`);
      await download(archiveUrl, archive, entry, signal);
      mkdirSync(staging);
      await run(tar, ['-xzf', archive, '-C', staging], signal);
      rmSync(archive, { force: true });
      try {
        verifyTree(staging, { version: target, platform }, pinned);
      } catch (err) {
        throw new UpdateError(`the downloaded ${target} does not verify: ${errorMessage(err)}`);
      }
      renameSync(staging, final);
      stageNext(target);
      return 'staged';
    } finally {
      rmSync(archive, { force: true });
      rmSync(staging, { recursive: true, force: true });
    }
  };

  const clearStaging = () => {
    try {
      for (const name of readdirSync(U)) if (name.startsWith(UPDATE_FILES.stagingPrefix)) removeQuietly(join(U, name));
    } catch {
      // nothing to clear
    }
  };

  return {
    async check(minVersion, signal) {
      if (!paths.packaged) {
        once('this agent runs from source; update it with git');
        return 'none';
      }
      if (now() < holdUntil) return last;
      try {
        return finish(await attempt(minVersion, signal));
      } catch (err) {
        if (signal.aborted) return 'none';
        if ((err as NodeJS.ErrnoException).code === 'ENOSPC') {
          clearStaging();
          log('self-update failed: the disk is full');
        } else log(`self-update failed: ${errorMessage(err)}`);
        return finish('failed');
      }
    },

    async checkLatest(signal) {
      if (!paths.packaged) return { outcome: 'none', version: null, detail: 'this agent runs from source; update it with git' };
      try {
        const outcome = await attempt(null, signal);
        return outcome === 'staged' ? { outcome, version: lastTarget, detail: `${lastTarget} is staged` } : { outcome: 'none', version: lastTarget, detail: lastNote };
      } catch (err) {
        const full = (err as NodeJS.ErrnoException).code === 'ENOSPC';
        if (full) clearStaging();
        throw new AgentError('UPSTREAM_BROKEN', `update failed: ${full ? 'the disk is full' : errorMessage(err)}`);
      }
    },

    async cleanup() {
      if (!paths.packaged || cleaned) return;
      cleaned = true;
      const keep = new Set([version, ...[UPDATE_FILES.current, UPDATE_FILES.previous, UPDATE_FILES.next].map((p) => readPointer(join(U, p)))]);
      const doomed: string[] = [];
      try {
        for (const name of readdirSync(U)) if (name.startsWith(UPDATE_FILES.stagingPrefix)) doomed.push(join(U, name));
      } catch {
        return; // no update area yet
      }
      try {
        for (const name of readdirSync(versionsDir)) if (!keep.has(name)) doomed.push(join(versionsDir, name));
      } catch {
        // no downloaded versions
      }
      if (doomed.length === 0) return;
      for (const path of doomed) {
        const code = removeQuietly(path);
        if (code && code !== 'EBUSY' && code !== 'EPERM') log(`could not remove ${path}: ${code}`);
      }
      log(`removed ${doomed.length} old download(s) from ${U}`);
    },

    pendingRollbackReport() {
      const last = unackedRollback(U);
      if (!last) return null;
      const report = AgentHello.shape.updateFailure.safeParse({ version: last.from, reason: last.reason.trim().slice(0, 200) || 'rolled back', at: last.at });
      if (report.success && report.data) return report.data;
      // Unreportable (a version or time the hub cannot read): acknowledge it so it is not retried forever.
      log(`the launcher rolled back ${last.from} -> ${last.to} (${last.reason}); not reportable to the hub`);
      writeFileAtomic(join(U, UPDATE_FILES.rollbackAck), `${last.at}\n`);
      return null;
    },

    ackRollbackReport(at) {
      writeFileAtomic(join(U, UPDATE_FILES.rollbackAck), `${at}\n`);
    },
  };
}
