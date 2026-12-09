// TikTok against the database: its two alerts, the daily search counter, one search at a time,
// the catalog's cap on every write path, the command that makes feeds due, and delivery to every
// workspace of the industry.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TIKTOK_SEARCH_SOURCES_MAX, type IndustryProfile } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { PoolClassifier } from '../../src/modules/classify/app/pool-classifier.ts';
import { RsshubFetchError } from '../../src/modules/collect/adapters/rsshub-client.ts';
import { PoolCollector } from '../../src/modules/collect/app/pool-collector.ts';
import { readPublic } from '../../src/modules/collect/app/public-read.ts';
import { TIKTOK_SEARCH_PER_DAY, TiktokSearchBudget } from '../../src/modules/collect/app/youtube-search-budget.ts';
import { parseTiktokSearch } from '../../src/modules/collect/domain/rsshub-routes.ts';
import { CollectRunner, type DataItem, type RsshubFeed, type RsshubFetcher } from '../../src/modules/collect/index.ts';
import { createSystemAdmin } from '../../src/modules/identity/system-admin.ts';
import { tickSignalAlerts } from '../../src/modules/identity/system-signal-alerts.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import type { LlmClient } from '../../src/platform/llm/llm-client.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { createWorkspace, signUp, startTestHub, type TestHub } from './hub-client.ts';
import { newIndustry, pickIndustry } from './pool-helpers.ts';

const quiet = createLogger({ name: 'tiktok-test', level: 'fatal' });
const tag = () => randomUUID().slice(0, 8);
const TIKTOK_PATH = '/collector-tiktok/search/';

/** Comments a reader search answers, with ids of their own and a text the fake model takes as a lead. */
function comments(prefix: string): DataItem[] {
  const answer = JSON.parse(readFileSync(new URL('../fixtures/tiktok-reader-search.json', import.meta.url), 'utf8')) as { items: Record<string, string>[] };
  const items = answer.items.map((c, i) => ({ ...c, id: `${prefix}${i}`, text: `Cần tư vấn ${c.text}` }));
  return parseTiktokSearch({ items })!;
}

/**
 * RSSHub whose TikTok searches answer `answer(q)` after a pause, counting the searches asked and the
 * most ever in flight at once; every other read answers nothing.
 */
class FakeTiktok implements RsshubFetcher {
  readonly asked: string[] = [];
  inFlight = 0;
  mostInFlight = 0;
  answer: (q: string) => DataItem[] | Error = () => [];

  async fetch(path: string): Promise<RsshubFeed> {
    if (!path.startsWith(TIKTOK_PATH)) return { items: [] };
    const q = decodeURIComponent(path.slice(TIKTOK_PATH.length).split('?')[0]!);
    this.asked.push(q);
    this.inFlight++;
    this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const answer = this.answer(q);
      if (answer instanceof Error) throw answer;
      return { items: answer };
    } finally {
      this.inFlight--;
    }
  }

  readsOf(q: string): number {
    return this.asked.filter((a) => a === q).length;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    const user = request.messages.at(-1)?.content ?? '';
    return Promise.resolve({ text: JSON.stringify({ ai: false, tech: false, politics: false, industryMatch: user.includes('Cần') }), inputTokens: 1, outputTokens: 1 });
  },
};

const rsshub = new FakeTiktok();
let hub: TestHub;
let systemPool: pg.Pool;
let superPool: pg.Pool;

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  superPool = new pg.Pool({ connectionString: inject('superUrl'), max: 1 });
  hub = await startTestHub({ env: { HUB_POOL: 'on' }, collect: { rsshub }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  await hub?.app.get(CollectRunner).idle();
  await hub?.app.get(PoolCollector).idle();
  await hub?.close();
  await Promise.all([systemPool?.end(), superPool?.end()]);
});

interface Run {
  code: number;
  stdout: string[];
  stderr: string[];
}

