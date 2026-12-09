import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import { POOL_DB, type PoolDb } from '../../src/platform/db/with-pool.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import type { TenantDb } from '../../src/platform/db/with-tenant.ts';
import { sql } from 'drizzle-orm';
import { expectSqlState } from './helpers.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { addToCatalog as addToCatalogIn, groupKey, newIndustry as newIndustryIn, newWorkspace as newWorkspaceIn, type Key } from './pool-helpers.ts';

const POOL_TABLES = ['pool_feeds', 'pool_item_feeds', 'pool_item_labels', 'pool_items', 'pool_llm_calls'];

let hub: TestHub;
let systemPool: pg.Pool;
let appPool: pg.Pool;

const key = groupKey;
const newIndustry = (name: string) => newIndustryIn(systemPool, name);
const addToCatalog = (industryId: string, k: Key) => addToCatalogIn(systemPool, industryId, k);
const newWorkspace = (label: string, industryId: string | null) => newWorkspaceIn(hub, systemPool, label, industryId);

async function newFeed(k: Key): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    'insert into pool_feeds (channel, action, params) values ($1, $2, $3) returning id',
    [k.channel, k.action, k.params],
  );
  return rows[0]!.id;
}

/** A pool post read by `feedId`; `ageDays` back-dates it. */
async function newPost(feedId: string, nativeId: string, text: string, ageDays = 0): Promise<{ id: string; textRev: number }> {
  const { rows } = await systemPool.query<{ id: string; text_rev: string }>(
    `insert into pool_items (channel, native_id, url, text, first_seen_at)
     values ('facebook', $1, 'https://www.facebook.com/groups/g/posts/' || $1 || '/', $2, now() - make_interval(days => $3))
     returning id, text_rev`,
    [nativeId, text, ageDays],
  );
  await systemPool.query('insert into pool_item_feeds (pool_item_id, feed_id) values ($1, $2)', [rows[0]!.id, feedId]);
  return { id: rows[0]!.id, textRev: Number(rows[0]!.text_rev) };
}

/** Saves a label of `textRev` for the industry and answers its rev. */
async function label(postId: string, industryId: string, textRev: number, match: boolean): Promise<number> {
  const { rows } = await systemPool.query<{ rev: string }>(
    `insert into pool_item_labels (pool_item_id, industry_id, text_rev, topics, industry_match, model, rev, classified_at)
     values ($1, $2, $3, '[]', $4, 'fake-model', nextval('pool_rev_seq'), now())
     on conflict (pool_item_id, industry_id) do update
       set text_rev = excluded.text_rev, industry_match = excluded.industry_match, rev = excluded.rev
     returning rev`,
    [postId, industryId, textRev, match],
  );
  return Number(rows[0]!.rev);
}

/** Runs `query` as hub_app in a transaction with the given GUCs set locally. */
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

interface DeliveryRow {
  native_id: string | null;
  rev: string | null;
  head_rev: string;
  industry_match: boolean | null;
  pool_feed_ids: string[] | null;
}

const delivery = (workspaceId: string, afterRev: number, limit = 10) =>
  asApp<DeliveryRow>({ 'app.workspace_id': workspaceId }, 'select * from lookup.pool_delivery($1, $2)', [afterRev, limit]);
/** The delivered posts, without the head-only row of an empty page. */
const delivered = async (workspaceId: string, afterRev: number, limit = 10) => (await delivery(workspaceId, afterRev, limit)).filter((r) => r.rev !== null);

const nulls = {
  channel: null, native_id: null, url: null, author: null, text: null, posted_at: null, raw: null,
  topics: null, industry_match: null, model: null, rev: null, pool_feed_ids: null,
};

const poolDb = () => hub.app.get<PoolDb>(POOL_DB);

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

describe('the pool frame', () => {
  it('forces RLS on every pool table, with the pool frame as the only hub_app policy', async () => {
    const { rows } = await systemPool.query<{ relname: string; rls: boolean; force: boolean; policies: string[] }>(
      `select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as force,
              array(select p.polname::text from pg_policy p where p.polrelid = c.oid order by 1) as policies
         from pg_class c where c.relname = any ($1) order by 1`,
      [POOL_TABLES],
    );
    expect(rows).toEqual(POOL_TABLES.map((relname) => ({ relname, rls: true, force: true, policies: ['pool_frame'] })));
  });

  it('shows hub_app pool rows only inside withPool, never with a workspace set, and never inside a tenant frame', async () => {
    const feed = await newFeed(key('frame-check'));

    expect(await asApp({}, 'select id from pool_feeds where id = $1', [feed])).toEqual([]);
    expect(await asApp({ 'app.pool': 'on', 'app.workspace_id': '00000000-0000-4000-8000-000000000001' }, 'select id from pool_feeds where id = $1', [feed])).toEqual([]);
    const client = await appPool.connect();
    try {
      await expectSqlState(client.query(`insert into pool_feeds (channel, action, params) values ('facebook', 'group', '{"group":"outside"}')`), '42501');
    } finally {
      client.release();
    }

    const seen = await poolDb().withPool(async (tx) => {
      await tx.execute(sql`insert into pool_feeds (channel, action, params) values ('facebook', 'group', '{"group":"inside-frame"}')`);
      return (await tx.execute<{ id: string }>(sql`select id from pool_feeds where id = ${feed}`)).rows;
    });
    expect(seen).toEqual([{ id: feed }]);

    const ws = await newWorkspace('pool-frame', null);
    const tenantDb = hub.app.get<TenantDb>(TENANT_DB);
    const { tenantFrame } = await import('../../src/platform/db/tenant-frame.ts');
    await expect(
      tenantDb.withTenant(ws, (tx) => tenantFrame.run({ workspaceId: ws, tx }, () => poolDb().withPool(async () => 1))),
    ).rejects.toThrow(/inside a tenant transaction/);
  });

  it('keeps pool usage rows append-only', async () => {
    const industry = await newIndustry('Pool usage');
    await poolDb().withPool(async (tx) => {
      await tx.execute(
        sql`insert into pool_llm_calls (industry_id, task, model, prompt_version, input_sha256, latency_ms, ok) values (${industry}, 'classify', 'm', 'v1', 'x', 1, true)`,
      );
    });
    await expect(poolDb().withPool((tx) => tx.execute(sql`delete from pool_llm_calls where industry_id = ${industry}`))).rejects.toThrow();
  });
});

