// TikTok after the hub's own reader was removed: the backfill deletes what that reader left (pool
// posts, feeds, catalog sources, the posts it delivered with their leads, its signals and
// alerts) and keeps the posts a member's agent read, also one the pool had delivered too.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { removeServerTiktok } from '../../src/modules/collect/system.ts';
import { runBackfillOnPool } from '../../src/platform/db/migrate-data.ts';
import { seedWorkspace } from './helpers.ts';
import { addToCatalog, newIndustry } from './pool-helpers.ts';

let systemPool: pg.Pool;
// The signal log takes rows only through signals.emit: the test seeds it as the superuser.
let superPool: pg.Pool;

beforeAll(() => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  superPool = new pg.Pool({ connectionString: inject('superUrl'), max: 1 });
});

afterAll(async () => {
  await systemPool?.end();
  await superPool?.end();
});

async function one<T extends pg.QueryResultRow>(text: string, values: unknown[]): Promise<T> {
  return (await systemPool.query<T>(text, values)).rows[0]!;
}

async function poolFeed(channel: string, action: string, params: Record<string, string>): Promise<string> {
  return (await one<{ id: string }>('insert into pool_feeds (channel, action, params) values ($1, $2, $3) returning id', [channel, action, params])).id;
}

async function item(workspaceId: string, channel: string, poolFeedId: string | null): Promise<string> {
  const nativeId = randomUUID();
  const { id } = await one<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, $2, $3, $4, 'a', 'Cần báo giá') returning id`,
    [workspaceId, channel, nativeId, `https://example.test/${nativeId}`],
  );
  if (poolFeedId) await systemPool.query('insert into item_pool_feeds (workspace_id, item_id, pool_feed_id) values ($1, $2, $3)', [workspaceId, id, poolFeedId]);
  return id;
}

const exists = async (table: string, id: string) => (await systemPool.query(`select 1 from ${table} where id = $1`, [id])).rowCount === 1;

describe('the remove-server-tiktok backfill', () => {
  it('deletes the server reader\'s TikTok data, keeps what members\' agents read, and deletes nothing a second time', async () => {
    const workspaceId = randomUUID();
    await seedWorkspace(systemPool, workspaceId, 'TiktokCleanup');
    const industryId = await newIndustry(systemPool, `tiktok-cleanup-${randomUUID().slice(0, 8)}`);
    const tiktokSource = await addToCatalog(systemPool, industryId, { channel: 'tiktok', action: 'search', params: { q: 'sơn nhà' } });
    const facebookSource = await addToCatalog(systemPool, industryId, { channel: 'facebook', action: 'group', params: { group: `g${randomUUID().slice(0, 8)}` } });
    const tiktokFeed = await poolFeed('tiktok', 'search', { q: `q-${randomUUID()}` });
    const facebookFeed = await poolFeed('facebook', 'group', { group: `g-${randomUUID()}` });
    const { id: poolTiktok } = await one<{ id: string }>(
      `insert into pool_items (channel, native_id, url, text) values ('tiktok', $1, 'https://www.tiktok.com/@a/video/1', 'x') returning id`,
      [randomUUID()],
    );
    await systemPool.query('insert into pool_item_feeds (pool_item_id, feed_id) values ($1, $2)', [poolTiktok, tiktokFeed]);
    await systemPool.query(`insert into pool_feed_optouts (workspace_id, channel, action, params) values ($1, 'tiktok', 'search', '{"q":"x"}')`, [workspaceId]);

    const delivered = await item(workspaceId, 'tiktok', tiktokFeed);
    const { id: lead } = await one<{ id: string }>(`insert into leads (workspace_id, item_id, status, score) values ($1, $2, 'detected', 0.8) returning id`, [workspaceId, delivered]);
    const agentRead = await item(workspaceId, 'tiktok', null);
    const facebookPost = await item(workspaceId, 'facebook', facebookFeed);
    // The same comment came from the pool first, then from the member's own TikTok search.
    const both = await item(workspaceId, 'tiktok', tiktokFeed);
    const { id: memberSource } = await one<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes) values ($1, 'tiktok', 'search', $2, 'account', 60) returning id`,
      [workspaceId, { q: `q-${randomUUID()}` }],
    );
    await systemPool.query('insert into item_sources (workspace_id, item_id, source_id) values ($1, $2, $3)', [workspaceId, both, memberSource]);

    const signal = async (wsId: string | null) =>
      (await superPool.query<{ id: string }>(`insert into signal_events (kind, severity, workspace_id, channel) values ('read', 'ok', $1, 'tiktok') returning id`, [wsId])).rows[0]!;
    const poolSignal = await signal(null);
    const memberSignal = await signal(workspaceId);
    await systemPool.query(`insert into signal_alerts (key, severity) values ('tiktok:cookie', 'bad') on conflict (key) do nothing`);

    const changed = await runBackfillOnPool(systemPool, removeServerTiktok, 'cli:tester');
    // One row of each: the delivered post (its lead goes by cascade, uncounted), the pool post,
    // feed, opt-out, catalog source, pool signal and alert. Other test files may add more.
    expect(changed).toBeGreaterThanOrEqual(7);

    expect(await exists('items', delivered)).toBe(false);
    expect(await exists('leads', lead)).toBe(false);
    expect(await exists('pool_items', poolTiktok)).toBe(false);
    expect(await exists('pool_feeds', tiktokFeed)).toBe(false);
    expect(await exists('industry_sources', tiktokSource)).toBe(false);
    expect(await exists('signal_events', poolSignal.id)).toBe(false);
    expect((await systemPool.query(`select 1 from pool_feed_optouts where workspace_id = $1`, [workspaceId])).rowCount).toBe(0);
    expect((await systemPool.query(`select 1 from signal_alerts where key like 'tiktok:%'`)).rowCount).toBe(0);

    for (const kept of [agentRead, facebookPost, both]) expect(await exists('items', kept)).toBe(true);
    expect((await systemPool.query('select 1 from item_pool_feeds where item_id = $1', [both])).rowCount).toBe(0);
    expect(await exists('pool_feeds', facebookFeed)).toBe(true);
    expect(await exists('industry_sources', facebookSource)).toBe(true);
    expect(await exists('signal_events', memberSignal.id)).toBe(true);
    const audited = await systemPool.query(`select 1 from audit_log where action = 'system.write' and metadata->>'reason' = 'backfill:remove-server-tiktok'`);
    expect(audited.rowCount).toBeGreaterThanOrEqual(1);

    expect(await runBackfillOnPool(systemPool, removeServerTiktok, 'cli:tester')).toBe(0);
  });
});
