import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import { POOL_DB, type PoolDb } from '../../src/platform/db/with-pool.ts';
import { expectSqlState } from './helpers.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { addToCatalog, groupKey, newFeed, newIndustry, newWorkspace } from './pool-helpers.ts';

const DISCOVERY_TABLES = ['group_candidate_scores', 'group_candidates', 'group_discovery_industries', 'group_searches'];
const POOL_FRAME = { 'app.pool': 'on' };

let hub: TestHub;
let systemPool: pg.Pool;
let appPool: pg.Pool;

const poolDb = () => hub.app.get<PoolDb>(POOL_DB);

/** Runs `query` as hub_app in a transaction with the given GUCs set locally, then rolls back. */
async function asApp<T extends pg.QueryResultRow>(gucs: Record<string, string>, query: string, params: unknown[] = []): Promise<T[]> {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    for (const [name, value] of Object.entries(gucs)) await client.query('select set_config($1, $2, true)', [name, value]);
    return (await client.query<T>(query, params)).rows;
  } finally {
    await client.query('rollback');
    client.release();
  }
}

/** Like `asApp`, but commits. */
async function asAppCommit<T extends pg.QueryResultRow>(gucs: Record<string, string>, query: string, params: unknown[] = []): Promise<T[]> {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    for (const [name, value] of Object.entries(gucs)) await client.query('select set_config($1, $2, true)', [name, value]);
    const rows = (await client.query<T>(query, params)).rows;
    await client.query('commit');
    return rows;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

const admit = (industryId: string, group: string, gucs: Record<string, string> = POOL_FRAME) =>
  asAppCommit<{ changed: boolean }>(gucs, 'select lookup.admit_group_source($1, $2, $3) as changed', [industryId, group, 'auto: 4/20 buyer posts']).then(
    (rows) => rows[0]!.changed,
  );

const retire = (industryId: string, group: string) =>
  asAppCommit<{ changed: boolean }>(POOL_FRAME, 'select lookup.retire_group_source($1, $2, $3) as changed', [industryId, group, 'retired: 2 new posts']).then(
    (rows) => rows[0]!.changed,
  );

async function catalogRow(industryId: string, group: string) {
  const { rows } = await systemPool.query<{ enabled: boolean; created_by: string; note: string | null }>(
    `select enabled, created_by, note from industry_sources where industry_id = $1 and channel = 'facebook' and action = 'group' and params = $2`,
    [industryId, { group }],
  );
  return rows;
}

/** A source the workspace added itself; `backend` account or public. */
async function newSource(workspaceId: string, backend: 'public' | 'account', params: Record<string, string>): Promise<string> {
  const action = 'group' in params ? 'group' : 'feed';
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into sources (workspace_id, channel, action, params, backend, every_minutes)
     values ($1, 'facebook', $2, $3, $4, 60) returning id`,
    [workspaceId, action, params, backend],
  );
  return rows[0]!.id;
}

/** An item of the workspace at `url`, read by its own source or served by a pool feed; answers its id. */
async function newItem(workspaceId: string, from: string | { feed: string }, url: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, text) values ($1, 'facebook', $2, $3, 'Cần tư vấn') returning id`,
    [workspaceId, randomUUID(), url],
  );
  const id = rows[0]!.id;
  if (typeof from === 'string') await systemPool.query('insert into item_sources (workspace_id, item_id, source_id) values ($1, $2, $3)', [workspaceId, id, from]);
  else await systemPool.query('insert into item_pool_feeds (workspace_id, item_id, pool_feed_id) values ($1, $2, $3)', [workspaceId, id, from.feed]);
  return id;
}

async function newLead(workspaceId: string, itemId: string): Promise<void> {
  await systemPool.query(
    `insert into leads (workspace_id, item_id, status) values ($1, $2, 'detected')`,
    [workspaceId, itemId],
  );
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 3 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  hub = await startTestHub();
});

afterAll(async () => {
  await hub?.close();
  await appPool?.end();
  await systemPool?.end();
});

