import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { runBackup } from '../../src/platform/db/backup.ts';
import { pgDumpInvocation, runMigrations, type BackupFn } from '../../src/platform/db/migrate.ts';
import { createSystemDb } from '../../src/platform/db/with-system.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { createSecrets } from '../../src/platform/secrets.ts';
import { bootstrapRoles, containerBackup, seedWorkspace, TEST_PASSWORDS, withCredentials } from './helpers.ts';

const run = promisify(execFile);
const SOURCE_DB = 'hub_backup_source';
const SECRET_VALUE = `tg-token-${randomBytes(12).toString('hex')}`;

let su: pg.Client;
let scratch: string;
let restored: StartedPostgreSqlContainer | undefined;

/**
 * The scheduled backup's pg_dump (same arguments as `pgDumpBackup`), run inside the test container
 * because the host has no pg_dump; the dump is copied out to the requested host path.
 */
function containerDumpToHost(containerId: string): BackupFn {
  return async (target) => {
    const inside = new URL(target.connectionString);
    inside.hostname = 'localhost';
    inside.port = '5432';
    const file = `/tmp/${path.basename(target.file)}`;
    const { args, env } = pgDumpInvocation({ connectionString: inside.toString(), file });
    const envArgs = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    await run('docker', ['exec', ...envArgs, containerId, 'pg_dump', ...args]);
    await run('docker', ['cp', `${containerId}:${file}`, target.file]);
    await run('docker', ['exec', containerId, 'rm', '-f', file]);
  };
}

async function checkSecrets(systemUrl: string, kek: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['system', 'check-secrets'], {
    env: { SYSTEM_DATABASE_URL: systemUrl, HUB_KEK: kek, USER: 'drill' },
    logger: createLogger({ name: 'cli-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, output: [...stdout, ...stderr].join('\n') };
}

beforeAll(async () => {
  su = new pg.Client({ connectionString: inject('superUrl') });
  await su.connect();
  scratch = await mkdtemp(path.join(tmpdir(), 'hub-restore-test-'));
  await su.query(`drop database if exists ${SOURCE_DB}`);
  await su.query(`create database ${SOURCE_DB}`);
  const sourceSuper = new URL(inject('superUrl'));
  sourceSuper.pathname = `/${SOURCE_DB}`;
  await bootstrapRoles(sourceSuper.toString());
  const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, SOURCE_DB);
  await runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup: containerBackup(inject('containerId')) });
});

afterAll(async () => {
  await restored?.stop();
  await su?.query(`drop database if exists ${SOURCE_DB} with (force)`).catch(() => undefined);
  await su?.end();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

describe('backup and restore', () => {
  it('restores a scheduled dump into a new server where the KEK, and only the KEK, opens the secrets', { timeout: 180_000 }, async () => {
    const kek = randomBytes(32);
    const workspace = randomUUID();
    const sourceSystem = new pg.Pool({ connectionString: withCredentials(inject('superUrl'), 'hub_system', TEST_PASSWORDS.hub_system, SOURCE_DB), max: 2 });
    try {
      await seedWorkspace(sourceSystem, workspace, 'Restored');
      await createSystemDb(sourceSystem).withSystem('test: seed a secret to restore', (tx) =>
        createSecrets(kek).put(tx, { workspaceId: workspace, name: 'telegram.bot_token', value: SECRET_VALUE, actor: { type: 'system', id: 'test' } }),
      );
    } finally {
      await sourceSystem.end();
    }

    const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, SOURCE_DB);
    const { file } = await runBackup({ connectionString: ownerUrl, backupDir: scratch, backup: containerDumpToHost(inject('containerId')) });

    // A fresh server: roles first (they live outside any dump), then pg_restore as the superuser.
    restored = await new PostgreSqlContainer('postgres:18').start();
    const restoredSuper = restored.getConnectionUri();
    await bootstrapRoles(restoredSuper);
    await run('docker', ['cp', file, `${restored.getId()}:/tmp/restore.dump`]);
    const database = new URL(restoredSuper).pathname.slice(1);
    await run('docker', [
      'exec',
      restored.getId(),
      'pg_restore',
      '--clean',
      '--if-exists',
      '--exit-on-error',
      '--no-password',
      `--username=${restored.getUsername()}`,
      `--dbname=${database}`,
      '/tmp/restore.dump',
    ]);

    // The restored schema is current: migrate finds nothing pending (so it takes no dump either).
    const restoredOwner = withCredentials(restoredSuper, 'hub_owner', TEST_PASSWORDS.hub_owner);
    const migrated = await runMigrations({ connectionString: restoredOwner, backupDir: scratch, backup: containerBackup(restored.getId()) });
    expect(migrated).toEqual({ appliedMigrations: [], appliedCustom: [], backupFile: null });

    const restoredSystem = withCredentials(restoredSuper, 'hub_system', TEST_PASSWORDS.hub_system);
    const right = await checkSecrets(restoredSystem, kek.toString('base64'));
    expect(right.code).toBe(0);
    expect(right.output).toContain('secrets: 1 readable, 0 failed');
    expect(right.output).not.toContain(SECRET_VALUE);

    const wrong = await checkSecrets(restoredSystem, randomBytes(32).toString('base64'));
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain('secrets: 0 readable, 1 failed');
    expect(wrong.output).toContain('wrong KEK or tampered data');
    expect(wrong.output).not.toContain(SECRET_VALUE);

    const audit = new pg.Client({ connectionString: restoredSystem });
    await audit.connect();
    try {
      const { rows } = await audit.query<{ n: number }>(
        `select count(*)::int as n from audit_log where workspace_id = $1 and action = 'secret.read' and actor_id = 'cli:drill'`,
        [workspace],
      );
      expect(rows[0]?.n).toBe(1);
    } finally {
      await audit.end();
    }
  });
});