describe('reading the pool from a workspace', () => {
  it('serves only the caller industry, the current text, in rev order, from its enabled catalog', async () => {
    const tiles = await newIndustry('Pool tiles');
    const paint = await newIndustry('Pool paint');
    const tilesKey = key('pool-tiles');
    const outsideKey = key('pool-tiles-outside');
    const paintKey = key('pool-paint');
    const tilesSource = await addToCatalog(tiles, tilesKey);
    await addToCatalog(paint, paintKey);
    const ws = await newWorkspace('pool-reader', tiles);
    const other = await newWorkspace('pool-other', paint);

    const tilesFeed = await newFeed(tilesKey);
    const outsideFeed = await newFeed(outsideKey);
    const paintFeed = await newFeed(paintKey);
    const fresh = await newPost(tilesFeed, 'pr-1', 'Cần lát gạch');
    const firstRev = await label(fresh.id, tiles, fresh.textRev, true);
    const edited = await newPost(tilesFeed, 'pr-2', 'Bài đã sửa');
    await label(edited.id, tiles, edited.textRev, true);
    await systemPool.query(`update pool_items set text = 'Bài sửa lần hai', text_rev = nextval('pool_rev_seq') where id = $1`, [edited.id]);
    const paintPost = await newPost(paintFeed, 'pr-3', 'Cần sơn nhà');
    await label(paintPost.id, paint, paintPost.textRev, true);
    // A label for another industry on the same post is not the caller's.
    await label(fresh.id, paint, fresh.textRev, false);
    // A post only a feed outside the catalog read: never served, though its rev is in the head.
    const outsidePost = await newPost(outsideFeed, 'pr-5', 'Bài ngoài danh mục');
    const outsideRev = await label(outsidePost.id, tiles, outsidePost.textRev, true);

    const first = await delivered(ws, 0);
    expect(first.map((r) => [r.native_id, Number(r.rev), Number(r.head_rev), r.industry_match, r.pool_feed_ids])).toEqual([['pr-1', firstRev, outsideRev, true, [tilesFeed]]]);
    expect(await delivered(ws, firstRev)).toEqual([]);
    // An empty page still answers the head, so the cursor can move past what the workspace is not served.
    expect((await delivery(ws, firstRev)).map((r) => [r.rev, Number(r.head_rev)])).toEqual([[null, outsideRev]]);
    expect(await asApp<{ head: string }>({ 'app.workspace_id': ws }, 'select lookup.pool_head_rev() as head')).toEqual([{ head: String(outsideRev) }]);
    expect((await delivered(other, 0)).map((r) => r.native_id)).toEqual(['pr-3']);

    const later = await newPost(tilesFeed, 'pr-4', 'Cần ốp tường');
    const laterRev = await label(later.id, tiles, later.textRev, false);
    const editedRev = Number((await systemPool.query<{ text_rev: string }>('select text_rev from pool_items where id = $1', [edited.id])).rows[0]!.text_rev);
    const relabelled = await label(edited.id, tiles, editedRev, true);
    const page = await delivered(ws, firstRev, 1);
    expect(page.map((r) => [r.native_id, Number(r.rev), Number(r.head_rev)])).toEqual([['pr-4', laterRev, relabelled]]);
    expect((await delivered(ws, laterRev)).map((r) => r.native_id)).toEqual(['pr-2']);
    expect((await delivered(ws, 0, 500)).length).toBe(3);

    // A feed the workspace opted out of is not served.
    await systemPool.query(`insert into pool_feed_optouts (workspace_id, channel, action, params) values ($1, $2, $3, $4)`, [ws, tilesKey.channel, tilesKey.action, tilesKey.params]);
    expect(await delivered(ws, 0)).toEqual([]);
    await systemPool.query('delete from pool_feed_optouts where workspace_id = $1', [ws]);

    await systemPool.query('update industry_sources set enabled = false where id = $1', [tilesSource]);
    expect(await delivered(ws, 0)).toEqual([]);
    await systemPool.query('update industry_sources set enabled = true where id = $1', [tilesSource]);

    await systemPool.query(`update industries set status = 'retired' where id = $1`, [tiles]);
    expect(await delivery(ws, 0)).toEqual([{ ...nulls, head_rev: '0' }]);
    await systemPool.query(`update industries set status = 'approved' where id = $1`, [tiles]);

    await systemPool.query('update organization set deleted_at = now() where id = $1', [ws]);
    expect(await delivered(ws, 0)).toEqual([]);
    await systemPool.query('update organization set deleted_at = null where id = $1', [ws]);
    expect((await delivered(ws, 0)).length).toBe(3);

    // No workspace in the transaction: nothing.
    expect(await asApp({}, 'select * from lookup.pool_delivery(0, 10) where rev is not null')).toEqual([]);
  });

  it('seeds with the newest matching posts of the last 7 days across the industry feeds', async () => {
    const roofs = await newIndustry('Pool roofs');
    const keyA = key('pool-roofs-a');
    const keyB = key('pool-roofs-b');
    await addToCatalog(roofs, keyA);
    await addToCatalog(roofs, keyB);
    const ws = await newWorkspace('pool-seed', roofs);
    const feedA = await newFeed(keyA);
    const feedB = await newFeed(keyB);

    const match = await newPost(feedA, 'ps-1', 'Cần chống dột');
    await label(match.id, roofs, match.textRev, true);
    const shared = await newPost(feedB, 'ps-2', 'Cần thay mái');
    await systemPool.query('insert into pool_item_feeds (pool_item_id, feed_id) values ($1, $2)', [shared.id, feedA]);
    await label(shared.id, roofs, shared.textRev, true);
    const noMatch = await newPost(feedA, 'ps-3', 'Bán tôn');
    await label(noMatch.id, roofs, noMatch.textRev, false);
    const old = await newPost(feedB, 'ps-4', 'Cần sửa mái cũ', 8);
    await label(old.id, roofs, old.textRev, true);
    await newPost(feedB, 'ps-5', 'Chưa phân loại');

    const seed = await asApp<{ pool_feed_ids: string[]; native_id: string }>({ 'app.workspace_id': ws }, 'select pool_feed_ids, native_id from lookup.pool_seed_page()');
    expect(seed.map((r) => r.native_id).sort()).toEqual(['ps-1', 'ps-2']);
    expect(seed.find((r) => r.native_id === 'ps-2')!.pool_feed_ids).toEqual([feedA, feedB].sort());

    const other = await newWorkspace('pool-seed-other', await newIndustry('Pool none'));
    expect(await asApp({ 'app.workspace_id': other }, 'select * from lookup.pool_seed_page()')).toEqual([]);
  });

  it('lists live industries and their catalog only inside a pool frame', async () => {
    const live = await newIndustry('Pool live');
    const idle = await newIndustry('Pool idle');
    await addToCatalog(live, key('pool-live'));
    await addToCatalog(idle, key('pool-idle'));
    const ws = await newWorkspace('pool-live', live);

    const frame = { 'app.pool': 'on' };
    const industries = (await asApp<{ industry_id: string }>(frame, 'select industry_id from lookup.pool_industries()')).map((r) => r.industry_id);
    expect(industries).toContain(live);
    expect(industries).not.toContain(idle);
    expect(await asApp(frame, 'select channel, action, params from lookup.pool_catalog() where industry_id = $1', [live])).toEqual([key('pool-live')]);

    expect(await asApp({}, 'select * from lookup.pool_catalog()')).toEqual([]);
    expect(await asApp({ ...frame, 'app.workspace_id': ws }, 'select * from lookup.pool_industries()')).toEqual([]);

    await systemPool.query('update organization set deleted_at = now() where id = $1', [ws]);
    expect((await asApp<{ industry_id: string }>(frame, 'select industry_id from lookup.pool_industries()')).map((r) => r.industry_id)).not.toContain(live);
    await systemPool.query('update organization set deleted_at = null where id = $1', [ws]);
  });

  it('lists a priority industry no workspace picked, and its catalog, until it is no longer priority', async () => {
    const warm = await newIndustry('Pool priority');
    await addToCatalog(warm, key('pool-priority'));
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query('update industries set priority = false where id = any($1)', [[warm]]); });
    await systemPool.query('update industries set priority = true where id = $1', [warm]);

    const frame = { 'app.pool': 'on' };
    expect((await asApp<{ industry_id: string }>(frame, 'select industry_id from lookup.pool_industries()')).map((r) => r.industry_id)).toContain(warm);
    expect(await asApp(frame, 'select channel, action, params from lookup.pool_catalog() where industry_id = $1', [warm])).toEqual([key('pool-priority')]);

    await systemPool.query('update industries set priority = false where id = $1', [warm]);
    expect(await asApp(frame, 'select * from lookup.pool_catalog() where industry_id = $1', [warm])).toEqual([]);
  });
});
