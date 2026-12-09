import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runPrestart } from '../../src/platform/db/prestart.ts';
import { containerBackup, TEST_PASSWORDS, withCredentials } from './helpers.ts';

// A database prestart has to create itself. Roles are cluster-wide, so the passwords stay the
// ones every other test file logs in with.
const FRESH_DB = 'hub_prestart_fresh';
const LATIN_DB = 'hub_prestart_latin1';

let su: pg.Client;
let scratch: string;

beforeAll(async () => {
  su = new pg.Client({ connectionString: inject('superUrl') });
  await su.connect();
  await su.query(`drop database if exists ${FRESH_DB}`);
  await su.query(`drop database if exists ${LATIN_DB}`);
  scratch = await mkdtemp(path.join(tmpdir(), 'hub-prestart-test-'));
});

afterAll(async () => {
  await su?.query(`drop database if exists ${FRESH_DB} with (force)`);
  await su?.query(`drop database if exists ${LATIN_DB} with (force)`);
  await su?.end();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

async function scalar(connectionString: string, sql: string): Promise<unknown> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const { rows } = await client.query(sql);
    return Object.values(rows[0] ?? {})[0];
  } finally {
    await client.end();
  }
}

describe('hub prestart', () => {
  it('creates a missing database, sets the login passwords, migrates; a second run changes nothing', async () => {
    const superUrl = inject('superUrl');
    const adminUrl = withCredentials(superUrl, new URL(superUrl).username, decodeURIComponent(new URL(superUrl).password), FRESH_DB);
    const ownerUrl = withCredentials(superUrl, 'hub_owner', TEST_PASSWORDS.hub_owner, FRESH_DB);
    const dumps: string[] = [];
    const options = { adminUrl, ownerUrl, passwords: TEST_PASSWORDS, backupDir: scratch, backup: containerBackup(inject('containerId'), dumps) };

    const first = await runPrestart(options);
    expect(first.appliedMigrations.length).toBeGreaterThan(0);
    expect(first.appliedCustom).toEqual(['lookup-functions.sql', 'signal-functions.sql']);
    expect(dumps).toHaveLength(1);

    // Each login role authenticates with SCRAM against the verifier prestart stored.
    for (const [role, password] of Object.entries(TEST_PASSWORDS)) {
      expect(await scalar(withCredentials(superUrl, role, password, FRESH_DB), 'select current_user')).toBe(role);
    }
    const stored = await scalar(superUrl, `select rolpassword from pg_authid where rolname = 'hub_app'`);
    expect(stored).toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(await scalar(ownerUrl, 'select pg_catalog.getdatabaseencoding()')).toBe('UTF8');
    expect(await scalar(ownerUrl, `select count(*)::int from pg_extension where extname in ('unaccent', 'pg_trgm')`)).toBe(2);

    const second = await runPrestart(options);
    expect(second).toEqual({ appliedMigrations: [], appliedCustom: [], backupFile: null });
    expect(dumps).toHaveLength(1);
  });

  it('refuses an existing database that is not UTF-8, before touching roles', async () => {
    await su.query(`create database ${LATIN_DB} template template0 encoding 'LATIN1' locale 'C'`);
    const superUrl = inject('superUrl');
    await expect(
      runPrestart({
        adminUrl: withCredentials(superUrl, new URL(superUrl).username, decodeURIComponent(new URL(superUrl).password), LATIN_DB),
        ownerUrl: withCredentials(superUrl, 'hub_owner', TEST_PASSWORDS.hub_owner, LATIN_DB),
        passwords: TEST_PASSWORDS,
        backupDir: scratch,
        backup: async () => {
          throw new Error('must not back up');
        },
      }),
    ).rejects.toThrow(/must be UTF8, not LATIN1/);
  });

  it('a wrong admin password fails before anything else runs', async () => {
    const superUrl = inject('superUrl');
    await expect(
      runPrestart({
        adminUrl: withCredentials(superUrl, new URL(superUrl).username, 'not-the-password', FRESH_DB),
        ownerUrl: withCredentials(superUrl, 'hub_owner', TEST_PASSWORDS.hub_owner, FRESH_DB),
        passwords: TEST_PASSWORDS,
        backupDir: scratch,
        backup: async () => {
          throw new Error('must not back up');
        },
      }),
    ).rejects.toThrow(/password authentication failed/);
  });
});
