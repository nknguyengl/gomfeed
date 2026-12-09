// YouTube against the database: the daily search counter, the sources only the system assigns,
// the catalog's cap on searches, and the purge of what is older than YouTube lets the hub keep.
import { randomUUID } from 'node:crypto';
import { YOUTUBE_SEARCH_SOURCES_MAX } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { readPublic } from '../../src/modules/collect/app/public-read.ts';
import { YOUTUBE_SEARCH_PER_DAY, YoutubeSearchBudget } from '../../src/modules/collect/app/youtube-search-budget.ts';
import type { RsshubFeed, RsshubFetcher } from '../../src/modules/collect/index.ts';
import { purgeYoutubeData } from '../../src/modules/identity/app/youtube-retention.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { createWorkspace, signUp, startTestHub, type TestHub } from './hub-client.ts';
import { newIndustry, newWorkspace } from './pool-helpers.ts';

const logger = createLogger({ name: 'youtube-test', level: 'fatal' });
let hub: TestHub;
let systemPool: pg.Pool;

/** Counts reads and answers none. */
class CountingRsshub implements RsshubFetcher {
  reads = 0;
  fetch(): Promise<RsshubFeed> {
    this.reads++;
    return Promise.resolve({ items: [] });
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub();
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('the YouTube search counter', () => {
  it('lets 60 searches through a Pacific day, refuses the 61st without reading, and starts again the next day', async () => {
    const budget = hub.app.get(YoutubeSearchBudget);
    // 07:59 UTC is still the day before in Los Angeles (UTC-8 in January); 08:00 is the next.
    const day = new Date('2031-01-15T07:59:00Z');
    const next = new Date('2031-01-15T08:00:00Z');
    for (let i = 0; i < YOUTUBE_SEARCH_PER_DAY - 1; i++) expect(await budget.take(day)).toBe(true);

    const rsshub = new CountingRsshub();
    const search = { channel: 'youtube', action: 'search', params: { q: 'mua xe' }, maxItems: 100 } as const;
    const onDay = { youtube: { perDay: budget.perDay, take: () => budget.take(day), refund: () => budget.refund(day) } };
    expect(await readPublic(rsshub, search, () => false, onDay)).toMatchObject({ ok: true });
    expect(rsshub.reads).toBe(1);
    expect(await readPublic(rsshub, search, () => false, onDay)).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(rsshub.reads).toBe(1);

    expect(await budget.take(next)).toBe(true);
    const { rows } = await systemPool.query<{ day: string; searches: number }>(
      `select to_char(day, 'YYYY-MM-DD') as day, searches from youtube_search_days where day in ('2031-01-14', '2031-01-15') order by day`,
    );
    expect(rows).toEqual([
      { day: '2031-01-14', searches: YOUTUBE_SEARCH_PER_DAY },
      { day: '2031-01-15', searches: 1 },
    ]);
  });

  it('a search read without the counter is refused', async () => {
    const rsshub = new CountingRsshub();
    expect(await readPublic(rsshub, { channel: 'youtube', action: 'search', params: { q: 'x' }, maxItems: 10 }, () => false)).toMatchObject({ ok: false, code: 'BAD_INPUT' });
    expect(rsshub.reads).toBe(0);
  });

  it('a member cannot run a YouTube search now: only its daily schedule spends the counter', async () => {
    const owner = await signUp(hub, 'yt-run-now');
    const ws = await createWorkspace(owner.browser, 'yt-run-now');
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes)
       values ($1, 'youtube', 'search', '{"q":"mua xe"}', 'public', 1440) returning id`,
      [ws],
    );
    const res = await owner.browser.post(`/api/w/${ws}/sources/${rows[0]!.id}/run`, {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const runs = await systemPool.query(`select 1 from runs where source_id = $1`, [rows[0]!.id]);
    expect(runs.rowCount).toBe(0);
  });
});

describe('YouTube searches in the catalog', () => {
  it('holds at most YOUTUBE_SEARCH_SOURCES_MAX enabled ones across industries', async () => {
    const industry = await newIndustry(systemPool, `YouTube cap ${randomUUID().slice(0, 8)}`);
    const { rows } = await systemPool.query<{ n: number }>(
      `select count(*)::int as n from industry_sources where channel = 'youtube' and action = 'search' and enabled`,
    );
    const room = YOUTUBE_SEARCH_SOURCES_MAX - rows[0]!.n;
    await systemPool.query(
      `insert into industry_sources (industry_id, channel, action, params, created_by)
       select $1, 'youtube', 'search', jsonb_build_object('q', 'tìm ' || g), 'test' from generate_series(1, $2::int) g`,
      [industry, room],
    );
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await main(['system', 'industry-sources', 'add', industry, '--channel', 'youtube', '--action', 'search', '--param', 'q=một nữa', '--reason', 'over the cap'], {
      env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester' },
      logger,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });
    expect(code).toBe(1);
    expect(stderr[0]).toContain(String(YOUTUBE_SEARCH_SOURCES_MAX));
    await systemPool.query(`delete from industry_sources where industry_id = $1`, [industry]);
  });
});

describe('the YouTube purge', () => {
  it('deletes YouTube posts past 30 days with their leads, in workspaces and the pool, and keeps the rest', async () => {
    const tag = randomUUID().slice(0, 8);
    const ws = await newWorkspace(hub, systemPool, `yt-purge-${tag}`, null);
    const item = async (channel: string, id: string, daysAgo: number) => {
      const { rows } = await systemPool.query<{ id: string }>(
        `insert into items (workspace_id, channel, native_id, url, text, posted_at, first_seen_at)
         values ($1, $2, $3, 'https://example.test', 'Cần mua', now() - make_interval(days => $4::int), now() - make_interval(days => $4::int)) returning id`,
        [ws, channel, `${tag}-${id}`, daysAgo],
      );
      return rows[0]!.id;
    };
    const old = await item('youtube', 'old', 31);
    const fresh = await item('youtube', 'fresh', 2);
    const otherChannel = await item('facebook', 'fb', 90);
    await systemPool.query(`insert into leads (workspace_id, item_id, status) values ($1, $2, 'detected')`, [ws, old]);
    await systemPool.query(
      `insert into pool_items (channel, native_id, url, text, first_seen_at)
       values ('youtube', $1, 'https://example.test', 'cũ', now() - interval '31 days'), ('youtube', $2, 'https://example.test', 'mới', now())`,
      [`${tag}-pool-old`, `${tag}-pool-fresh`],
    );

    const purged = await purgeYoutubeData({ systemDatabaseUrl: inject('systemUrl'), logger });
    expect(purged.items).toBeGreaterThanOrEqual(1);
    expect(purged.poolItems).toBeGreaterThanOrEqual(1);

    const kept = await systemPool.query<{ id: string }>(`select id from items where workspace_id = $1 order by id`, [ws]);
    expect(kept.rows.map((r) => r.id).sort()).toEqual([fresh, otherChannel].sort());
    const leads = await systemPool.query(`select 1 from leads where item_id = $1`, [old]);
    expect(leads.rowCount).toBe(0);
    const pool = await systemPool.query<{ native_id: string }>(`select native_id from pool_items where native_id like $1`, [`${tag}-%`]);
    expect(pool.rows.map((r) => r.native_id)).toEqual([`${tag}-pool-fresh`]);
  });
});
