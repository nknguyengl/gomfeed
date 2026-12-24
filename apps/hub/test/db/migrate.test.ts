import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BackfillError, runBackfill } from '../../src/platform/db/migrate-data.ts';
import { DEFAULT_CUSTOM_FOLDER, DEFAULT_MIGRATIONS_FOLDER, NewerDatabaseError, runMigrations } from '../../src/platform/db/migrate.ts';
import { createSystemDb } from '../../src/platform/db/with-system.ts';
import {
  bootstrapRoles,
  containerBackup,
  dumpData,
  seedWorkspace,
  TEST_PASSWORDS,
  withCredentials,
} from './helpers.ts';

const RACE_DB = 'hub_migrate_race';
const CODES_DB = 'hub_migrate_codes';

let su: pg.Client;
let systemPool: pg.Pool;
let scratch: string;

beforeAll(async () => {
  su = new pg.Client({ connectionString: inject('superUrl') });
  await su.connect();
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  scratch = await mkdtemp(path.join(tmpdir(), 'hub-migrate-test-'));
  await su.query(`drop database if exists ${RACE_DB}`);
  await su.query(`create database ${RACE_DB}`);
  const raceSuperUrl = new URL(inject('superUrl'));
  raceSuperUrl.pathname = `/${RACE_DB}`;
  await bootstrapRoles(raceSuperUrl.toString());
});

afterAll(async () => {
  await systemPool?.end();
  await su?.end();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

describe('hub migrate', () => {
  it('serializes two concurrent runs: one applies, the other finds nothing pending', async () => {
    const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, RACE_DB);
    const dumps: string[] = [];
    const backup = containerBackup(inject('containerId'), dumps);
    const [first, second] = await Promise.all([
      runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup }),
      runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup }),
    ]);
    const applied = [first, second].filter((result) => result.appliedMigrations.length > 0);
    const idle = [first, second].filter((result) => result.backupFile === null);
    expect(applied).toHaveLength(1);
    expect(idle).toHaveLength(1);
    expect(applied[0]?.appliedCustom).toEqual(['lookup-functions.sql', 'signal-functions.sql']);
    expect(dumps).toHaveLength(1);

    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      const { rows } = await owner.query('select count(*)::int as n from drizzle.__drizzle_migrations');
      expect(rows[0]?.n).toBe(applied[0]?.appliedMigrations.length);
    } finally {
      await owner.end();
    }
  });

  it('re-applies a custom file only when its content changes, after a backup', async () => {
    const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, RACE_DB);
    const customFolder = path.join(scratch, 'custom');
    await cp(DEFAULT_CUSTOM_FOLDER, customFolder, { recursive: true });
    const dumps: string[] = [];
    const backup = containerBackup(inject('containerId'), dumps);

    const unchanged = await runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup, customFolder });
    expect(unchanged).toEqual({ appliedMigrations: [], appliedCustom: [], backupFile: null });

    const file = path.join(customFolder, 'lookup-functions.sql');
    await writeFile(file, `${await readFile(file, 'utf8')}\n-- changed\n`);
    const changed = await runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup, customFolder });
    expect(changed.appliedCustom).toEqual(['lookup-functions.sql']);
    expect(changed.appliedMigrations).toEqual([]);
    expect(dumps).toHaveLength(1);
  });

  it('a failed backup aborts before anything is applied', async () => {
    const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, RACE_DB);
    const customFolder = path.join(scratch, 'custom-fail');
    await cp(DEFAULT_CUSTOM_FOLDER, customFolder, { recursive: true });
    await writeFile(path.join(customFolder, 'zz-extra.sql'), 'select 1;\n');
    await expect(
      runMigrations({
        connectionString: ownerUrl,
        backupDir: scratch,
        customFolder,
        backup: async () => {
          throw new Error('disk full');
        },
      }),
    ).rejects.toThrow('disk full');
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      const applied = await owner.query(`select name from drizzle.hub_custom_sql where name = 'zz-extra.sql'`);
      expect(applied.rows).toEqual([]);
    } finally {
      await owner.end();
    }
  });

  it('refuses a database a newer server migrated, before any dump or change', async () => {
    const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, RACE_DB);
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      await owner.query(
        `insert into drizzle.__drizzle_migrations (hash, created_at)
         select 'from-a-newer-server', max(created_at) + 1 from drizzle.__drizzle_migrations`,
      );
      const dumps: string[] = [];
      await expect(
        runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup: containerBackup(inject('containerId'), dumps) }),
      ).rejects.toBeInstanceOf(NewerDatabaseError);
      expect(dumps).toEqual([]);
    } finally {
      await owner.query(`delete from drizzle.__drizzle_migrations where hash = 'from-a-newer-server'`);
      await owner.end();
    }
  });

  it('the pre-migration dump contains tenant rows despite FORCE RLS (dumped as hub_backup)', async () => {
    const workspace = randomUUID();
    await seedWorkspace(systemPool, workspace, 'Dumped');
    const dumps: string[] = [];
    await containerBackup(inject('containerId'), dumps)({
      connectionString: inject('ownerUrl'),
      file: path.join(scratch, 'manual.dump'),
    });
    const data = await dumpData(inject('containerId'), dumps[0]!);
    expect(data).toContain(workspace);
  });
});

