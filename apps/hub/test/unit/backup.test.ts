import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { backupFileName, LAST_SUCCESS_FILE, pruneBackups, runBackup } from '../../src/platform/db/backup.ts';
import type { BackupFn } from '../../src/platform/db/migrate.ts';
import { createLogger } from '../../src/platform/logger.ts';

const NOW = new Date('2026-11-27T03:00:00.000Z');
const DAY = 86_400_000;
const OWNER_URL = 'postgres://hub_owner:owner-pw-not-real@localhost:5432/hub';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hub-backup-test-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A dump file aged `days` before NOW. */
async function oldDump(days: number, name = backupFileName(new Date(NOW.getTime() - days * DAY))): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, 'dump');
  const at = new Date(NOW.getTime() - days * DAY);
  await utimes(file, at, at);
  return name;
}

const fakeDump: BackupFn = async (target) => {
  await writeFile(target.file, 'PGDMP');
};

describe('backup retention', () => {
  it('deletes only hub dumps older than the retention, never other files', async () => {
    const fresh = await oldDump(13);
    const edge = await oldDump(14 - 1 / 24);
    const stale = await oldDump(15);
    const older = await oldDump(40);
    await writeFile(path.join(dir, 'notes.txt'), 'keep');
    const foreign = await oldDump(30, 'other-2026.dump');
    const abandoned = await oldDump(2, '.hub-2026-11-25T03-00-00-000Z.dump.0a1b2c3d.partial');
    const inProgress = await oldDump(0.01, '.hub-2026-11-27T02-59-00-000Z.dump.0a1b2c3e.partial');
    const pruned = await pruneBackups(dir, 14, NOW);
    expect(pruned.sort()).toEqual([abandoned, older, stale].sort());
    expect((await readdir(dir)).sort()).toEqual([edge, foreign, fresh, inProgress, 'notes.txt'].sort());
  });

  it('writes the dump under its final name only after pg_dump succeeded, records it, then prunes', async () => {
    const stale = await oldDump(20);
    const result = await runBackup({ connectionString: OWNER_URL, backupDir: dir, keepDays: 14, backup: fakeDump, now: () => NOW });
    expect(path.basename(result.file)).toBe('hub-2026-11-27T03-00-00-000Z.dump');
    expect(result.pruned).toEqual([stale]);
    expect(await readFile(result.file, 'utf8')).toBe('PGDMP');
    // Windows has no POSIX mode bits to check.
    if (process.platform !== 'win32') expect((await stat(result.file)).mode & 0o777).toBe(0o600);
    const marker = JSON.parse(await readFile(path.join(dir, LAST_SUCCESS_FILE), 'utf8')) as { at: string; file: string };
    expect(marker).toEqual({ at: NOW.toISOString(), file: path.basename(result.file) });
    expect((await readdir(dir)).sort()).toEqual([path.basename(result.file), LAST_SUCCESS_FILE].sort());
  });

  it('a failed dump leaves no partial file, no marker, and keeps every old dump', async () => {
    const stale = await oldDump(20);
    const failing: BackupFn = async (target) => {
      await writeFile(target.file, 'PGD');
      throw new Error('pg_dump exited with code 1');
    };
    await expect(runBackup({ connectionString: OWNER_URL, backupDir: dir, backup: failing, now: () => NOW })).rejects.toThrow('code 1');
    expect(await readdir(dir)).toEqual([stale]);
  });

  it('keeps every dump without pruning, and still clears what a killed run left', async () => {
    const stale = await oldDump(40);
    const abandoned = await oldDump(2, '.hub-2026-11-25T03-00-00-000Z.dump.0a1b2c3d.partial');
    const result = await runBackup({ connectionString: OWNER_URL, backupDir: dir, prune: false, backup: fakeDump, now: () => NOW });
    expect(result.pruned).toEqual([abandoned]);
    expect((await readdir(dir)).sort()).toEqual([path.basename(result.file), LAST_SUCCESS_FILE, stale].sort());
  });

  it('refuses a retention below one day', async () => {
    await expect(runBackup({ connectionString: OWNER_URL, backupDir: dir, keepDays: 0, backup: fakeDump })).rejects.toThrow(RangeError);
  });
});

describe('hub backup command', () => {
  async function hub(argv: string[], env: Record<string, string>) {
    const stderr: string[] = [];
    const code = await main(argv, {
      env,
      logger: createLogger({ name: 'cli-test', level: 'fatal' }),
      stdout: () => undefined,
      stderr: (line) => stderr.push(line),
    });
    return { code, stderr };
  }

  it('refuses a bad --keep-days before touching the database', async () => {
    const env = { MIGRATION_DATABASE_URL: OWNER_URL, HUB_BACKUP_DIR: dir };
    expect((await hub(['backup', '--keep-days', '0'], env)).code).toBe(2);
    expect((await hub(['backup', '--keep-days', 'two'], env)).code).toBe(2);
    expect((await hub(['backup', '--no-prune', '--keep-days', '3'], env)).code).toBe(2);
    expect(await readdir(dir)).toEqual([]);
  });
});