async function cli(...argv: string[]): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['system', ...argv], {
    env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester' },
    logger: quiet,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

/** An approved industry the pool reads (a priority one), with a TikTok search per keyword. */
async function tiktokIndustry(keywords: string[]): Promise<string> {
  const industryId = await newIndustry(systemPool, `TikTok ${tag()}`);
  await systemPool.query('update industries set priority = true where id = $1', [industryId]);
  for (const q of keywords) {
    await systemPool.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'tiktok', 'search', $2, 'test')`, [
      industryId,
      { q },
    ]);
  }
  return industryId;
}

/** The pool feed of a TikTok keyword, made first in the queue of due feeds. */
async function dueFeed(q: string, createdHoursAgo = 0): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into pool_feeds (channel, action, params, next_run_at, created_at) values ('tiktok', 'search', $1, '2000-01-01', now() - make_interval(hours => $2::int))
     on conflict (channel, action, params) do update set next_run_at = excluded.next_run_at returning id`,
    [{ q }, createdHoursAgo],
  );
  return rows[0]!.id;
}

async function readPool(): Promise<void> {
  const collector = hub.app.get(PoolCollector);
  await collector.tick();
  await collector.idle();
}

/** A TikTok read signal at `hoursAgo`, as the pool sends it. */
async function tiktokRead(hoursAgo: number, errorCode: string | null): Promise<void> {
  const payload = { scope: 'pool', channel: 'tiktok', ok: errorCode === null, new: 0, label: 'search x', ...(errorCode ? { errorCode } : {}) };
  await superPool.query(
    `insert into signal_events (at, kind, severity, channel, payload) values (now() - make_interval(secs => $1::float8 * 3600), 'read', $2, 'tiktok', $3)`,
    [hoursAgo, errorCode === null ? 'info' : 'bad', payload],
  );
}

const openAlerts = async (): Promise<Record<string, unknown>> =>
  Object.fromEntries((await systemPool.query<{ key: string; facts: unknown }>(`select key, facts from signal_alerts where key like 'tiktok:%'`)).rows.map((r) => [r.key, r.facts]));

// First in the file: the reads of the later tests are good TikTok reads, which close both alerts.
describe('the TikTok alerts', () => {
  it('opens the silent alert after 36 hours without a good read, then the cookie alert, and a good read closes both', async () => {
    const q = `alert-${tag()}`;
    const industryId = await tiktokIndustry([q]);
    await dueFeed(q, 40);
    await superPool.query(`update pool_feeds set next_run_at = now() + interval '1 day' where params = $1`, [{ q }]);

    // 36 hours of TikTok blocking: every read failed, none on the cookie.
    for (const hours of [37, 30, 20, 10, 2]) await tiktokRead(hours, 'UPSTREAM_BROKEN');
    await tickSignalAlerts(systemPool, quiet);
    expect(await openAlerts()).toEqual({ 'tiktok:silent': { feeds: expect.any(Number) } });

    // The reader is signed out; then busy, which says nothing about the cookie.
    await tiktokRead(1.5, 'NEED_SETUP');
    await tickSignalAlerts(systemPool, quiet);
    await tiktokRead(1, 'RATE_LIMITED');
    await tiktokRead(0.9, 'INTERRUPTED');
    await tickSignalAlerts(systemPool, quiet);
    expect(Object.keys(await openAlerts()).sort()).toEqual(['tiktok:cookie', 'tiktok:silent']);

    await tiktokRead(0.5, null);
    const cleared = await tickSignalAlerts(systemPool, quiet);
    expect(cleared.cleared.sort()).toEqual(['tiktok:cookie', 'tiktok:silent']);
    expect(await openAlerts()).toEqual({});

    // Its feed is no longer read: the later tests count their own reads only.
    await systemPool.query(`update industry_sources set enabled = false where industry_id = $1`, [industryId]);
  });
});

