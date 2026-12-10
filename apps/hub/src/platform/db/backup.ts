import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from '../logger.ts';
import { pgDumpBackup, type BackupFn } from './migrate.ts';

/**
 * Scheduled backups (`hub backup`). Each run writes one pg_dump (custom format; connects with the
 * hub_owner DSN, MIGRATION_DATABASE_URL, and dumps under `--role=hub_backup`) to
 * the backup directory, records the success in `last-success`, then deletes dumps older than the
 * retention. The KEK is never written here: a dump holds only wrapped workspace keys, so a restore
 * also needs the KEK kept elsewhere.
 */

/** Dumps `hub backup` and `hub migrate` write; only these are ever pruned. */
const DUMP_FILE = /^hub-[0-9TZ-]+\.dump$/;
/** Left behind only by a run that was killed mid-dump; deleted once surely abandoned. */
const PARTIAL_FILE = /^\.hub-[0-9TZ-]+\.dump\.[0-9a-f]{8}\.partial$/;
/** Written after every successful dump; the compose healthcheck reads its age. */
export const LAST_SUCCESS_FILE = 'last-success';
export const DEFAULT_KEEP_DAYS = 14;
const DAY_MS = 86_400_000;

export interface BackupRunOptions {
  /** hub_owner DSN (MIGRATION_DATABASE_URL). */
  connectionString: string;
  /** HUB_BACKUP_DIR. */
  backupDir: string;
  /** Dumps whose modification time is older than this many days are deleted after a success. */
  keepDays?: number;
  /**
   * False keeps every dump: the caller (the desktop app) keeps its own count of them. Partial dumps
   * of killed runs are still deleted.
   */
  prune?: boolean;
  /** Defaults to running pg_dump; tests inject one that runs it inside the container. */
  backup?: BackupFn;
  logger?: Logger;
  now?: () => Date;
}

export interface BackupRunResult {
  file: string;
  pruned: string[];
}

/** Same naming as the pre-migration dump of `hub migrate`, so retention covers both. */
export function backupFileName(now: Date): string {
  return `hub-${now.toISOString().replace(/[:.]/g, '-')}.dump`;
}

/**
 * Dump into a hidden temporary name and rename it once pg_dump succeeded, so a failed or
 * interrupted run never leaves a truncated `hub-*.dump` that looks restorable. Old dumps are
 * pruned only after a success: a database that cannot be dumped keeps every older backup.
 */
export async function runBackup(options: BackupRunOptions): Promise<BackupRunResult> {
  const keepDays = options.keepDays ?? DEFAULT_KEEP_DAYS;
  if (!Number.isInteger(keepDays) || keepDays < 1) throw new RangeError('keepDays must be a positive integer');
  const backup = options.backup ?? pgDumpBackup;
  const now = options.now ?? (() => new Date());
  const started = now();

  await mkdir(options.backupDir, { recursive: true, mode: 0o700 });
  const name = backupFileName(started);
  const file = path.resolve(options.backupDir, name);
  const partial = path.resolve(options.backupDir, `.${name}.${randomBytes(4).toString('hex')}.partial`);
  options.logger?.info({ file }, 'taking backup');
  try {
    await backup({ connectionString: options.connectionString, file: partial });
    await chmod(partial, 0o600);
    await rename(partial, file);
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }

  await writeAtomically(
    path.join(options.backupDir, LAST_SUCCESS_FILE),
    `${JSON.stringify({ at: now().toISOString(), file: name })}\n`,
  );
  const pruned = await pruneBackups(options.backupDir, options.prune === false ? Number.POSITIVE_INFINITY : keepDays, now(), name);
  if (pruned.length > 0) options.logger?.info({ pruned }, 'deleted old backups');
  return { file, pruned };
}

/**
 * Deletes `hub-*.dump` files modified more than `keepDays` before `now` (never `keep`; none when it is
 * infinite), and partial dumps of killed runs older than a day.
 */
export async function pruneBackups(dir: string, keepDays: number, now: Date, keep?: string): Promise<string[]> {
  const dumpCutoff = now.getTime() - keepDays * DAY_MS;
  const partialCutoff = now.getTime() - DAY_MS;
  const pruned: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    if (name === keep) continue;
    const cutoff = DUMP_FILE.test(name) ? dumpCutoff : PARTIAL_FILE.test(name) ? partialCutoff : null;
    if (cutoff === null) continue;
    const full = path.join(dir, name);
    const info = await stat(full);
    if (!info.isFile() || info.mtimeMs >= cutoff) continue;
    await rm(full);
    pruned.push(name);
  }
  return pruned;
}

async function writeAtomically(file: string, content: string): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, content, { mode: 0o600 });
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
