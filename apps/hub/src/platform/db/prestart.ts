import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { Logger } from '../logger.ts';
import { runMigrations, type BackupFn, type MigrateResult } from './migrate.ts';

/**
 * `hub prestart`: everything a fresh or existing Postgres needs before the hub starts, in one
 * idempotent run. As a superuser it creates the database when missing, runs roles.sql and sets the
 * three login passwords; then, as hub_owner, it backs up and migrates (`runMigrations`).
 */

const ROLES_SQL = new URL('./roles.sql', import.meta.url);
const SCRAM_ITERATIONS = 4096;
/** SQLSTATE invalid_catalog_name: the database named in the connection does not exist. */
const UNKNOWN_DATABASE = '3D000';
/** SQLSTATE duplicate_database: another run created it first. */
const DUPLICATE_DATABASE = '42P04';

export interface LoginPasswords {
  hub_owner: string;
  hub_app: string;
  hub_system: string;
}

export interface PrestartOptions {
  /** Superuser DSN for the hub database (HUB_ADMIN_DATABASE_URL). */
  adminUrl: string;
  /** hub_owner DSN (MIGRATION_DATABASE_URL); its password becomes hub_owner's password. */
  ownerUrl: string;
  passwords: LoginPasswords;
  backupDir: string;
  backup?: BackupFn;
  logger?: Logger;
}

/**
 * A SCRAM-SHA-256 verifier in the form Postgres stores (`rolpassword`), so `ALTER ROLE … PASSWORD`
 * never carries the password itself into the server log or pg_stat_activity. The password must be
 * printable ASCII, where SASLprep changes nothing.
 */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16)): string {
  if (!/^[\x21-\x7e]+$/.test(password)) throw new RangeError('password must be printable ASCII');
  const salted = pbkdf2Sync(password, salt, SCRAM_ITERATIONS, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/**
 * Creates the database `adminUrl` names when it does not exist yet, connecting to `postgres` to do
 * so: UTF-8 from template0, with the cluster's locale. Refuses an existing database in another
 * encoding, where Vietnamese text would not fit.
 */
async function ensureDatabase(adminUrl: string, logger?: Logger): Promise<void> {
  const probe = new pg.Client({ connectionString: adminUrl, application_name: 'hub-prestart' });
  try {
    await probe.connect();
    const { rows } = await probe.query<{ encoding: string }>('select pg_catalog.getdatabaseencoding() as encoding');
    if (rows[0]?.encoding !== 'UTF8') throw new Error(`the hub database must be UTF8, not ${rows[0]?.encoding}`);
    return;
  } catch (err) {
    if ((err as { code?: unknown }).code !== UNKNOWN_DATABASE) throw err;
  } finally {
    await probe.end().catch(() => undefined);
  }
  const url = new URL(adminUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString(), application_name: 'hub-prestart' });
  await client.connect();
  try {
    await client.query(`create database ${client.escapeIdentifier(name)} template template0 encoding 'UTF8'`);
    logger?.info({ database: name }, 'database created');
  } catch (err) {
    if ((err as { code?: unknown }).code !== DUPLICATE_DATABASE) throw err;
  } finally {
    await client.end();
  }
}

/** Runs roles.sql (idempotent) and sets the login passwords, as a superuser on the hub database. */
export async function bootstrapRoles(adminUrl: string, passwords: LoginPasswords): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl, application_name: 'hub-prestart' });
  await client.connect();
  try {
    await client.query(await readFile(ROLES_SQL, 'utf8'));
    for (const [role, password] of Object.entries(passwords)) {
      await client.query(`alter role ${client.escapeIdentifier(role)} password ${client.escapeLiteral(scramVerifier(password))}`);
    }
  } finally {
    await client.end();
  }
}

export async function runPrestart(options: PrestartOptions): Promise<MigrateResult> {
  await ensureDatabase(options.adminUrl, options.logger);
  await bootstrapRoles(options.adminUrl, options.passwords);
  options.logger?.info('roles ready');
  return runMigrations({
    connectionString: options.ownerUrl,
    backupDir: options.backupDir,
    backup: options.backup,
    logger: options.logger,
  });
}