describe('discovery tables', () => {
  it('force RLS with the pool frame as the only hub_app policy', async () => {
    const { rows } = await systemPool.query<{ relname: string; rls: boolean; force: boolean; policies: string[] }>(
      `select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as force,
              array(select p.polname::text from pg_policy p where p.polrelid = c.oid order by 1) as policies
         from pg_class c where c.relname = any ($1) order by 1`,
      [DISCOVERY_TABLES],
    );
    expect(rows).toEqual(DISCOVERY_TABLES.map((relname) => ({ relname, rls: true, force: true, policies: ['pool_frame'] })));
  });

  it('show candidates only inside a pool frame and keep scores append-only', async () => {
    const industry = await newIndustry(systemPool, 'Discovery frame');
    const candidate = await poolDb().withPool(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`insert into group_candidates (channel, group_key, found_by, found_industry_id) values ('facebook', 'frame-check', 'search', ${industry}) returning id`,
      );
      const id = rows[0]!.id;
      await tx.execute(
        sql`insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason) values (${id}, ${industry}, 'probe', 20, 4, 'admitted', '4/20 buyer posts')`,
      );
      return id;
    });

    expect(await asApp({}, 'select id from group_candidates where id = $1', [candidate])).toEqual([]);
    expect(await asApp({ ...POOL_FRAME, 'app.workspace_id': randomUUID() }, 'select id from group_candidates where id = $1', [candidate])).toEqual([]);
    expect(await asApp(POOL_FRAME, 'select id from group_candidates where id = $1', [candidate])).toEqual([{ id: candidate }]);
    await expect(poolDb().withPool((tx) => tx.execute(sql`update group_candidate_scores set buyer_posts = 0 where candidate_id = ${candidate}`))).rejects.toThrow();
    await expect(poolDb().withPool((tx) => tx.execute(sql`delete from group_candidate_scores where candidate_id = ${candidate}`))).rejects.toThrow();
  });

  it('keep one candidate per group key', async () => {
    await poolDb().withPool((tx) => tx.execute(sql`insert into group_candidates (channel, group_key, found_by) values ('facebook', 'one-key', 'feed')`));
    await expect(
      poolDb().withPool((tx) => tx.execute(sql`insert into group_candidates (channel, group_key, found_by) values ('facebook', 'one-key', 'feed')`)),
    ).rejects.toThrow();
  });
});