describe('error codes migration', () => {
  /** A copy of the migrations up to (not including) `tag`, as a database still on that release has them. */
  async function migrationsBefore(tag: string): Promise<string> {
    const folder = path.join(scratch, `before-${tag}`);
    await cp(DEFAULT_MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalFile = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(await readFile(journalFile, 'utf8')) as { entries: { idx: number; tag: string }[] };
    const cut = journal.entries.findIndex((entry) => entry.tag === tag);
    expect(cut).toBeGreaterThan(0);
    for (const entry of journal.entries.slice(cut)) await rm(path.join(folder, `${entry.tag}.sql`));
    await writeFile(journalFile, JSON.stringify({ ...journal, entries: journal.entries.slice(0, cut) }));
    return folder;
  }

  it('turns stored warning sentences and search failures into codes across workspaces, with FORCE RLS kept', async () => {
    await su.query(`drop database if exists ${CODES_DB}`);
    await su.query(`create database ${CODES_DB}`);
    const superUrl = new URL(inject('superUrl'));
    superUrl.pathname = `/${CODES_DB}`;
    await bootstrapRoles(superUrl.toString());
    const ownerUrl = withCredentials(inject('superUrl'), 'hub_owner', TEST_PASSWORDS.hub_owner, CODES_DB);
    const dumps: string[] = [];
    const backup = containerBackup(inject('containerId'), dumps);
    // No custom SQL yet: today's lookup functions name tables that release did not have.
    const customFolder = await mkdtemp(path.join(scratch, 'no-custom-'));
    await runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup, customFolder, migrationsFolder: await migrationsBefore('0002_error_codes') });

    const db = new pg.Client({ connectionString: superUrl.toString() });
    await db.connect();
    try {
      const legacy = [
        ['EMPTY_STREAK: 4 empty runs in a row, the route or page layout may have changed'],
        ['skipped item without id: https://example.com/a', 'skipped item without id: ', '2 bài không có ngày đăng'],
        ['EMPTY_STREAK'],
        [],
      ];
      const runIds: string[] = [];
      for (const [i, warnings] of legacy.entries()) {
        // Each run in its own workspace: the owner sees none of them under FORCE RLS.
        const workspace = randomUUID();
        await db.query(`insert into organization (id, name, slug, created_at) values ($1, $2, $3, now())`, [workspace, `Codes ${i}`, `codes-${workspace}`]);
        const { rows: source } = await db.query<{ id: string }>(
          `insert into sources (workspace_id, channel, action, backend, every_minutes) values ($1, 'facebook', 'group', 'public', 60) returning id`,
          [workspace],
        );
        const { rows: run } = await db.query<{ id: string }>(`insert into runs (workspace_id, source_id, warnings) values ($1, $2, $3) returning id`, [
          workspace,
          source[0]!.id,
          JSON.stringify(warnings),
        ]);
        runIds.push(run[0]!.id);
      }
      const { rows: industry } = await db.query<{ id: string }>(
        `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile)
         values ('Ngành', 'Industry', 'x', '{}', '{}', '{}') returning id`,
      );
      for (const code of ['BLOCKED', 'OFF_TARGET', 'FAILED', null]) {
        await db.query(`insert into group_searches (industry_id, query, engine, ok, result_count, error_code) values ($1, $2, 'bing', $3, 0, $4)`, [
          industry[0]!.id,
          `q ${code}`,
          code === null,
          code,
        ]);
      }

      const applied = await runMigrations({ connectionString: ownerUrl, backupDir: scratch, backup });
      expect(applied.appliedMigrations[0]).toBe('0002_error_codes');
      expect(dumps).toHaveLength(2);

      const { rows: runs } = await db.query<{ id: string; warnings: unknown }>(`select id, warnings from runs`);
      const warningsOf = new Map(runs.map((run) => [run.id, run.warnings]));
      expect(runIds.map((id) => warningsOf.get(id))).toEqual([
        [{ code: 'EMPTY_STREAK', n: 4 }],
        [{ code: 'SKIPPED_ITEMS', n: 2 }, '2 bài không có ngày đăng'],
        [{ code: 'EMPTY_STREAK' }],
        [],
      ]);
      const { rows: searches } = await db.query<{ query: string; error_code: string | null }>(`select query, error_code from group_searches order by query collate "C"`);
      expect(searches).toEqual([
        { query: 'q BLOCKED', error_code: 'RATE_LIMITED' },
        { query: 'q FAILED', error_code: 'UPSTREAM_BROKEN' },
        { query: 'q OFF_TARGET', error_code: 'NOT_FOUND' },
        { query: 'q null', error_code: null },
      ]);
      const { rows: force } = await db.query<{ relname: string; relforcerowsecurity: boolean }>(
        `select relname, relforcerowsecurity from pg_class where relname in ('runs', 'group_searches') and relkind = 'r' order by relname`,
      );
      expect(force).toEqual([
        { relname: 'group_searches', relforcerowsecurity: true },
        { relname: 'runs', relforcerowsecurity: true },
      ]);
      const { rows: columns } = await db.query<{ table_name: string; is_nullable: string }>(
        `select table_name, is_nullable from information_schema.columns where column_name = 'last_error_code' and table_name like '%\_bots' order by table_name`,
      );
      expect(columns).toEqual(['discord_bots', 'telegram_bots', 'zalo_bots'].map((table_name) => ({ table_name, is_nullable: 'YES' })));
    } finally {
      await db.end();
    }
  });
});