describe('the TikTok search counter', () => {
  it('lets 48 searches through a Vietnamese day, refuses the 49th without asking the reader, and waits for the next day', async () => {
    const budget = hub.app.get(TiktokSearchBudget);
    // 16:59 UTC is still 23:59 in Vietnam; 17:00 UTC is the next day there.
    const day = new Date('2031-03-10T16:59:00Z');
    const next = new Date('2031-03-10T17:00:00Z');
    for (let i = 0; i < TIKTOK_SEARCH_PER_DAY - 1; i++) expect(await budget.take(day)).toBe(true);

    const reader = new FakeTiktok();
    const read = { channel: 'tiktok', action: 'search', params: { q: 'dán phim' }, maxItems: 100 } as const;
    const onDay = { tiktok: { perDay: budget.perDay, take: () => budget.take(day), refund: () => budget.refund(day) } };
    expect(await readPublic(reader, read, () => false, onDay)).toMatchObject({ ok: true });
    expect(reader.asked).toHaveLength(1);
    const refused = await readPublic(reader, read, () => false, onDay);
    expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAt: expect.any(Date) });
    expect(reader.asked).toHaveLength(1);

    expect(await budget.take(next)).toBe(true);
    const { rows } = await systemPool.query<{ day: string; searches: number }>(
      `select to_char(day, 'YYYY-MM-DD') as day, searches from tiktok_search_days where day in ('2031-03-10', '2031-03-11') order by day`,
    );
    expect(rows).toEqual([
      { day: '2031-03-10', searches: TIKTOK_SEARCH_PER_DAY },
      { day: '2031-03-11', searches: 1 },
    ]);
  });

  it('gives back the search of a read the reader refused as busy, and keeps one TikTok answered', async () => {
    const budget = hub.app.get(TiktokSearchBudget);
    const day = new Date('2031-04-02T05:00:00Z');
    const onDay = { tiktok: { perDay: budget.perDay, take: () => budget.take(day), refund: () => budget.refund(day) } };
    const searches = async () =>
      (await systemPool.query<{ searches: number }>(`select searches from tiktok_search_days where day = '2031-04-02'`)).rows[0]?.searches ?? 0;
    const reader = new FakeTiktok();
    const read = { channel: 'tiktok', action: 'search', params: { q: 'x' }, maxItems: 100 } as const;

    reader.answer = () => new RsshubFetchError('RATE_LIMITED', 'TikTok reader [BUSY]: the reader is busy with another read');
    expect(await readPublic(reader, read, () => false, onDay)).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(await searches()).toBe(0);

    reader.answer = () => new RsshubFetchError('UPSTREAM_BROKEN', 'TikTok reader [EMPTY]: TikTok answered no results');
    expect(await readPublic(reader, read, () => false, onDay)).toMatchObject({ ok: false, code: 'UPSTREAM_BROKEN' });
    expect(await searches()).toBe(1);
  });
});