describe('admitting and retiring a discovered group', () => {
  it('adds an enabled discovery row, re-enables a retired one and reports each change once', async () => {
    const industry = await newIndustry(systemPool, 'Discovery admit');
    expect(await admit(industry, 'spa-review')).toBe(true);
    expect(await catalogRow(industry, 'spa-review')).toEqual([{ enabled: true, created_by: 'discovery', note: 'auto: 4/20 buyer posts' }]);
    expect(await admit(industry, 'spa-review')).toBe(false);

    expect(await retire(industry, 'spa-review')).toBe(true);
    expect(await catalogRow(industry, 'spa-review')).toEqual([{ enabled: false, created_by: 'discovery', note: 'retired: 2 new posts' }]);
    expect(await retire(industry, 'spa-review')).toBe(false);

    expect(await admit(industry, 'spa-review')).toBe(true);
    expect((await catalogRow(industry, 'spa-review'))[0]!.enabled).toBe(true);
  });

  it('never changes a row an operator added, enabled or not', async () => {
    const industry = await newIndustry(systemPool, 'Discovery operator');
    const listed = await addToCatalog(systemPool, industry, groupKey('operator-group'));
    const switchedOff = await addToCatalog(systemPool, industry, groupKey('operator-off'));
    await systemPool.query('update industry_sources set enabled = false where id = $1', [switchedOff]);

    expect(await admit(industry, 'operator-group')).toBe(false);
    expect(await admit(industry, 'operator-off')).toBe(false);
    expect(await retire(industry, 'operator-group')).toBe(false);
    const { rows } = await systemPool.query('select id, enabled, created_by, note from industry_sources where industry_id = $1 order by id', [industry]);
    expect(rows).toEqual(
      [
        { id: listed, enabled: true, created_by: 'test', note: null },
        { id: switchedOff, enabled: false, created_by: 'test', note: null },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  });

  it('admits nothing to an industry that is not approved', async () => {
    const industry = await newIndustry(systemPool, 'Discovery retired industry');
    await systemPool.query(`update industries set status = 'retired' where id = $1`, [industry]);
    expect(await admit(industry, 'some-group')).toBe(false);
    expect(await catalogRow(industry, 'some-group')).toEqual([]);
  });

  it('refuses outside a pool frame and refuses a key that is not one', async () => {
    const industry = await newIndustry(systemPool, 'Discovery outside');
    await expectSqlState(admit(industry, 'outside', {}), '42501');
    await expectSqlState(admit(industry, 'outside', { ...POOL_FRAME, 'app.workspace_id': randomUUID() }), '42501');
    await expectSqlState(
      asAppCommit({}, 'select lookup.retire_group_source($1, $2, $3)', [industry, 'outside', 'x']),
      '42501',
    );
    await expectSqlState(admit(industry, 'Not A Key'), '22023');
    expect(await catalogRow(industry, 'outside')).toEqual([]);
  });

  it('lists every catalog group, lower-cased, inside the pool frame and nothing outside it', async () => {
    const industry = await newIndustry(systemPool, 'Discovery catalog groups');
    const off = await addToCatalog(systemPool, industry, groupKey('Catalog-Operator'));
    await systemPool.query('update industry_sources set enabled = false where id = $1', [off]);
    await admit(industry, 'catalog-auto');

    const rows = await asApp<{ group_key: string; created_by: string; enabled: boolean }>(
      POOL_FRAME,
      'select group_key, created_by, enabled from lookup.catalog_groups() where industry_id = $1 order by group_key',
      [industry],
    );
    expect(rows).toEqual([
      { group_key: 'catalog-auto', created_by: 'discovery', enabled: true },
      { group_key: 'catalog-operator', created_by: 'test', enabled: false },
    ]);
    const ws = await newWorkspace(hub, systemPool, 'discovery-catalog-groups', industry);
    expect(await asApp({ 'app.workspace_id': ws }, 'select * from lookup.catalog_groups()')).toEqual([]);
  });
});

describe('live industries', () => {
  it('lists approved industries a live workspace picked, with or without a catalog, in a pool frame only', async () => {
    const empty = await newIndustry(systemPool, 'Discovery live empty');
    const unpicked = await newIndustry(systemPool, 'Discovery live unpicked');
    const gone = await newIndustry(systemPool, 'Discovery live deleted workspace');
    await newWorkspace(hub, systemPool, 'discovery-live', empty);
    const deleted = await newWorkspace(hub, systemPool, 'discovery-live-deleted', gone);
    await systemPool.query('update organization set deleted_at = now() where id = $1', [deleted]);

    const live = (await asApp<{ industry_id: string }>(POOL_FRAME, 'select industry_id from lookup.live_industries()')).map((r) => r.industry_id);
    expect(live).toContain(empty);
    expect(live).not.toContain(unpicked);
    expect(live).not.toContain(gone);
    expect(await asApp({}, 'select industry_id from lookup.live_industries()')).toEqual([]);
  });
});

describe('discovery industries', () => {
  it('lists live industries and priority ones no workspace uses, each with its live flag, in a pool frame only', async () => {
    const used = await newIndustry(systemPool, 'Discovery used');
    const warm = await newIndustry(systemPool, 'Discovery priority unused');
    const cold = await newIndustry(systemPool, 'Discovery not priority unused');
    const retired = await newIndustry(systemPool, 'Discovery priority retired');
    await newWorkspace(hub, systemPool, 'discovery-used', used);
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query('update industries set priority = false where id = any($1)', [[warm, retired]]); });
    await systemPool.query('update industries set priority = true where id = any($1)', [[warm, retired]]);
    await systemPool.query(`update industries set status = 'retired' where id = $1`, [retired]);

    const rows = await asApp<{ industry_id: string; live: boolean }>(POOL_FRAME, 'select industry_id, live from lookup.discovery_industries()');
    const live = new Map(rows.map((r) => [r.industry_id, r.live]));
    expect(live.get(used)).toBe(true);
    expect(live.get(warm)).toBe(false);
    expect(live.has(cold)).toBe(false);
    expect(live.has(retired)).toBe(false);
    expect(await asApp({}, 'select industry_id from lookup.discovery_industries()')).toEqual([]);
  });
});