describe('data migrations (backfill)', () => {
  it('runs as hub_system, changes rows across workspaces and audits the reason', async () => {
    const one = randomUUID();
    const two = randomUUID();
    await seedWorkspace(systemPool, one, 'BackfillOne');
    await seedWorkspace(systemPool, two, 'BackfillTwo');
    const systemDb = createSystemDb(systemPool);
    const changed = await runBackfill(systemDb, {
      name: 'settings-timezone-utc',
      minRows: 2,
      async run(tx) {
        const result = await tx.execute(
          sql`update workspace_settings set timezone = 'UTC' where workspace_id in (${one}, ${two})`,
        );
        return result.rowCount ?? 0;
      },
    });
    expect(changed).toBe(2);
    const { rows } = await systemPool.query(
      `select count(*)::int as n from audit_log where action = 'system.write' and metadata->>'reason' = 'backfill:settings-timezone-utc'`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('fails and rolls back when it changes fewer rows than expected', async () => {
    const systemDb = createSystemDb(systemPool);
    const missing = randomUUID();
    await expect(
      runBackfill(systemDb, {
        name: 'nothing-to-do',
        minRows: 1,
        async run(tx) {
          const result = await tx.execute(sql`update workspace_settings set timezone = 'UTC' where workspace_id = ${missing}`);
          return result.rowCount ?? 0;
        },
      }),
    ).rejects.toBeInstanceOf(BackfillError);
  });

  it('the same UPDATE run as the owner changes 0 rows, which is why backfills use hub_system', async () => {
    const owner = new pg.Client({ connectionString: inject('ownerUrl') });
    await owner.connect();
    try {
      const result = await owner.query(`update workspace_settings set timezone = 'UTC'`);
      expect(result.rowCount).toBe(0);
    } finally {
      await owner.end();
    }
  });
});