describe('TikTok pool reads', () => {
  it('claims one due feed per tick, and a comment both feeds find makes one pool post', async () => {
    const [a, b] = [`serial-a-${tag()}`, `serial-b-${tag()}`];
    await tiktokIndustry([a, b]);
    const [feedA, feedB] = [await dueFeed(a), await dueFeed(b)];
    const shared = `9${Date.now()}`;
    rsshub.answer = () => comments(shared);
    rsshub.mostInFlight = 0;

    await readPool();
    expect(rsshub.readsOf(a) + rsshub.readsOf(b)).toBe(1);
    await readPool();
    expect([rsshub.readsOf(a), rsshub.readsOf(b)]).toEqual([1, 1]);
    expect(rsshub.mostInFlight).toBe(1);

    const { rows } = await systemPool.query<{ native_id: string; feeds: string[] }>(
      `select i.native_id, array_agg(f.feed_id::text order by f.feed_id) as feeds
       from pool_items i join pool_item_feeds f on f.pool_item_id = i.id
       where i.channel = 'tiktok' and i.native_id like $1 group by i.native_id order by i.native_id`,
      [`${shared}%`],
    );
    expect(rows.map((r) => r.native_id)).toEqual([`${shared}0`, `${shared}1`, `${shared}2`]);
    for (const row of rows) expect(row.feeds).toEqual([feedA, feedB].sort());

    // A day until the next read of each.
    const next = await systemPool.query<{ hours: number }>(`select extract(epoch from next_run_at - now()) / 3600 as hours from pool_feeds where id = any($1)`, [[feedA, feedB]]);
    for (const { hours } of next.rows) expect(Number(hours)).toBeGreaterThan(18);
  });

  it('reads a feed the operator made due on the next tick, and audits the command', async () => {
    const q = `due-${tag()}`;
    await tiktokIndustry([q]);
    const feed = await dueFeed(q);
    rsshub.answer = () => [];
    await readPool();
    expect(rsshub.readsOf(q)).toBe(1);
    await readPool();
    expect(rsshub.readsOf(q)).toBe(1);

    const run = await cli('pool', 'feeds', 'due', '--channel', 'tiktok', '--reason', 'cookie renewed');
    expect(run.code, run.stderr.join('\n')).toBe(0);
    const { feedIds } = JSON.parse(run.stdout[0]!) as { feedIds: string[] };
    expect(feedIds).toContain(feed);
    const { rows } = await superPool.query<{ actor_id: string }>(
      `select actor_id from audit_log where action = 'system.write' and metadata->>'reason' = 'make pool feeds due: cookie renewed'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_id).toBe('cli:tester');

    // One TikTok feed a tick: the feeds earlier tests left are due again too.
    for (let i = 0; i < feedIds.length; i++) await readPool();
    expect(rsshub.readsOf(q)).toBe(2);

    // One feed by its id; nothing but TikTok.
    expect((await cli('pool', 'feeds', 'due', feed, '--reason', 'one again')).code).toBe(0);
    const due = await systemPool.query<{ due: boolean }>('select next_run_at <= now() as due from pool_feeds where id = $1', [feed]);
    expect(due.rows[0]!.due).toBe(true);
    expect((await cli('pool', 'feeds', 'due', '--channel', 'facebook', '--reason', 'not tiktok')).code).toBe(2);
    expect((await cli('pool', 'feeds', 'due', '--channel', 'tiktok')).code).toBe(2);
    expect((await cli('pool', 'feeds', 'due', '--channel', 'tiktok', feed, '--reason', 'both named')).code).toBe(2);
    const facebook = (
      await systemPool.query<{ id: string }>(`insert into pool_feeds (channel, action, params) values ('facebook', 'group', $1) returning id`, [{ group: `g-${tag()}` }])
    ).rows[0]!.id;
    const refused = await cli('pool', 'feeds', 'due', facebook, '--reason', 'not tiktok');
    expect(refused.code).toBe(1);
    expect(refused.stderr[0]).toContain('tiktok');
    expect((await cli('pool', 'feeds', 'due', randomUUID(), '--reason', 'no such feed')).code).toBe(1);
    await readPool();
  });

  it('delivers the posts to every workspace of the industry, never to one on another industry', async () => {
    const q = `deliver-${tag()}`;
    const industryId = await tiktokIndustry([q]);
    const elsewhereId = await newIndustry(systemPool, `TikTok elsewhere ${tag()}`);
    const workspace = async (label: string, industry: string) => {
      const owner = await signUp(hub, `${label}-${tag()}`);
      const id = await createWorkspace(owner.browser, label);
      await pickIndustry(owner, id, industry);
      return id;
    };
    const first = await workspace('tiktok-first', industryId);
    const second = await workspace('tiktok-second', industryId);
    const elsewhere = await workspace('tiktok-elsewhere', elsewhereId);

    await dueFeed(q);
    const prefix = `8${Date.now()}`;
    rsshub.answer = (asked) => (asked === q ? comments(prefix) : []);
    await readPool();
    expect(rsshub.readsOf(q)).toBe(1);

    await hub.app.get(PoolClassifier).tick();
    await systemPool.query(`update pool_subscriptions set next_run_at = now() - interval '1 second' where workspace_id = any($1)`, [[first, second, elsewhere]]);
    const runner = hub.app.get(CollectRunner);
    await runner.tick();
    await runner.idle();

    const nativeIds = async (workspaceId: string) =>
      (await systemPool.query<{ native_id: string; channel: string; url: string }>('select native_id, channel, url from items where workspace_id = $1 order by native_id', [workspaceId])).rows;
    const delivered = [
      { native_id: `${prefix}0`, channel: 'tiktok', url: 'https://www.tiktok.com/@oto.demo/video/7580000000000000001' },
      { native_id: `${prefix}1`, channel: 'tiktok', url: 'https://www.tiktok.com/video/7580000000000000002' },
      { native_id: `${prefix}2`, channel: 'tiktok', url: 'https://www.tiktok.com/video/7580000000000000002' },
    ];
    expect(await nativeIds(first)).toEqual(delivered);
    expect(await nativeIds(second)).toEqual(delivered);
    expect(await nativeIds(elsewhere)).toEqual([]);
  });
});

describe('TikTok searches in the catalog', () => {
  const PROFILE = (name: string): IndustryProfile => ({
    nameVi: name,
    nameEn: name,
    leadDefinition: 'Car owners looking for accessories or a fitting shop.',
    scoreCriteria: { realClient: 'Owns the car.', budgetOrDeadline: 'A budget or a date.', serviceMatch: 'Accessories.', detail: 'Model, area.' },
    defaultKeywords: ['phụ kiện ô tô'],
    defaultExcludeKeywords: [],
    defaultServiceProfile: { services: ['Lắp camera'], tone: 'Lịch sự.', notes: '', area: '' },
  });
  const admin = () => createSystemAdmin(systemPool);
  const tiktok = (q: string) => ({ channel: 'tiktok', action: 'search', params: { q } });

  it('is never a member\'s own source', async () => {
    const owner = await signUp(hub, `tiktok-own-${tag()}`);
    const ws = await createWorkspace(owner.browser, 'tiktok-own');
    const res = await owner.browser.post(`/api/w/${ws}/sources`, { channel: 'tiktok', action: 'search', backend: 'public', params: { q: 'mua xe' } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BAD_INPUT');
  });

  it('holds at most TIKTOK_SEARCH_SOURCES_MAX enabled ones across industries, on every write path', async () => {
    const filler = await newIndustry(systemPool, `TikTok cap ${tag()}`);
    const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from industry_sources where channel = 'tiktok' and action = 'search' and enabled`);
    const room = TIKTOK_SEARCH_SOURCES_MAX - rows[0]!.n;
    await systemPool.query(
      `insert into industry_sources (industry_id, channel, action, params, created_by)
       select $1, 'tiktok', 'search', jsonb_build_object('q', 'tìm ' || g), 'test' from generate_series(1, $2::int) g`,
      [filler, room],
    );
    const disabled = (
      await systemPool.query<{ id: string }>(
        `insert into industry_sources (industry_id, channel, action, params, enabled, created_by) values ($1, 'tiktok', 'search', '{"q":"tắt"}', false, 'test') returning id`,
        [filler],
      )
    ).rows[0]!.id;
    const cap = String(TIKTOK_SEARCH_SOURCES_MAX);
    try {
      const add = await cli('industry-sources', 'add', filler, '--channel', 'tiktok', '--action', 'search', '--param', 'q=một nữa', '--reason', 'over the cap');
      expect(add.code).toBe(1);
      expect(add.stderr[0]).toContain(cap);

      const enable = await cli('industry-sources', 'set', disabled, '--enabled', 'true', '--reason', 'over the cap');
      expect(enable.code).toBe(1);
      expect(enable.stderr[0]).toContain(cap);

      await expect(
        admin().createIndustry({ profile: PROFILE(`TikTok cap new ${tag()}`), sources: [tiktok('quá trần')], priority: false, reason: 'over the cap', actor: 'test' }),
      ).rejects.toThrow(cap);

      // The cap is TikTok's own: a YouTube search still has room.
      const youtube = await cli('industry-sources', 'add', filler, '--channel', 'youtube', '--action', 'search', '--param', 'q=mua xe', '--reason', 'another network');
      expect(youtube.code, youtube.stderr.join('\n')).toBe(0);
    } finally {
      await systemPool.query(`delete from industry_sources where industry_id = $1`, [filler]);
    }
  });
});