describe('groups seen in account feeds', () => {
  it('answers de-duplicated keys of account items only, after the given time, in a pool frame only', async () => {
    const before = new Date();
    const one = await newWorkspace(hub, systemPool, 'discovery-feed-one', null);
    const two = await newWorkspace(hub, systemPool, 'discovery-feed-two', null);
    const accountOne = await newSource(one, 'account', {});
    const accountTwo = await newSource(two, 'account', { group: 'whatever' });
    const publicTwo = await newSource(two, 'public', { group: 'public-only' });
    await newItem(one, accountOne, 'https://www.facebook.com/groups/Feed-Shared/posts/1/');
    await newItem(two, accountTwo, 'https://m.facebook.com/groups/feed-shared/permalink/2/');
    await newItem(two, accountTwo, 'https://www.facebook.com/groups/123456789/posts/3/');
    await newItem(two, accountTwo, 'https://www.facebook.com/someone/posts/4');
    await newItem(two, publicTwo, 'https://www.facebook.com/groups/public-only/posts/5/');

    const seen = (await asApp<{ group_key: string }>(POOL_FRAME, 'select group_key from lookup.feed_seen_groups($1)', [before])).map((r) => r.group_key);
    expect(seen).toEqual(['123456789', 'feed-shared']);
    expect(await asApp(POOL_FRAME, 'select group_key from lookup.feed_seen_groups(now() + interval $$1 hour$$)')).toEqual([]);
    expect(await asApp({ 'app.workspace_id': one }, 'select group_key from lookup.feed_seen_groups($1)', [before])).toEqual([]);
  });
});

describe('leads from a discovered group', () => {
  it('counts leads of the industry served by the pool feed of that group since the given time', async () => {
    const industry = await newIndustry(systemPool, 'Discovery leads');
    const other = await newIndustry(systemPool, 'Discovery leads other');
    const ws = await newWorkspace(hub, systemPool, 'discovery-leads', industry);
    const otherWs = await newWorkspace(hub, systemPool, 'discovery-leads-other', other);
    const group = `leads-group-${randomUUID().slice(0, 8)}`;
    const feed = { feed: await newFeed(systemPool, group) };
    const own = await newSource(ws, 'public', { group: 'leads-own' });
    await newLead(ws, await newItem(ws, feed, `https://www.facebook.com/groups/${group}/posts/1/`));
    await newLead(ws, await newItem(ws, feed, `https://www.facebook.com/groups/${group}/posts/2/`));
    await newItem(ws, feed, `https://www.facebook.com/groups/${group}/posts/3/`);
    await newLead(ws, await newItem(ws, own, 'https://www.facebook.com/groups/leads-own/posts/4/'));
    await newLead(otherWs, await newItem(otherWs, feed, `https://www.facebook.com/groups/${group}/posts/5/`));

    const count = (gucs: Record<string, string>, since: string) =>
      asApp<{ n: number }>(gucs, 'select lookup.group_feed_leads($1, $2, $3::timestamptz) as n', [industry, group, since]).then((r) => r[0]!.n);
    expect(await count(POOL_FRAME, '-infinity')).toBe(2);
    expect(await count(POOL_FRAME, 'infinity')).toBe(0);
    expect(await count({}, '-infinity')).toBe(0);
  });
});
