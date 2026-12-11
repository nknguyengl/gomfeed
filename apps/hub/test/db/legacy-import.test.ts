import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { importLegacy, openLegacy, readLegacy } from '../../src/cli/import-sqlite.ts';
import { ItemStore } from '../../src/modules/collect/index.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';
import { seedWorkspace } from './helpers.ts';
// The legacy collector's own schema, so the fixture is exactly what its daemon writes.
import { openDatabase } from './legacy-sqlite-schema.ts';

let systemPool: pg.Pool;
let appPool: pg.Pool;
let dir: string;

interface Run {
  code: number;
  stdout: string[];
  stderr: string[];
}

async function hub(argv: string[]): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {
    env: { DATABASE_URL: inject('appUrl'), USER: 'tester' },
    logger: createLogger({ name: 'legacy-import-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

const HOUR = 3_600_000;
const iso = (offsetMs = 0) => new Date(Date.UTC(2026, 10, 20, 8) + offsetMs).toISOString();

/**
 * A legacy database as the collector writes it: a public rsshub search, opencli reads of the
 * `Agent` profile (facebook, reddit) and of the `collector` profile (x, never mapped), items with an
 * edit, links, runs (one never finished), account state and topic labels.
 */
function writeLegacyFixture(file: string): void {
  const db = openDatabase(file);
  const source = db.prepare(
    'insert into sources (id, channel, action, params, backend, account, every_minutes, max_items, enabled, label, next_run_at, fail_count, empty_count) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  source.run(1, 'threads', 'search', '{"q":"học máy","type":"recent"}', 'rsshub', 'anon', 30, 21, 1, 'ML', iso(HOUR), 0, 0);
  source.run(2, 'facebook', 'group', '{"group":"devvn"}', 'opencli', 'Agent', 60, 21, 1, null, iso(2 * HOUR), 1, 0);
  source.run(3, 'x', 'feed', '{"type":"for-you"}', 'opencli', 'collector', 120, 40, 1, 'X home', null, 0, 2);
  source.run(4, 'reddit', 'feed', '{}', 'opencli', 'Agent', 3, 150, 0, null, null, 0, 0);
  const item = db.prepare(
    'insert into items (id, channel, native_id, url, author, text, posted_at, first_seen_at, last_seen_at, raw, rev) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  item.run(1, 'threads', 't1', 'https://threads.net/t/t1', 'An', 'Khoá học máy cơ bản cho người mới', iso(-3 * HOUR), iso(-3 * HOUR), iso(-HOUR), '{"id":"t1"}', 1);
  item.run(2, 'facebook', 'f1', 'https://facebook.com/groups/devvn/posts/f1', 'Bình', 'Cần làm app bán hàng, ngân sách 20 triệu', null, iso(-2 * HOUR), iso(-2 * HOUR), '{}', 2);
  item.run(3, 'facebook', 'f2', 'https://facebook.com/groups/devvn/posts/f2', null, 'Bài đã sửa', null, iso(-2 * HOUR), iso(), 'not json', 5);
  item.run(4, 'x', 'x1', 'https://x.com/a/status/x1', 'a', 'gm', iso(-HOUR), iso(-HOUR), iso(-HOUR), '{}', 4);
  const link = db.prepare('insert into item_sources (item_id, source_id, first_seen_at) values (?, ?, ?)');
  link.run(1, 1, iso(-3 * HOUR));
  link.run(2, 2, iso(-2 * HOUR));
  link.run(3, 2, iso(-2 * HOUR));
  link.run(4, 3, iso(-HOUR));
  db.prepare('insert into item_versions (item_id, text, seen_at) values (?, ?, ?)').run(3, 'Bài gốc', iso());
  const run = db.prepare(
    'insert into runs (id, source_id, started_at, finished_at, fetched, new, updated, error_code, error_message, warnings) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  run.run(1, 1, iso(-3 * HOUR), iso(-3 * HOUR + 5000), 10, 1, 0, null, null, '["EMPTY_STREAK"]');
  run.run(2, 2, iso(-2 * HOUR), iso(-2 * HOUR + 9000), 2, 2, 0, 'CHECKPOINT', 'checkpoint', null);
  run.run(3, 2, iso(-HOUR), null, 0, 0, 0, null, null, null);
  const account = db.prepare('insert into accounts (name, channel, lock_until, strikes, day, runs_today) values (?, ?, ?, ?, ?, ?)');
  account.run('Agent', 'facebook', '2999-01-01T00:00:00.000Z', 2, '2026-11-20', 7);
  account.run('collector', 'x', null, 0, '2026-11-20', 1);
  account.run('anon', 'threads', null, 0, '2026-11-20', 3);
  const topics = db.prepare('insert into item_topics (item_id, topics, rev, model, classified_at) values (?, ?, ?, ?, ?)');
  topics.run(1, '["ai","tech"]', 1, 'qwen2.5:7b', iso());
  topics.run(3, '["politics"]', 3, 'qwen2.5:7b', iso()); // labels of a text edited since: stale
  db.close();
}

/** One legacy file and one workspace with the hub accounts the operator maps `Agent` to. */
async function setup(label: string, agentConfig: Record<string, unknown> = { dailyRuns: 12, hours: [8, 24] }) {
  const file = path.join(dir, `${label}.db`);
  writeLegacyFixture(file);
  const config = path.join(dir, `${label}.config.json`);
  writeFileSync(config, JSON.stringify({ accounts: { Agent: agentConfig, collector: { dailyRuns: 5 } } }));
  const workspaceId = randomUUID();
  await seedWorkspace(systemPool, workspaceId, label);
  const account = async (platform: string) =>
    (
      await systemPool.query<{ id: string }>(`insert into social_accounts (workspace_id, platform, handle) values ($1, $2, $3) returning id`, [
        workspaceId,
        platform,
        `${platform}-${label}`,
      ])
    ).rows[0]!.id;
  const facebook = await account('facebook');
  const reddit = await account('reddit');
  const importArgs = ['import-sqlite', '--db', file, '--workspace', workspaceId, '--account', `Agent=${facebook}`, '--account', `Agent=${reddit}`, '--config', config];
  return { file, workspaceId, facebook, reddit, importArgs };
}

async function hubCounts(workspaceId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of ['sources', 'items', 'item_sources', 'item_versions', 'runs', 'item_topics', 'account_health', 'legacy_id_map']) {
    const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from ${table} where workspace_id = $1`, [workspaceId]);
    counts[table] = rows[0]!.n;
  }
  return counts;
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 4 });
  dir = await mkdtemp(path.join(tmpdir(), 'hub-legacy-import-'));
});

afterAll(async () => {
  await systemPool?.end();
  await appPool?.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('hub import-sqlite', () => {
  it('backs the file up, leaves it unchanged, and imports every row with matching counts', async () => {
    const { file, workspaceId, facebook, reddit, importArgs } = await setup('full');
    const before = sha256(file);
    const run = await hub(importArgs);
    expect(run.stderr).toEqual([]);
    expect(run.code).toBe(0);
    expect(run.stdout.at(-1)).toBe('OK: every legacy row is in the hub');
    expect(run.stdout.some((line) => line.startsWith('!!'))).toBe(false);
    expect(sha256(file)).toBe(before);
    const backup = run.stdout[0]!.replace(/^backup: /, '');
    expect(path.dirname(backup)).toBe(dir);
    expect(existsSync(backup)).toBe(true);

    expect(await hubCounts(workspaceId)).toMatchObject({
      sources: 4,
      items: 4,
      item_sources: 4,
      item_versions: 1,
      runs: 3,
      item_topics: 2,
      account_health: 1,
    });
    const { rows: imported } = await systemPool.query(
      `select channel, action, params, backend, social_account_id, enabled, every_minutes, max_items, fail_count, empty_count, label
         from sources where workspace_id = $1 order by every_minutes`,
      [workspaceId],
    );
    expect(imported).toEqual([
      expect.objectContaining({ channel: 'reddit', social_account_id: reddit, enabled: false, every_minutes: 5, max_items: 100 }),
      expect.objectContaining({ channel: 'threads', params: { q: 'học máy', type: 'recent' }, social_account_id: null, enabled: true, label: 'ML' }),
      expect.objectContaining({ channel: 'facebook', social_account_id: facebook, enabled: true, fail_count: 1 }),
      expect.objectContaining({ channel: 'x', social_account_id: null, enabled: false, empty_count: 2, label: 'X home' }),
    ]);
    expect(run.stdout).toContain('unmapped accounts (their opencli sources are disabled): collector (x)');

    const { rows: runs } = await systemPool.query(
      `select job_id, error_code, error_message, warnings, finished_at = started_at as closed_at_start
         from runs where workspace_id = $1 order by started_at`,
      [workspaceId],
    );
    expect(runs).toEqual([
      { job_id: null, error_code: null, error_message: null, warnings: [{ code: 'EMPTY_STREAK' }], closed_at_start: false },
      { job_id: null, error_code: 'CHECKPOINT', error_message: 'checkpoint', warnings: [], closed_at_start: false },
      { job_id: null, error_code: 'INTERRUPTED', error_message: 'unfinished in the legacy collector', warnings: [], closed_at_start: true },
    ]);

    const { rows: topics } = await systemPool.query(
      `select i.native_id, t.topics, t.model, t.rev = i.text_rev as current
         from item_topics t join items i on i.id = t.item_id where t.workspace_id = $1 order by i.native_id`,
      [workspaceId],
    );
    expect(topics).toEqual([
      { native_id: 'f2', topics: ['politics'], model: 'qwen2.5:7b', current: false },
      { native_id: 't1', topics: ['ai', 'tech'], model: 'qwen2.5:7b', current: true },
    ]);

    const { rows: health } = await systemPool.query(
      `select social_account_id, strikes, runs_today, to_char(runs_day, 'YYYY-MM-DD') as day, locked_until > now() as locked
         from account_health where workspace_id = $1`,
      [workspaceId],
    );
    expect(health).toEqual([{ social_account_id: facebook, strikes: 2, runs_today: 7, day: '2026-11-20', locked: true }]);
    const { rows: limits } = await systemPool.query(
      `select platform, daily_run_cap, active_hours_start, active_hours_end from social_accounts where workspace_id = $1 order by platform`,
      [workspaceId],
    );
    // Legacy hours [8, 24) are the hub's [8, 0).
    expect(limits).toEqual([
      { platform: 'facebook', daily_run_cap: 12, active_hours_start: 8, active_hours_end: 0 },
      { platform: 'reddit', daily_run_cap: 12, active_hours_start: 8, active_hours_end: 0 },
    ]);
    // The legacy collector has been posting with the mapped accounts: they skip the ramp-up.
    const { rows: rampUp } = await systemPool.query(
      `select account_id, ramp_up, per_hour from write_limits where workspace_id = $1 order by account_id`,
      [workspaceId],
    );
    expect(rampUp).toEqual(
      [facebook, reddit].sort().map((id) => ({ account_id: id, ramp_up: false, per_hour: null })),
    );
    const { rows: audit } = await systemPool.query(`select actor_id, target from audit_log where workspace_id = $1 and action = 'legacy.imported'`, [
      workspaceId,
    ]);
    expect(audit).toEqual([{ actor_id: 'cli:tester', target: 'full.db' }]);
  });

  it('runs again without duplicating anything, and brings later legacy edits over', async () => {
    const { file, workspaceId, importArgs } = await setup('rerun');
    expect((await hub(importArgs)).code).toBe(0);
    const first = await hubCounts(workspaceId);
    const revsOf = async () =>
      Object.fromEntries(
        (
          await systemPool.query<{ native_id: string; rev: string; text_rev: string }>(
            `select native_id, rev, text_rev from items where workspace_id = $1`,
            [workspaceId],
          )
        ).rows.map((r) => [r.native_id, { rev: Number(r.rev), textRev: Number(r.text_rev) }]),
      );
    const before = await revsOf();

    expect((await hub(importArgs)).code).toBe(0);
    expect(await hubCounts(workspaceId)).toEqual(first);
    // Nothing changed in the legacy database: no item shows up again in the changes feed.
    expect(await revsOf()).toEqual(before);

    // The legacy daemon kept collecting before it was frozen: an edit and a new item.
    const db = openDatabase(file);
    db.prepare(`update items set text = 'Khoá học máy nâng cao', last_seen_at = ?, rev = 6 where id = 1`).run(iso(HOUR));
    db.prepare(`insert into item_versions (item_id, text, seen_at) values (1, 'Khoá học máy cơ bản cho người mới', ?)`).run(iso(HOUR));
    db.prepare(
      `insert into items (id, channel, native_id, url, author, text, posted_at, first_seen_at, last_seen_at, raw, rev) values (5, 'threads', 't2', 'u', null, 'mới', null, ?, ?, '{}', 7)`,
    ).run(iso(HOUR), iso(HOUR));
    db.prepare(`insert into item_sources (item_id, source_id, first_seen_at) values (5, 1, ?)`).run(iso(HOUR));
    db.prepare(`update items set url = 'https://x.com/i/status/moved', last_seen_at = ? where native_id = 'x1'`).run(iso(HOUR));
    db.close();

    const third = await hub(importArgs);
    expect(third.code).toBe(0);
    expect(await hubCounts(workspaceId)).toMatchObject({ items: first.items! + 1, item_versions: first.item_versions! + 1, sources: first.sources });
    const { rows: after } = await systemPool.query<{ text: string; rev: string }>(`select text, rev from items where workspace_id = $1 and native_id = 't1'`, [
      workspaceId,
    ]);
    expect(after[0]!.text).toBe('Khoá học máy nâng cao');
    const revs = await revsOf();
    // An edit is a change and a new text; a new url only a change, its labels stay current.
    expect(revs['t1']!.rev).toBeGreaterThan(before['t1']!.rev);
    expect(revs['t1']!.textRev).toBeGreaterThan(before['t1']!.textRev);
    expect(revs['x1']!.rev).toBeGreaterThan(before['x1']!.rev);
    expect(revs['x1']!.textRev).toBe(before['x1']!.textRev);
    expect(revs['f1']).toEqual(before['f1']);
    const backups = readdirSync(dir).filter((name) => name.startsWith('rerun.pre-import-'));
    expect(backups).toHaveLength(3);
  });

  it('legacy labels of another text than the hub has are stale, and never replace the hub\'s own', async () => {
    const hubPost = async (workspaceId: string, nativeId: string, text: string) =>
      (
        await systemPool.query<{ id: string; text_rev: string }>(
          `insert into items (workspace_id, channel, native_id, url, text, last_seen_at) values ($1, 'threads', $2, 'u', $3, now() + interval '1 day') returning id, text_rev`,
          [workspaceId, nativeId, text],
        )
      ).rows[0]!;
    const labelsOf = async (itemId: string) =>
      (await systemPool.query(`select topics, rev::int, model from item_topics where item_id = $1`, [itemId])).rows;

    // The hub read t1 itself, with a newer text, and has not labelled it: the legacy labels (current
    // for the legacy text) are kept as stale, so the hub's classifier labels its text.
    const unlabelled = await setup('labels-other-text');
    const read = await hubPost(unlabelled.workspaceId, 't1', 'Khoá học máy, bản mới');
    expect((await hub(unlabelled.importArgs)).code).toBe(0);
    expect(await labelsOf(read.id)).toEqual([{ topics: ['ai', 'tech'], rev: 0, model: 'qwen2.5:7b' }]);

    // The hub labelled its text already: the import leaves those labels alone.
    const labelled = await setup('labels-hub-own');
    const own = await hubPost(labelled.workspaceId, 't1', 'Khoá học máy, bản mới');
    await systemPool.query(`insert into item_topics (item_id, workspace_id, topics, rev, model) values ($1, $2, '["politics"]', $3, 'hub-model')`, [
      own.id,
      labelled.workspaceId,
      own.text_rev,
    ]);
    expect((await hub(labelled.importArgs)).code).toBe(0);
    expect(await labelsOf(own.id)).toEqual([{ topics: ['politics'], rev: Number(own.text_rev), model: 'hub-model' }]);
  });

  it('enables a source once its account is mapped on a later run', async () => {
    const { workspaceId, importArgs, facebook } = await setup('late-map');
    const withoutFacebook = importArgs.filter((arg) => arg !== `Agent=${facebook}`);
    withoutFacebook.splice(withoutFacebook.indexOf('--account'), 1);
    expect((await hub(withoutFacebook)).code).toBe(0);
    const group = () =>
      systemPool.query(`select social_account_id, enabled from sources where workspace_id = $1 and channel = 'facebook'`, [workspaceId]);
    expect((await group()).rows).toEqual([{ social_account_id: null, enabled: false }]);
    expect((await hub(importArgs)).code).toBe(0);
    expect((await group()).rows).toEqual([{ social_account_id: facebook, enabled: true }]);
  });

  it('finds imported items without regard to diacritics', async () => {
    const { workspaceId, importArgs } = await setup('search');
    expect((await hub(importArgs)).code).toBe(0);
    const search = (q: string) =>
      createTenantDb(appPool).withTenant(workspaceId, async (tx) => {
        const { rows } = await tx.execute<{ native_id: string }>(
          sql`select native_id from items where search @@ plainto_tsquery('simple'::regconfig, public.immutable_unaccent(${q})) order by native_id`,
        );
        return rows.map((r) => r.native_id);
      });
    expect(await search('hoc may')).toEqual(['t1']);
    expect(await search('can lam app')).toEqual(['f1']);
    expect(await search('Bình')).toEqual(['f1']);
  });

  it('turns off the sources of an account the legacy collector never read, and maps unknown error codes', async () => {
    const { file, workspaceId, importArgs } = await setup('never-read', { dailyRuns: 0 });
    const db = openDatabase(file);
    db.prepare(`update runs set error_code = 'SOMETHING_NEW' where id in (2, 3)`).run();
    db.close();
    const run = await hub(importArgs);
    expect(run.code).toBe(0);
    expect(run.stdout.some((line) => line.includes('imported disabled'))).toBe(true);
    const { rows: imported } = await systemPool.query(`select channel, enabled from sources where workspace_id = $1 and backend = 'account' order by channel`, [
      workspaceId,
    ]);
    expect(imported).toEqual([
      { channel: 'facebook', enabled: false },
      { channel: 'reddit', enabled: false },
      { channel: 'x', enabled: false },
    ]);
    const { rows: runs } = await systemPool.query(`select error_code from runs where workspace_id = $1 order by started_at`, [workspaceId]);
    expect(runs.map((r) => r.error_code)).toEqual([null, 'INTERNAL', 'INTERNAL']);
  });

  it('refuses a workspace the hub already collects for, until the cutover is rolled back', async () => {
    const { workspaceId, importArgs } = await setup('after-cutover');
    await systemPool.query('update workspace_settings set cutover_done = true where workspace_id = $1', [workspaceId]);
    const refused = await hub(importArgs);
    expect(refused).toMatchObject({ code: 1, stderr: [expect.stringContaining('already cut over')] });
    expect(await hubCounts(workspaceId)).toMatchObject({ sources: 0, items: 0 });
    expect((await hub(['cutover', '--workspace', workspaceId, '--rollback'])).code).toBe(0);
    expect((await hub(importArgs)).code).toBe(0);
  });

  it('a hub write racing the import waits for it, so a changes reader cannot skip the imported revs', async () => {
    const { file, workspaceId } = await setup('rev-race');
    const legacyDb = openLegacy(file);
    const legacy = readLegacy(legacyDb);
    legacyDb.close();
    const { rows: hubSource } = await systemPool.query<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes) values ($1, 'facebook', 'group', '{"group":"race"}', 'public', 60) returning id`,
      [workspaceId],
    );
    const tenantDb = createTenantDb(appPool);
    // Holds the import's transaction open after its last write, as a slow import would.
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held: TenantDb = {
      withTenant: (ws, fn) =>
        tenantDb.withTenant(ws, async (tx) => {
          const result = await fn(tx);
          entered();
          await gate;
          return result;
        }),
    };
    const imported = importLegacy(held, legacy, { workspaceId, accounts: new Map(), file: 'rev-race.db', actor: 'cli:test' });
    await inside;

    const tenant = new TenantTx();
    const store = new ItemStore(tenant);
    const hubPost = { channel: 'facebook' as const, nativeId: 'hub-1', url: 'https://www.facebook.com/groups/race/posts/1/', author: null, text: 'mới', postedAt: null, raw: {} };
    const written = tenantDb.withTenant(workspaceId, (tx) => tenant.run(workspaceId, tx, () => store.upsert(hubSource[0]!.id, [hubPost])));
    const waiting = async () =>
      (
        await systemPool.query<{ n: number }>(
          `select count(*)::int as n from pg_locks
            where locktype = 'advisory' and not granted and ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
          [`items:${workspaceId}`],
        )
      ).rows[0]!.n > 0;
    const deadline = Date.now() + 10_000;
    while (!(await waiting())) {
      if (Date.now() > deadline) throw new Error('the hub write did not wait for the import');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await hubCounts(workspaceId)).toMatchObject({ items: 0 });

    release();
    await imported;
    expect(await written).toEqual({ new: 1, updated: 0 });
    const { rows } = await systemPool.query<{ native_id: string; rev: string }>(`select native_id, rev from items where workspace_id = $1 order by rev`, [
      workspaceId,
    ]);
    // Every imported rev is below the hub write's: a reader past the hub item has seen them all.
    expect(rows.map((r) => r.native_id)).toEqual(['t1', 'f1', 'x1', 'f2', 'hub-1']);
  });

  it('refuses bad input before touching anything', async () => {
    const { file, workspaceId } = await setup('refuse');
    expect((await hub(['import-sqlite', '--workspace', workspaceId])).code).toBe(2);
    expect((await hub(['import-sqlite', '--db', file, '--workspace', 'nope'])).code).toBe(2);
    const missing = await hub(['import-sqlite', '--db', path.join(dir, 'missing.db'), '--workspace', workspaceId]);
    expect(missing).toMatchObject({ code: 1, stderr: [expect.stringContaining('legacy database not found')] });
    const badMap = await hub(['import-sqlite', '--db', file, '--workspace', workspaceId, '--account', 'Agent']);
    expect(badMap.code).toBe(1);
    const otherWorkspace = await hub(['import-sqlite', '--db', file, '--workspace', randomUUID()]);
    expect(otherWorkspace).toMatchObject({ code: 1, stderr: [expect.stringContaining('workspace not found')] });
    const foreignAccount = await hub(['import-sqlite', '--db', file, '--workspace', workspaceId, '--account', `Agent=${randomUUID()}`]);
    expect(foreignAccount).toMatchObject({ code: 1, stderr: [expect.stringContaining('no such social account')] });
    expect(await hubCounts(workspaceId)).toMatchObject({ sources: 0, items: 0, legacy_id_map: 0 });
  });
});

describe('hub cutover', () => {
  const flag = async (workspaceId: string) =>
    (await systemPool.query<{ cutover_done: boolean }>('select cutover_done from workspace_settings where workspace_id = $1', [workspaceId])).rows[0]!
      .cutover_done;

  it('sets cutover_done only when the check matches, and rolls it back', async () => {
    const { file, workspaceId, importArgs } = await setup('cutover');
    const check = ['cutover', '--workspace', workspaceId, '--check', '--db', file];
    const done = ['cutover', '--workspace', workspaceId, '--done', '--db', file];

    expect((await hub(check)).code).toBe(1); // nothing imported yet
    const refused = await hub(done);
    expect(refused.code).toBe(1);
    expect(refused.stdout.at(-1)).toContain('cutover refused');
    expect(await flag(workspaceId)).toBe(false);

    expect((await hub(importArgs)).code).toBe(0);
    const ok = await hub(check);
    expect(ok.code).toBe(0);
    expect(ok.stdout.at(-1)).toBe('cutover_done: false');
    expect((await hub(done)).code).toBe(0);
    expect(await flag(workspaceId)).toBe(true);
    expect((await hub(done)).stdout.at(-1)).toContain('already done');

    const back = await hub(['cutover', '--workspace', workspaceId, '--rollback']);
    expect(back).toMatchObject({ code: 0, stdout: [expect.stringContaining('rolled back')] });
    expect(await flag(workspaceId)).toBe(false);

    // A legacy row missing in the hub (here: a deleted run) blocks the cutover again.
    await systemPool.query(`delete from runs where workspace_id = $1 and error_code = 'CHECKPOINT'`, [workspaceId]);
    const mismatch = await hub(check);
    expect(mismatch.code).toBe(1);
    expect(mismatch.stdout.find((line) => line.startsWith('!!'))).toMatch(/runs\s+3\s+2$/);
    expect((await hub(done)).code).toBe(1);
    expect(await flag(workspaceId)).toBe(false);

    const { rows } = await systemPool.query<{ action: string }>(
      `select action from audit_log where workspace_id = $1 and action like 'workspace.cutover%' order by at`,
      [workspaceId],
    );
    expect(rows.map((r) => r.action)).toEqual(['workspace.cutover_done', 'workspace.cutover_rolled_back']);
  });

  it('needs exactly one mode and the legacy file for a check', async () => {
    const workspaceId = randomUUID();
    expect((await hub(['cutover', '--workspace', workspaceId])).code).toBe(2);
    expect((await hub(['cutover', '--workspace', workspaceId, '--check', '--rollback'])).code).toBe(2);
    expect((await hub(['cutover', '--workspace', workspaceId, '--check'])).code).toBe(2);
  });
});
