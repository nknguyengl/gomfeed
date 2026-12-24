import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { EnrollResponse, PollResponse, SourceList, SourcePage, type ItemActivity, type ItemChanges, type ItemPage, type Source, type SourceRunList } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ClassifyRunner } from '../../src/modules/classify/index.ts';
import { SocialAccounts } from '../../src/modules/accounts/index.ts';
import { createRsshubSupervisor } from '../../src/modules/collect/adapters/rsshub-supervisor.ts';
import { CLASSIFY_MAX_ATTEMPTS, CollectRunner, ItemStore, RsshubFetchError, RsshubSlots, type DataItem, type RsshubFeed, type RsshubFetcher } from '../../src/modules/collect/index.ts';
import type { CollectedItem } from '../../src/modules/collect/domain/item-mapping.ts';
import type { TenantDb } from '../../src/platform/db/with-tenant.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import type { LlmClient } from '../../src/platform/llm/llm-client.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { createWorkspace, openEvents, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

const FAKE_WORKER = fileURLToPath(new URL('../fixtures/fake-rsshub-worker.mjs', import.meta.url));
const MIN_VERSION = '0.2.0';
const PROFILE = 'Default';

/**
 * RSSHub as the tests script it: a group name picks the answer. "worker-*" groups go through the
 * real supervisor with the fake worker script (crash/restart), "hold-*" reads wait until released.
 */
class ScriptedRsshub implements RsshubFetcher {
  readonly paths: string[] = [];
  readonly answers = new Map<string, DataItem[]>();
  /** The name the feed of a group carries, by group. */
  readonly titles = new Map<string, string>();
  holdReads = true;
  private readonly held: { release(): void; fail(err: Error): void }[] = [];
  private readonly worker = createRsshubSupervisor({ workerPath: FAKE_WORKER });

  async fetch(path: string, limit: number): Promise<RsshubFeed> {
    this.paths.push(path);
    const group = decodeURIComponent(path.split('/').at(-1) ?? '');
    if (group.startsWith('worker-')) return this.worker.fetch(path, limit);
    if (group.startsWith('hold-') && this.holdReads) {
      await new Promise<void>((resolve, reject) => this.held.push({ release: resolve, fail: reject }));
    }
    const title = this.titles.get(group);
    return { ...(title ? { title } : {}), items: (this.answers.get(group) ?? []).slice(0, limit) };
  }

  get holding(): number {
    return this.held.length;
  }

  releaseAll(): void {
    for (const h of this.held.splice(0)) h.release();
  }

  async close(): Promise<void> {
    for (const h of this.held.splice(0)) h.fail(new RsshubFetchError('INTERRUPTED', 'closed'));
    await this.worker.close();
  }
}

/** Labels by keyword, like a model would; counts calls so a test can see it was (not) asked. */
const llmCalls: string[] = [];
const fakeLlm: LlmClient = {
  model: 'fake-model',
  async complete(request) {
    const text = request.messages.at(-1)?.content ?? '';
    llmCalls.push(text);
    const reply = (body: string) => ({ text: body, inputTokens: null, outputTokens: null });
    if (text.includes('garbage')) return reply('not json');
    return reply(
      JSON.stringify({ ai: text.includes('AI'), tech: text.includes('app'), politics: text.includes('bầu cử') }),
    );
  },
};

const rsshub = new ScriptedRsshub();
let hub: TestHub;
let systemPool: pg.Pool;
/** hub_app, which owns the pg-boss schema. */
let appPool: pg.Pool;

interface Workspace {
  owner: SignedUp;
  id: string;
}

async function newWorkspace(label: string, options: { cutover?: boolean } = {}): Promise<Workspace> {
  const owner = await signUp(hub, label);
  const ws = { owner, id: await createWorkspace(owner.browser, label) };
  if (!(options.cutover ?? true)) await systemPool.query('update workspace_settings set cutover_done = false where workspace_id = $1', [ws.id]);
  return ws;
}

/** A tenant transaction visible to services through `TenantTx`, as a request or job gets one. */
function inTenant<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const tenantDb = hub.app.get<TenantDb>(TENANT_DB);
  const tenant = hub.app.get(TenantTx);
  return tenantDb.withTenant(workspaceId, (tx) => tenant.run(workspaceId, tx, fn));
}

async function call(ws: Workspace, method: string, pathname: string, json?: unknown): Promise<Response> {
  return ws.owner.browser.request(`/api/w/${ws.id}${pathname}`, { method, json });
}

async function createSource(ws: Workspace, body: Record<string, unknown>): Promise<string> {
  const res = await call(ws, 'POST', '/sources', { everyMinutes: 60, ...body });
  if (res.status !== 201) throw new Error(`create source → ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

const groupSource = (ws: Workspace, group: string) => createSource(ws, { channel: 'facebook', action: 'group', backend: 'public', params: { group } });

const post = (id: string, text: string): DataItem => ({
  guid: `facebook:${id}`,
  link: `https://www.facebook.com/groups/g/posts/${id}/`,
  description: text,
  author: 'Người A',
  pubDate: 'Mon, 23 Nov 2026 01:00:00 GMT',
});

const collected = (nativeId: string, text: string): CollectedItem => ({
  channel: 'facebook',
  nativeId,
  url: `https://www.facebook.com/groups/g/posts/${nativeId}/`,
  author: 'A',
  text,
  postedAt: null,
  raw: { nativeId },
});

const runner = () => hub.app.get(CollectRunner);
const store = () => hub.app.get(ItemStore);

async function eventually(check: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function runsOf(sourceId: string) {
  const { rows } = await systemPool.query<{ id: string; finished: boolean; error_code: string | null; fetched: number; new: number; updated: number; job_id: string | null }>(
    'select id, finished_at is not null as finished, error_code, fetched, new, updated, job_id from runs where source_id = $1 order by started_at',
    [sourceId],
  );
  return rows;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Lets every held and later read through, waits for them to be stored, then holds again. */
async function drainReads(): Promise<void> {
  rsshub.holdReads = false;
  try {
    rsshub.releaseAll();
    await runner().idle();
  } finally {
    rsshub.holdReads = true;
  }
}

/** The `collect.fetch` job of a run-now has handed its read over (the read may still wait for a slot). */
const fetchDispatched = async (runId: string) =>
  (await appPool.query(`select 1 from pgboss.job where name = 'collect.fetch' and data->>'runId' = $1 and state = 'completed'`, [runId])).rows.length > 0;

const makeDue = (sourceId: string) => systemPool.query('update sources set next_run_at = now() - interval \'1 second\' where id = $1', [sourceId]);

/** One scheduler pass, then every read it started is stored. */
async function tick() {
  const summary = await runner().tick();
  await runner().idle();
  return summary;
}

/**
 * Ticks until the source has been read: other workspaces' due sources may take the RSSHub slots of
 * one tick (the workspace order turns each tick).
 */
async function tickUntilRead(sourceId: string): Promise<void> {
  await eventually(async () => {
    await tick();
    return (await runsOf(sourceId)).length > 0;
  });
}

async function items(ws: Workspace, query = ''): Promise<ItemPage> {
  return ws.owner.browser.getJson<ItemPage>(`/api/w/${ws.id}/items${query}`);
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 3 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
  hub = await startTestHub({ env: { HUB_MIN_AGENT_VERSION: MIN_VERSION }, collect: { rsshub }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  rsshub.releaseAll();
  await hub?.close();
  await systemPool?.end();
  await appPool?.end();
});

describe('sources', () => {
  it('creates, lists, updates and deletes a source, with audit entries', async () => {
    const ws = await newWorkspace('sources');
    const id = await createSource(ws, { channel: 'threads', action: 'search', backend: 'public', params: { q: ' web ' }, label: 'Web' });
    const list = await ws.owner.browser.getJson<SourceList>(`/api/w/${ws.id}/sources`);
    expect(list.items).toEqual([expect.objectContaining({ id, params: { q: 'web', type: 'recent' }, enabled: true, lastRun: null, itemCount: 0 })]);
    expect((await call(ws, 'PATCH', `/sources/${id}`, { enabled: false, everyMinutes: 30 })).status).toBe(204);
    const [updated] = (await ws.owner.browser.getJson<SourceList>(`/api/w/${ws.id}/sources`)).items as [Source];
    expect(updated).toMatchObject({ enabled: false, everyMinutes: 30 });
    expect((await call(ws, 'DELETE', `/sources/${id}`)).status).toBe(204);
    expect((await call(ws, 'DELETE', `/sources/${id}`)).status).toBe(404);
    const { rows } = await systemPool.query<{ action: string }>('select action from audit_log where workspace_id = $1 and action like $2 order by at', [ws.id, 'source.%']);
    expect(rows.map((r) => r.action)).toEqual(['source.created', 'source.updated', 'source.deleted']);
  });

  it('validates against the channel catalog and the account rules, and refuses duplicates', async () => {
    const ws = await newWorkspace('validate');
    const status = async (body: Record<string, unknown>) => (await call(ws, 'POST', '/sources', { everyMinutes: 60, ...body })).status;
    expect(await status({ channel: 'facebook', action: 'feed', backend: 'public' })).toBe(400);
    expect(await status({ channel: 'facebook', action: 'group', backend: 'public', params: {} })).toBe(400);
    expect(await status({ channel: 'facebook', action: 'feed', backend: 'account' })).toBe(400);
    const account = await createAccount(ws, null, 'facebook');
    const reddit = await createAccount(ws, null, 'reddit');
    expect(await status({ channel: 'facebook', action: 'group', backend: 'public', params: { group: 'g' }, socialAccountId: account })).toBe(400);
    expect(await status({ channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: reddit })).toBe(400);
    expect(await status({ channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: randomUUID() })).toBe(400);
    expect(await status({ channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account })).toBe(201);
    expect(await status({ channel: 'threads', action: 'search', backend: 'public', params: { type: 'recent', q: 'web' } })).toBe(201);
    expect(await status({ channel: 'threads', action: 'search', backend: 'public', params: { q: 'web' } })).toBe(409);
    // Only the system assigns forum boards and YouTube reads: they share one YouTube quota and one address forums see.
    expect(await status({ channel: 'youtube', action: 'search', backend: 'public', params: { q: 'mua xe' } })).toBe(400);
    expect(await status({ channel: 'youtube', action: 'channel', backend: 'public', params: { channel: `UC${'a'.repeat(22)}` } })).toBe(400);
    expect(await status({ channel: 'forum', action: 'board', backend: 'public', params: { site: 'otofun', board: '374' } })).toBe(400);
  });

  it('lists every source in the old shape without page, and pages, sorts and filters with page', async () => {
    const ws = await newWorkspace('source-pages');
    const land = await createSource(ws, { channel: 'facebook', action: 'group', backend: 'public', params: { group: 'g-dat' }, label: 'Nguồn Đất' });
    const shop = await groupSource(ws, 'b-shop');
    const web = await createSource(ws, { channel: 'threads', action: 'search', backend: 'public', params: { q: 'web' }, everyMinutes: 30 });
    expect((await call(ws, 'PATCH', `/sources/${web}`, { enabled: false })).status).toBe(204);
    const get = (query: string) => ws.owner.browser.getJson<Record<string, unknown>>(`/api/w/${ws.id}/sources${query}`);

    const all = SourceList.parse(await get(''));
    expect(all.items.map((s) => s.id)).toEqual([land, shop, web]);
    expect(Object.keys(await get('')).sort()).toEqual(['collecting', 'items']);
    expect(SourceList.parse(await get('?q=nguon')).items.map((s) => s.id)).toEqual([land]);
    expect(SourceList.parse(await get('?sort=name.desc')).items.map((s) => s.id)).toEqual([web, land, shop]);

    const first = SourcePage.parse(await get('?page=1&perPage=2&sort=name.asc'));
    expect(first).toMatchObject({ total: 3, page: 1, perPage: 2, collecting: true });
    expect(first.items.map((s) => s.id)).toEqual([shop, land]);
    expect(SourcePage.parse(await get('?page=2&perPage=2&sort=name.asc')).items.map((s) => s.id)).toEqual([web]);
    expect(SourcePage.parse(await get('?page=1&q=NGUON%20dat'))).toMatchObject({ total: 1, items: [expect.objectContaining({ id: land })] });
    expect(SourcePage.parse(await get('?page=1&enabled=false'))).toMatchObject({ total: 1, items: [expect.objectContaining({ id: web })] });
    expect(SourcePage.parse(await get('?page=1&channel=facebook&sort=everyMinutes.asc')).total).toBe(2);
    // Sources read equally often fall back to their ids, compared as the list compares text.
    const byId = new Intl.Collator('vi', { sensitivity: 'base', numeric: true }).compare;
    expect(SourcePage.parse(await get('?page=1&sort=everyMinutes.asc')).items.map((s) => s.id)).toEqual([web, ...[land, shop].sort(byId)]);

    for (const bad of ['?sort=label.asc', '?page=0', '?perPage=101', '?enabled=yes', '?channel=myspace', '?limit=5']) {
      expect((await call(ws, 'GET', `/sources${bad}`)).status, bad).toBe(400);
    }
  });
});

describe('item store', () => {
  it('a new post takes a rev, the same text only moves last_seen_at, an edit saves the old text', async () => {
    const ws = await newWorkspace('upsert');
    const source = await groupSource(ws, 'upsert');
    const first = await inTenant(ws.id, () => store().upsert(source, [collected('1', 'Cần làm web')]));
    expect(first).toEqual({ new: 1, updated: 0 });
    const [before] = (await items(ws)).items;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await inTenant(ws.id, () => store().upsert(source, [collected('1', ' Cần làm web ')]))).toEqual({ new: 0, updated: 0 });
    const [same] = (await items(ws)).items;
    expect(same!.rev).toBe(before!.rev);
    expect(Date.parse(same!.lastSeenAt)).toBeGreaterThan(Date.parse(before!.lastSeenAt));

    expect(await inTenant(ws.id, () => store().upsert(source, [collected('1', 'Cần làm web gấp')]))).toEqual({ new: 0, updated: 1 });
    const [edited] = (await items(ws)).items;
    expect(edited).toMatchObject({ text: 'Cần làm web gấp', versionCount: 1 });
    expect(edited!.rev).toBeGreaterThan(before!.rev);
    const versions = await ws.owner.browser.getJson<{ items: { text: string }[] }>(`/api/w/${ws.id}/items/${edited!.id}/versions`);
    expect(versions.items.map((v) => v.text)).toEqual(['Cần làm web']);
  });

  it('a new number of comments is noted without a rev, so the post is not labelled again', async () => {
    const ws = await newWorkspace('comment-counts');
    const source = await groupSource(ws, 'comment-counts');
    const read = (comments: number | null) => inTenant(ws.id, () => store().upsert(source, [{ ...collected('1', 'Cần làm web'), comments }]));
    const stored = async () => (await systemPool.query('select rev, text_rev, comment_counts from items where workspace_id = $1', [ws.id])).rows[0];
    const anHourPasses = () =>
      systemPool.query(
        `update items set comment_counts = (select jsonb_agg(jsonb_build_array(c->0, (c->>1)::timestamptz - interval '1 hour')) from jsonb_array_elements(comment_counts) c) where workspace_id = $1`,
        [ws.id],
      );
    await read(2);
    const before = await stored();
    expect(before.comment_counts).toEqual([[2, expect.any(String)]]);
    await read(3);
    expect((await stored()).comment_counts).toEqual(before.comment_counts);
    await anHourPasses();
    await read(9);
    await anHourPasses();
    expect(await read(null)).toEqual({ new: 0, updated: 0 });
    const after = await stored();
    expect(after.comment_counts.map((c: [number, string]) => c[0])).toEqual([2, 9]);
    expect([after.rev, after.text_rev]).toEqual([before.rev, before.text_rev]);
  });

  it('a partial read or another source never bumps the rev', async () => {
    const ws = await newWorkspace('partial');
    const source = await groupSource(ws, 'partial-a');
    const other = await groupSource(ws, 'partial-b');
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'Bàn laptop gỗ, giá tốt, liên hệ')]));
    const [before] = (await items(ws)).items;
    expect(await inTenant(ws.id, () => store().upsert(source, [collected('1', 'Bàn laptop gỗ')]))).toEqual({ new: 0, updated: 0 });
    expect(await inTenant(ws.id, () => store().upsert(source, [collected('1', '')]))).toEqual({ new: 0, updated: 0 });
    // Another source's shape of the same post (a feed preview) is not an edit either.
    expect(await inTenant(ws.id, () => store().upsert(other, [collected('1', 'Bàn laptop gỗ, giá tốt, liên hệ — xem thêm')]))).toEqual({ new: 0, updated: 0 });
    const [after] = (await items(ws)).items;
    expect(after).toMatchObject({ rev: before!.rev, text: 'Bàn laptop gỗ, giá tốt, liên hệ', versionCount: 0 });
    expect((await items(ws, `?sourceId=${other}`)).items.map((i) => i.id)).toEqual([before!.id]);
  });

  it('concurrent upserts in one and in two workspaces: no error, nothing lost, distinct revs', async () => {
    const a = await newWorkspace('concurrent-a');
    const b = await newWorkspace('concurrent-b');
    const sourceA = await groupSource(a, 'concurrent');
    const sourceA2 = await groupSource(a, 'concurrent-2');
    const sourceB = await groupSource(b, 'concurrent');
    // Overlapping batches: every post is written by several transactions at once.
    const batch = (from: number) => Array.from({ length: 10 }, (_, i) => collected(String(from + i), `post ${from + i}`));
    await Promise.all([
      ...[0, 5, 10, 15].map((from) => inTenant(a.id, () => store().upsert(sourceA, batch(from)))),
      inTenant(a.id, () => store().upsert(sourceA2, batch(0))),
      ...[0, 5, 10].map((from) => inTenant(b.id, () => store().upsert(sourceB, batch(from)))),
    ]);
    const pageA = await items(a, '?perPage=100');
    const pageB = await items(b, '?perPage=100');
    expect(pageA.items.map((i) => i.nativeId).sort((x, y) => Number(x) - Number(y))).toEqual(Array.from({ length: 25 }, (_, i) => String(i)));
    expect(pageB.items).toHaveLength(20);
    const revs = [...pageA.items, ...pageB.items].map((i) => i.rev);
    expect(new Set(revs).size).toBe(revs.length);
    const { rows } = await systemPool.query<{ n: number }>('select count(*)::int as n from item_sources where source_id = $1', [sourceA]);
    expect(rows[0]!.n).toBe(25);
  });

  it('changes list every rev in order, and an unrelated open transaction does not hold them back', async () => {
    const ws = await newWorkspace('changes');
    const source = await groupSource(ws, 'changes');
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'one')]));
    await inTenant(ws.id, () => store().upsert(source, [collected('2', 'two')]));
    const changes = (afterRev = 0) => ws.owner.browser.getJson<ItemChanges>(`/api/w/${ws.id}/items/changes?afterRev=${afterRev}`);
    const settled = (await changes()).items;
    expect(settled.map((i) => i.nativeId)).toEqual(['1', '2']);
    expect(settled[0]!.rev).toBeLessThan(settled[1]!.rev);

    // Rev writers queue on the workspace's rev lock, so nothing else (here: a transaction with an
    // xid in another workspace's business) delays what is committed.
    const blocker = await systemPool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select pg_current_xact_id()');
      await inTenant(ws.id, () => store().upsert(source, [collected('3', 'three')]));
      expect((await changes()).items.map((i) => i.nativeId)).toEqual(['1', '2', '3']);
      await blocker.query('commit');
    } finally {
      blocker.release();
    }
    expect((await changes(settled[1]!.rev)).items.map((i) => i.nativeId)).toEqual(['3']);
  });

  it('a feed listing one post twice stores it once, from its first (newest) entry', async () => {
    const ws = await newWorkspace('batch-dup');
    const source = await groupSource(ws, 'batch-dup');
    expect(await inTenant(ws.id, () => store().upsert(source, [collected('1', 'newest'), collected('1', 'older'), collected('2', 'other')]))).toEqual({ new: 2, updated: 0 });
    const page = await items(ws);
    expect(page.items.find((i) => i.nativeId === '1')).toMatchObject({ text: 'newest', versionCount: 0 });
  });

  it('items of one workspace are invisible to another', async () => {
    const a = await newWorkspace('rls-a');
    const b = await newWorkspace('rls-b');
    const source = await groupSource(a, 'rls');
    await inTenant(a.id, () => store().upsert(source, [collected('1', 'secret post')]));
    const [item] = (await items(a)).items;
    expect((await items(b)).items).toEqual([]);
    expect((await call(b, 'GET', `/items/${item!.id}/versions`)).status).toBe(404);
    const firstPage = { page: 1, perPage: 50, sort: { field: 'firstSeenAt', dir: 'desc' } } as const;
    expect(await inTenant(b.id, () => store().list(firstPage))).toEqual({ items: [], total: 0, page: 1, perPage: 50 });
    // A page past the last counts through RLS too: no row and no total of the other workspace.
    expect(await inTenant(b.id, () => store().list({ ...firstPage, page: 2 }))).toEqual({ items: [], total: 0, page: 2, perPage: 50 });
    const { rows } = await systemPool.query<{ n: number }>('select count(*)::int as n from items where id = $1', [item!.id]);
    expect(rows[0]!.n).toBe(1);
    // Another member cannot read the workspace at all.
    expect((await b.owner.browser.request(`/api/w/${a.id}/items`)).status).toBe(403);
  });
});

describe('item list', () => {
  it('keeps the feed order of one run, newest first, across pages', async () => {
    const ws = await newWorkspace('batch-order');
    const source = await groupSource(ws, 'batch-order');
    const feed = Array.from({ length: 5 }, (_, i) => collected(String(100 + i), `post ${i}`));
    await inTenant(ws.id, () => store().upsert(source, feed));
    const first = await items(ws, '?perPage=3');
    const rest = await items(ws, '?perPage=3&page=2');
    expect(first).toMatchObject({ total: 5, page: 1, perPage: 3 });
    expect(rest).toMatchObject({ total: 5, page: 2, perPage: 3 });
    expect([...first.items, ...rest.items].map((i) => i.nativeId)).toEqual(['100', '101', '102', '103', '104']);
  });

  it('pages newest first with a total after filters, and searches without diacritics', async () => {
    const ws = await newWorkspace('list');
    const source = await groupSource(ws, 'list');
    for (const [id, text] of [['1', 'Tin Việt Nam hôm nay'], ['2', 'Cần làm app bán hàng'], ['3', 'Thời tiết Hà Nội']] as const) {
      await inTenant(ws.id, () => store().upsert(source, [collected(id, text)]));
    }
    const first = await items(ws, '?perPage=2');
    expect(first).toMatchObject({ total: 3, page: 1, perPage: 2 });
    expect(first.items.map((i) => i.nativeId)).toEqual(['3', '2']);
    const second = await items(ws, '?perPage=2&page=2');
    expect(second).toEqual({ items: [expect.objectContaining({ nativeId: '1' })], total: 3, page: 2, perPage: 2 });
    expect(await items(ws, '?perPage=2&page=3')).toEqual({ items: [], total: 3, page: 3, perPage: 2 });
    expect(await items(ws, '?q=viet%20nam')).toMatchObject({ items: [expect.objectContaining({ nativeId: '1' })], total: 1 });
    expect((await items(ws, '?q=HA%20NOI')).items.map((i) => i.nativeId)).toEqual(['3']);
    expect(await items(ws, '?channel=reddit')).toMatchObject({ items: [], total: 0 });
    expect((await items(ws, '?channel=reddit,facebook')).total).toBe(3);
    // A page past the end of a filtered list still counts that filter only.
    expect(await items(ws, '?q=ha%20noi&page=4')).toEqual({ items: [], total: 1, page: 4, perPage: 50 });
    expect((await items(ws, `?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).items).toEqual([]);
    for (const query of ['cursor=bogus', 'limit=2', 'nope=1', 'sort=id.desc', 'sort=firstSeenAt', 'perPage=101', 'page=0', 'channel=bogus', 'channel=']) {
      expect((await call(ws, 'GET', `/items?${query}`)).status).toBe(400);
    }
  });

  it('counts the posts first read in each hour after a moment, per channel, and leaves out the other hours', async () => {
    const ws = await newWorkspace('activity');
    const source = await groupSource(ws, 'activity');
    await inTenant(ws.id, () => store().upsert(source, ['1', '2', '3', '4'].map((id) => collected(id, `Bài ${id}`))));
    const since = new Date(Date.now() - 24 * 3_600_000);
    const seenAt = (nativeId: string, hoursAfterSince: number) =>
      systemPool.query('update items set first_seen_at = $3 where workspace_id = $1 and native_id = $2', [ws.id, nativeId, new Date(since.getTime() + hoursAfterSince * 3_600_000)]);
    await seenAt('1', 0);
    await seenAt('2', 5.5);
    await seenAt('3', 5.9);
    // One second before the window and its exact end both stay out.
    await seenAt('4', -1 / 3600);
    const activity = () => ws.owner.browser.getJson<ItemActivity>(`/api/w/${ws.id}/items/activity?since=${encodeURIComponent(since.toISOString())}`);
    expect(await activity()).toEqual({
      since: since.toISOString(),
      buckets: [
        { hour: 0, channel: 'facebook', items: 1, matches: 0 },
        { hour: 5, channel: 'facebook', items: 2, matches: 0 },
      ],
    });
    await seenAt('4', 24);
    expect((await activity()).buckets).toHaveLength(2);
    await seenAt('4', 23.99);
    expect((await activity()).buckets.at(-1)).toEqual({ hour: 23, channel: 'facebook', items: 1, matches: 0 });
    expect((await call(ws, 'GET', '/items/activity')).status).toBe(400);
    expect((await call(ws, 'GET', '/items/activity?since=yesterday')).status).toBe(400);
  });

  it('sorts by the posted time, falling back to when a post without one was first read', async () => {
    const ws = await newWorkspace('posted-sort');
    const source = await groupSource(ws, 'posted-sort');
    await inTenant(ws.id, () =>
      store().upsert(source, [
        { ...collected('old', 'posted in 2020'), postedAt: '2020-01-01T00:00:00.000Z' },
        collected('undated', 'no posted time'),
        { ...collected('newer', 'posted in 2021'), postedAt: '2021-01-01T00:00:00.000Z' },
      ]),
    );
    const order = async (sort: string, query = '') => (await items(ws, `?sort=${sort}${query}`)).items.map((i) => i.nativeId);
    expect(await order('postedAt.desc')).toEqual(['undated', 'newer', 'old']);
    expect(await order('postedAt.asc')).toEqual(['old', 'newer', 'undated']);
    expect([...(await order('postedAt.asc', '&perPage=2')), ...(await order('postedAt.asc', '&perPage=2&page=2'))]).toEqual(['old', 'newer', 'undated']);
  });
});

describe('rsshub runs', () => {
  it('run-now reads the source, stores its items, announces the run and the change', async () => {
    const ws = await newWorkspace('run-now');
    rsshub.answers.set('run-now', [post('11', '<p>Cần làm app</p>'), post('12', 'Bài thứ hai'), { link: 'https://www.facebook.com/x' }]);
    const source = await groupSource(ws, 'run-now');
    const events = await openEvents(ws.owner.browser, ws.id);
    const before = await lastSignalId(systemPool);
    try {
      const res = await call(ws, 'POST', `/sources/${source}/run`);
      expect(res.status).toBe(202);
      const { runId } = (await res.json()) as { runId: string };
      await eventually(async () => (await runsOf(source)).every((r) => r.finished));
      expect(await runsOf(source)).toEqual([expect.objectContaining({ id: runId, error_code: null, fetched: 2, new: 2, updated: 0, job_id: null })]);
      const seen: { type: string }[] = [];
      while (!seen.some((e) => e.type === 'items.changed')) seen.push((await events.nextData<{ type: string }>())!);
      expect(seen.filter((e) => e.type === 'source.run').length).toBeGreaterThanOrEqual(1);
    } finally {
      await events.cancel();
    }
    const reads = (await signalsAfter(systemPool, before, 'read')).filter((s) => s.workspace_id === ws.id);
    expect(reads).toEqual([
      expect.objectContaining({ severity: 'info', channel: 'facebook', payload: { scope: 'workspace', workspaceId: ws.id, channel: 'facebook', ok: true, new: 2 } }),
    ]);
    const runs = await ws.owner.browser.getJson<SourceRunList>(`/api/w/${ws.id}/sources/${source}/runs`);
    expect(runs.items[0]).toMatchObject({ fetched: 2, new: 2, warnings: [{ code: 'SKIPPED_ITEMS', n: 1 }] });
    const [listed] = (await ws.owner.browser.getJson<SourceList>(`/api/w/${ws.id}/sources`)).items;
    expect(listed).toMatchObject({ itemCount: 2, lastRun: expect.objectContaining({ fetched: 2 }) });
    expect((await items(ws)).items.map((i) => i.text).sort()).toEqual(['Bài thứ hai', 'Cần làm app']);
  });

  it('a read labels a group nobody named with the name its feed carries, and keeps a label a member wrote', async () => {
    const ws = await newWorkspace('group-name');
    const long = `${'Hội in ấn 🛸 '.repeat(12)}cuối`;
    rsshub.titles.set('1000001', long);
    rsshub.titles.set('1000002', 'Tên của nhóm');
    rsshub.answers.set('1000001', [post('n1', 'Cần in tem')]);
    rsshub.answers.set('1000002', [post('n2', 'Cần in hộp')]);
    const unnamed = await groupSource(ws, '1000001');
    const named = await createSource(ws, { channel: 'facebook', action: 'group', backend: 'public', params: { group: '1000002' }, label: 'Nhóm tôi đặt' });
    expect((await call(ws, 'POST', `/sources/${unnamed}/run`)).status).toBe(202);
    await eventually(async () => (await runsOf(unnamed)).every((r) => r.finished));
    expect((await call(ws, 'POST', `/sources/${named}/run`)).status).toBe(202);
    await eventually(async () => (await runsOf(named)).every((r) => r.finished));
    const listed = (await ws.owner.browser.getJson<SourceList>(`/api/w/${ws.id}/sources`)).items;
    expect(listed.find((s) => s.id === unnamed)?.label).toBe([...long].slice(0, 100).join(''));
    expect(listed.find((s) => s.id === named)?.label).toBe('Nhóm tôi đặt');
  });

  it('a worker crash fails the run with UPSTREAM_BROKEN, and the next run gets a new worker', async () => {
    const ws = await newWorkspace('crash');
    const crashing = await groupSource(ws, 'worker-crash');
    await tickUntilRead(crashing);
    const [crashed] = await runsOf(crashing);
    expect(crashed).toMatchObject({ finished: true, error_code: 'UPSTREAM_BROKEN' });
    const { rows } = await systemPool.query<{ fail_count: number; later: boolean }>(
      'select fail_count, next_run_at > now() + interval \'59 minutes\' as later from sources where id = $1',
      [crashing],
    );
    expect(rows[0]).toEqual({ fail_count: 1, later: true });
    // The crash took every read on that worker down; the next read forks a fresh one.
    const healthy = await groupSource(ws, 'worker-ok');
    await tickUntilRead(healthy);
    expect(await runsOf(healthy)).toEqual([expect.objectContaining({ finished: true, error_code: null, new: 1 })]);
  });

  it('a workspace created through the web collects right away, without a cutover', async () => {
    const owner = await signUp(hub, 'fresh-collect');
    const id = await createWorkspace(owner.browser, 'fresh-collect');
    const { rows } = await appPool.query<{ workspace_id: string }>('select workspace_id from lookup.collecting_workspaces()');
    expect(rows.map((r) => r.workspace_id)).toContain(id);
    const sources = await call({ owner, id }, 'GET', '/sources');
    expect(await sources.json()).toEqual(expect.objectContaining({ collecting: true }));
  });

  it('the scheduler skips workspaces before cutover and never opens a second run of a source', async () => {
    const legacy = await newWorkspace('not-cutover', { cutover: false });
    const legacySource = await groupSource(legacy, 'not-cutover');
    const ws = await newWorkspace('scheduled');
    const held = await groupSource(ws, 'hold-once');
    const pathsBefore = rsshub.paths.length;
    await runner().tick();
    await eventually(async () => rsshub.holding === 1);
    await makeDue(held);
    await runner().tick();
    expect((await runsOf(held)).length).toBe(1);
    expect(await runsOf(legacySource)).toEqual([]);
    expect(rsshub.paths.slice(pathsBefore).filter((p) => p.endsWith('/hold-once'))).toHaveLength(1);
    // Run-now while the run is open is refused rather than queued twice.
    expect((await call(ws, 'POST', `/sources/${held}/run`)).status).toBe(409);
    rsshub.releaseAll();
    await runner().idle();
    expect(await runsOf(held)).toEqual([expect.objectContaining({ finished: true, error_code: null })]);
  });

  it('run-now allows one open public read per workspace; another workspace is not affected', async () => {
    const ws = await newWorkspace('run-now-limit');
    const other = await newWorkspace('run-now-limit-other');
    const held = await groupSource(ws, 'hold-run-now');
    const second = await groupSource(ws, 'run-now-second');
    const elsewhere = await groupSource(other, 'run-now-elsewhere');
    // A new source is due at once: keep the minutely `collect.tick` from reading these, so only
    // run-now starts a read (and a refused run-now is seen not to be queued).
    await systemPool.query(`update sources set next_run_at = now() + interval '1 day' where id = any($1)`, [[held, second, elsewhere]]);
    expect((await call(ws, 'POST', `/sources/${held}/run`)).status).toBe(202);
    const refused = await call(ws, 'POST', `/sources/${second}/run`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: { code: 'RATE_LIMITED', message: expect.any(String) } });
    expect((await call(other, 'POST', `/sources/${elsewhere}/run`)).status).toBe(202);
    await eventually(async () => rsshub.holding === 1);
    await drainReads();
    await eventually(async () => (await runsOf(held))[0]?.finished === true && (await runsOf(elsewhere))[0]?.finished === true);
    expect(await runsOf(second)).toEqual([]);
    expect((await call(ws, 'POST', `/sources/${second}/run`)).status).toBe(202);
    await eventually(async () => (await runsOf(second))[0]?.finished === true);
  });

  it('a read waiting for an RSSHub slot counts from its real start, and is dropped if its run was closed meanwhile', async () => {
    // A read of another workspace takes the workspace slot; a second one queues behind it.
    const holders = await Promise.all(['slot-a', 'slot-b'].map((label) => newWorkspace(label)));
    for (const [i, ws] of holders.entries()) {
      const source = await groupSource(ws, `hold-slot-${i}`);
      expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    }
    await eventually(async () => rsshub.holding === 1);
    const late = await newWorkspace('slot-late');
    const closed = await newWorkspace('slot-closed');
    const lateSource = await groupSource(late, 'slot-late');
    const closedSource = await groupSource(closed, 'slot-closed');
    const lateRun = ((await (await call(late, 'POST', `/sources/${lateSource}/run`)).json()) as { runId: string }).runId;
    const closedRun = ((await (await call(closed, 'POST', `/sources/${closedSource}/run`)).json()) as { runId: string }).runId;
    await eventually(async () => (await fetchDispatched(lateRun)) && (await fetchDispatched(closedRun)));
    // As a slow queue looks to another hub process: the waiting run seems old, the other one is swept.
    await systemPool.query(`update runs set started_at = now() - interval '1 hour' where id = $1`, [lateRun]);
    await systemPool.query(`update runs set finished_at = now(), error_code = 'INTERRUPTED' where id = $1`, [closedRun]);
    const pathsBefore = rsshub.paths.length;
    await drainReads();
    const { rows } = await systemPool.query<{ recent: boolean; error_code: string | null }>(
      `select started_at > now() - interval '5 minutes' as recent, error_code from runs where id = $1`,
      [lateRun],
    );
    expect(rows[0]).toEqual({ recent: true, error_code: null });
    expect(rsshub.paths.slice(pathsBefore).some((p) => p.endsWith('/slot-closed'))).toBe(false);
    expect(await runsOf(closedSource)).toEqual([expect.objectContaining({ finished: true, error_code: 'INTERRUPTED', fetched: 0 })]);
  });

  it('a workspace with many due sources reads one a tick and never holds up another', async () => {
    const [busy, quiet] = await Promise.all(['turns-a', 'turns-b'].map((label) => newWorkspace(label))) as [Workspace, Workspace];
    const busySources = await Promise.all(Array.from({ length: 12 }, (_, i) => groupSource(busy, `hold-turn-${i}`)));
    const quietSource = await groupSource(quiet, 'hold-turn-q');
    // Only these two workspaces have due rsshub sources, whatever workspace the tick starts from.
    await systemPool.query(
      `update sources set next_run_at = now() + interval '1 day' where workspace_id not in ($1, $2) and backend = 'public' and next_run_at <= now()`,
      [busy.id, quiet.id],
    );
    await runner().tick();
    const opened = await Promise.all(busySources.map(runsOf));
    expect(opened.filter((runs) => runs.length === 1)).toHaveLength(1);
    expect(await runsOf(quietSource)).toHaveLength(1);
    // Workspace reads hold one slot together: the other waits, the second slot stays for the pool.
    await eventually(async () => rsshub.holding === 1);
    expect(hub.app.get(RsshubSlots).load('workspace')).toBe(2);
    // Held reads of later ticks would stall the other tests.
    await systemPool.query('update sources set enabled = false where workspace_id = $1', [busy.id]);
    await drainReads();
    expect(await runsOf(quietSource)).toEqual([expect.objectContaining({ finished: true })]);
  });

  it('stores posts carrying NUL characters', async () => {
    const ws = await newWorkspace('nul');
    rsshub.answers.set('nul', [{ ...post('31', 'Cần\u0000 làm web'), author: 'A\u0000', extra: { note: 'x\u0000' } }]);
    const source = await groupSource(ws, 'nul');
    await tickUntilRead(source);
    expect(await runsOf(source)).toEqual([expect.objectContaining({ finished: true, error_code: null, new: 1 })]);
    expect((await items(ws)).items).toEqual([expect.objectContaining({ nativeId: '31', text: 'Cần làm web', author: 'A' })]);
  });

  it('bounds the anonymous RSSHub reads a workspace queues', async () => {
    const ws = await newWorkspace('bounded');
    const sources = await Promise.all(['hold-1', 'hold-2', 'hold-3'].map((g) => groupSource(ws, g)));
    // Only this workspace has due rsshub sources, so no other read takes a slot first, whatever
    // workspace the tick starts from.
    await systemPool.query(
      `update sources set next_run_at = now() + interval '1 day' where workspace_id <> $1 and backend = 'public' and next_run_at <= now()`,
      [ws.id],
    );
    await runner().tick();
    await eventually(async () => rsshub.holding === 1);
    expect((await Promise.all(sources.map(runsOf))).filter((runs) => runs.length === 1)).toHaveLength(1);
    // The skipped sources are still due; later ticks read them, one a tick.
    rsshub.holdReads = false;
    try {
      rsshub.releaseAll();
      await runner().idle();
      await tick();
      await tick();
    } finally {
      rsshub.holdReads = true;
    }
    expect((await Promise.all(sources.map(runsOf))).every((runs) => runs.length === 1 && runs[0]!.finished)).toBe(true);
  });
});

// ---- opencli sources: reads through an agent ----

interface TestAgent {
  agentId: string;
  secret: string;
}

async function agentCall(agent: TestAgent, pathname: string, json: unknown = {}): Promise<Response> {
  return fetch(new URL(pathname, hub.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.agentId}:${agent.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
}

async function enrollAgent(ws: Workspace): Promise<TestAgent> {
  const created = await call(ws, 'POST', '/agents/enrollments', {});
  const { token } = (await created.json()) as { token: string };
  const res = await fetch(new URL('/agent/v1/enroll', hub.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, hostname: 'laptop-1', os: 'linux', version: MIN_VERSION, profiles: [PROFILE] }),
  });
  const body = EnrollResponse.parse(await res.json());
  return { agentId: body.agentId, secret: body.deviceSecret };
}

async function createAccount(ws: Workspace, agent: TestAgent | null, platform = 'facebook'): Promise<string> {
  const res = await call(ws, 'POST', '/accounts', {
    platform,
    handle: `handle-${randomUUID().slice(0, 8)}`,
    ...(agent ? { assignment: { agentId: agent.agentId, profile: PROFILE } } : {}),
  });
  if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

async function pollJob(agent: TestAgent) {
  const res = await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 200 });
  return PollResponse.parse(await res.json()).job;
}

describe('opencli runs', () => {
  it('run-now enqueues read.feed for the assigned profile; the result becomes items', async () => {
    const ws = await newWorkspace('account');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const source = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account, maxItems: 80 });
    const res = await call(ws, 'POST', `/sources/${source}/run`);
    expect(res.status).toBe(202);
    const job = (await pollJob(agent))!;
    expect(job).toMatchObject({ kind: 'read.feed', profile: PROFILE, input: { feed: { source: 'facebook.feed' }, limit: 50 } });
    expect((await runsOf(source))[0]).toMatchObject({ job_id: job.id, finished: false });
    // A second read of the same account is not started while this one is open.
    await makeDue(source);
    await runner().tick();
    expect(await runsOf(source)).toHaveLength(1);

    await agentCall(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken });
    const output = {
      rows: [
        { url: 'https://www.facebook.com/groups/1/posts/4700000000000001/', author: 'Người A', text: 'Cần làm app quản lý', posted_at: '2026-11-23T11:47:00.000Z' },
        { url: 'https://www.facebook.com/photo/?fbid=1', text: 'no post id' },
      ],
      warnings: [],
    };
    const done = await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, status: 'succeeded', output });
    expect(done.status).toBe(200);
    expect(await runsOf(source)).toEqual([expect.objectContaining({ finished: true, error_code: null, fetched: 1, new: 1 })]);
    expect((await items(ws)).items).toEqual([expect.objectContaining({ nativeId: '4700000000000001', author: 'Người A', text: 'Cần làm app quản lý' })]);
  });

  it('an empty read is told apart by why it was empty, and only the suspicious ones space the source out', async () => {
    const ws = await newWorkspace('empty-reads');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const source = await createSource(ws, { channel: 'facebook', action: 'group', backend: 'account', socialAccountId: account, params: { group: 'g1' } });
    /** One read of the source with these warnings; the minutes until its next run. */
    const read = async (warnings: string[], rows: unknown[] = []) => {
      expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
      const job = (await pollJob(agent))!;
      await agentCall(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken });
      const res = await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, status: 'succeeded', output: { rows, warnings } });
      expect(res.status).toBe(200);
      const { rows: state } = await systemPool.query<{ suspect_count: number; minutes: number }>(
        'select suspect_count, extract(epoch from next_run_at - now())::float8 / 60 as minutes from sources where id = $1',
        [source],
      );
      const last = (await ws.owner.browser.getJson<SourceRunList>(`/api/w/${ws.id}/sources/${source}/runs`)).items[0]!;
      return { warnings: last.warnings, suspects: state[0]!.suspect_count, minutes: state[0]!.minutes };
    };

    const post = { url: 'https://www.facebook.com/groups/1/posts/4700000000000077/', author: 'Lan', text: 'Cần làm web' };
    expect(await read([], [post])).toMatchObject({ warnings: [], suspects: 0 });
    // An agent without the codes, and one that says something the hub does not know: a plain empty read.
    expect(await read([])).toMatchObject({ warnings: [], suspects: 0 });
    const unknown = await read(['something new']);
    expect(unknown).toMatchObject({ warnings: [], suspects: 0 });
    expect(unknown.minutes).toBeLessThan(73);

    const suspect = await read(['SUSPECT_EMPTY']);
    expect(suspect).toMatchObject({ warnings: [{ code: 'SUSPECT_EMPTY' }], suspects: 1 });
    expect(suspect.minutes).toBeGreaterThan(118);
    const outside = await read(['NOT_MEMBER']);
    expect(outside).toMatchObject({ warnings: [{ code: 'NOT_MEMBER' }], suspects: 0 });
    expect(outside.minutes).toBeGreaterThan(24 * 60 - 2);

    // The account did nothing wrong: no strike, no lock, no error.
    const { rows: health } = await systemPool.query('select strikes, locked_until, last_error_code from account_health where social_account_id = $1', [account]);
    expect(health).toEqual([{ strikes: 0, locked_until: null, last_error_code: null }]);
    const { rows: audits } = await systemPool.query(`select 1 from audit_log where workspace_id = $1 and action = 'social_account.locked'`, [ws.id]);
    expect(audits).toEqual([]);
  });

  it('a failed job records its error code', async () => {
    const ws = await newWorkspace('opencli-fail');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, 'reddit');
    const source = await createSource(ws, { channel: 'reddit', action: 'feed', backend: 'account', socialAccountId: account });
    const before = await lastSignalId(systemPool);
    expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    const job = (await pollJob(agent))!;
    const error = { code: 'NEED_SETUP', message: 'not logged in', retryable: false };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, status: 'failed', error })).status).toBe(200);
    expect(await runsOf(source)).toEqual([expect.objectContaining({ finished: true, error_code: 'NEED_SETUP', fetched: 0 })]);
    const reads = (await signalsAfter(systemPool, before, 'read')).filter((s) => s.workspace_id === ws.id);
    expect(reads).toEqual([
      expect.objectContaining({ severity: 'bad', channel: 'reddit', payload: expect.objectContaining({ scope: 'workspace', ok: false, new: 0, errorCode: 'NEED_SETUP' }) }),
    ]);
  });

  it('a TikTok search runs on the member\'s account: one post per comment, 10 reads a day by default', async () => {
    const ws = await newWorkspace('tiktok');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, 'tiktok');
    const accounts = await ws.owner.browser.getJson<{ items: { id: string; readLimits: { dailyRunCap: number } }[] }>(`/api/w/${ws.id}/accounts`);
    expect(accounts.items.find((a) => a.id === account)?.readLimits.dailyRunCap).toBe(10);
    // A TikTok search is the member's own: the public backend is refused.
    expect((await call(ws, 'POST', '/sources', { everyMinutes: 60, channel: 'tiktok', action: 'search', backend: 'public', params: { q: 'sơn nhà' } })).status).toBe(400);
    const source = await createSource(ws, { channel: 'tiktok', action: 'search', backend: 'account', socialAccountId: account, params: { q: 'sơn nhà' }, maxItems: 100 });
    expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    const job = (await pollJob(agent))!;
    expect(job).toMatchObject({ kind: 'read.feed', profile: PROFILE, input: { feed: { source: 'tiktok.search', q: 'sơn nhà' }, limit: 100 } });

    await agentCall(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken });
    const video = 'https://www.tiktok.com/@shop/video/7400000000000000001';
    const output = {
      rows: [
        { url: video, author: 'nguoi_a', text: 'Video: Sơn nhà trọn gói\n\nBên mình báo giá giúp với', posted_at: '2026-12-08T03:00:00.000Z', comment_id: '7400000000000000101', video_id: '7400000000000000001' },
        { url: video, author: 'nguoi_b', text: 'no id', comment_id: 'abc' },
      ],
      warnings: [],
    };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, status: 'succeeded', output })).status).toBe(200);
    expect(await runsOf(source)).toEqual([expect.objectContaining({ finished: true, error_code: null, fetched: 1, new: 1 })]);
    expect((await items(ws)).items).toEqual([expect.objectContaining({ channel: 'tiktok', nativeId: '7400000000000000101', url: video, author: 'nguoi_a' })]);
  });

  it('an agent too old for TikTok refuses the read: the member is told to update it', async () => {
    const ws = await newWorkspace('tiktok-old');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, 'tiktok');
    const source = await createSource(ws, { channel: 'tiktok', action: 'search', backend: 'account', socialAccountId: account, params: { q: 'sơn nhà' } });
    expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    const job = (await pollJob(agent))!;
    const error = { code: 'BAD_INPUT', message: 'job refused: ✖ Invalid input at "input.source"', retryable: false };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, status: 'failed', error })).status).toBe(200);
    const runs = await ws.owner.browser.getJson<SourceRunList>(`/api/w/${ws.id}/sources/${source}/runs`);
    expect(runs.items[0]).toMatchObject({ errorCode: 'BAD_INPUT', errorMessage: expect.stringContaining('update the agent') });

    // A current agent that ran the read and had its result rejected keeps its own words.
    expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    const again = (await pollJob(agent))!;
    const rejected = { code: 'BAD_INPUT', message: 'hub rejected result: rows too long', retryable: false };
    expect((await agentCall(agent, `/agent/v1/jobs/${again.id}/result`, { leaseToken: again.leaseToken, status: 'failed', error: rejected })).status).toBe(200);
    const after = await ws.owner.browser.getJson<SourceRunList>(`/api/w/${ws.id}/sources/${source}/runs`);
    expect(after.items[0]).toMatchObject({ errorCode: 'BAD_INPUT', errorMessage: 'hub rejected result: rows too long' });
  });

  it('a TikTok keyword the agent would refuse is refused when the source is created', async () => {
    const ws = await newWorkspace('tiktok-bad-q');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, 'tiktok');
    for (const q of ['x'.repeat(101), 'sơn\tnhà']) {
      const res = await call(ws, 'POST', '/sources', { channel: 'tiktok', action: 'search', backend: 'account', socialAccountId: account, params: { q }, everyMinutes: 60 });
      expect(res.status).toBe(400);
    }
  });

  it('an unassigned account means no job: run-now answers 409 and the scheduler opens no run', async () => {
    const ws = await newWorkspace('unassigned');
    const account = await createAccount(ws, null);
    const source = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account });
    const res = await call(ws, 'POST', `/sources/${source}/run`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: 'AGENT_OFFLINE', message: expect.any(String) } });
    await runner().tick();
    expect(await runsOf(source)).toEqual([]);
  });

  it('a read given up because its machine rests is due again when the account may read, not a period later', async () => {
    const ws = await newWorkspace('queued-rest');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const source = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account });
    expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    await systemPool.query('update sources set every_minutes = 10080 where id = $1', [source]);
    await systemPool.query(`insert into agent_rests (agent_id, workspace_id, rest_until, accounts) values ($1, $2, now() + interval '2 hours', 2)`, [agent.agentId, ws.id]);
    await runner().tick();
    expect(await runsOf(source)).toEqual([expect.objectContaining({ finished: true, error_code: 'AGENT_RESTING' })]);
    const { rows } = await systemPool.query<{ hours: number }>('select extract(epoch from next_run_at - now())::float8 / 3600 as hours from sources where id = $1', [source]);
    // After the rest; at night it may also wait for the account's reading hours.
    expect(rows[0]!.hours).toBeGreaterThan(1.9);
    expect(rows[0]!.hours).toBeLessThan(24);
  });

  it('a read queued too long for an offline agent is cancelled and its run closed as BROWSER_OFFLINE', async () => {
    const ws = await newWorkspace('stale-queued');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const source = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account });
    expect((await call(ws, 'POST', `/sources/${source}/run`)).status).toBe(202);
    const [run] = await runsOf(source);
    await systemPool.query(`update agent_jobs set created_at = now() - interval '20 minutes' where id = $1`, [run!.job_id]);
    // An online agent will still take it.
    await systemPool.query('update agents set online = true where id = $1', [agent.agentId]);
    await runner().tick();
    expect((await runsOf(source))[0]).toMatchObject({ finished: false });

    await systemPool.query('update agents set online = false where id = $1', [agent.agentId]);
    await runner().tick();
    expect(await runsOf(source)).toEqual([expect.objectContaining({ finished: true, error_code: 'BROWSER_OFFLINE' })]);
    const { rows } = await systemPool.query<{ state: string; code: string }>(`select state, error->>'code' as code from agent_jobs where id = $1`, [run!.job_id]);
    expect(rows[0]).toEqual({ state: 'cancelled', code: 'BROWSER_OFFLINE' });
    const { rows: plan } = await systemPool.query<{ fail_count: number }>('select fail_count from sources where id = $1', [source]);
    expect(plan[0]!.fail_count).toBe(0);
    expect(await pollJob(agent)).toBeNull();
  });

  it('a source the account guard refuses is not due again before the guard opens', async () => {
    const ws = await newWorkspace('guard-defer');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const feed = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account });
    const lockedUntil = new Date(Date.now() + 3 * 3_600_000);
    await systemPool.query('insert into account_health (workspace_id, social_account_id, locked_until) values ($1, $2, $3)', [ws.id, account, lockedUntil]);
    await runner().tick();
    expect(await runsOf(feed)).toEqual([]);
    const { rows } = await systemPool.query<{ next_run_at: Date }>('select next_run_at from sources where id = $1', [feed]);
    expect(rows[0]!.next_run_at.getTime()).toBe(lockedUntil.getTime());
  });

  it('two run-nows of one account at once: one read starts, the other is refused', async () => {
    const ws = await newWorkspace('run-now-race');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const feed = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account });
    await systemPool.query(`update social_accounts set daily_run_cap = 5 where id = $1`, [account]);
    const group = await createSource(ws, { channel: 'facebook', action: 'group', backend: 'account', socialAccountId: account, params: { group: 'g' } });
    const results = await Promise.all([feed, group].map((id) => call(ws, 'POST', `/sources/${id}/run`)));
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    const refused = results.find((r) => r.status === 409)!;
    expect(await refused.json()).toEqual({ error: { code: 'BUSY', message: expect.any(String) } });
    const { rows } = await systemPool.query<{ n: number }>(
      'select count(*)::int as n from runs r join sources s on s.id = r.source_id where s.social_account_id = $1',
      [account],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('reads of the account not finished yet count toward its daily cap, so collect does not read past it, and retries soon', async () => {
    const ws = await newWorkspace('guard-pending');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const feed = await createSource(ws, { channel: 'facebook', action: 'feed', backend: 'account', socialAccountId: account });
    await systemPool.query('update social_accounts set daily_run_cap = 2 where id = $1', [account]);
    await systemPool.query(
      `insert into account_health (workspace_id, social_account_id, runs_today, runs_day)
       values ($1, $2, 1, (now() at time zone 'Asia/Ho_Chi_Minh')::date)`,
      [ws.id, account],
    );
    // A reply check queued for the account is the second read of today; a write is no read.
    const insertJob = async (kind: string) =>
      (
        await systemPool.query<{ id: string }>(
          `insert into agent_jobs (workspace_id, kind, input, agent_id, profile, social_account_id)
           values ($1, $2, '{}'::jsonb, $3, $4, $5) returning id`,
          [ws.id, kind, agent.agentId, PROFILE, account],
        )
      ).rows[0]!.id;
    await insertJob('write.comment');
    const check = await insertJob('read.replies');
    const refused = await call(ws, 'POST', `/sources/${feed}/run`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: { code: 'RATE_LIMITED', message: 'The account used its 2 reads of today' } });

    // The tick puts the source off a quarter of an hour, not to tomorrow: the check may be cancelled.
    await runner().tick();
    expect(await runsOf(feed)).toEqual([]);
    const nextRun = async () => (await systemPool.query<{ next_run_at: Date }>('select next_run_at from sources where id = $1', [feed])).rows[0]!.next_run_at.getTime();
    expect(await nextRun()).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(await nextRun()).toBeLessThan(Date.now() + 16 * 60_000);

    // Once the check is gone (cancelled, never run, never counted) the next due tick reads.
    await systemPool.query(`update agent_jobs set state = 'cancelled', finished_at = now() where id = $1`, [check]);
    await systemPool.query(`update sources set next_run_at = now() - interval '1 second' where id = $1`, [feed]);
    await runner().tick();
    expect(await runsOf(feed)).toHaveLength(1);

    // With the day's finished reads alone at the cap, the retry is the next day as before.
    await systemPool.query(`update agent_jobs set state = 'cancelled', finished_at = now() where social_account_id = $1`, [account]);
    await systemPool.query(`update runs set finished_at = now() where source_id = $1`, [feed]);
    await systemPool.query(`update account_health set runs_today = 2 where social_account_id = $1`, [account]);
    const guard = await inTenant(ws.id, () => hub.app.get(SocialAccounts).readGuard(account));
    expect(guard).toMatchObject({ ok: false, reason: 'daily-cap' });
    // The start of the next local day (whatever the hour now): midnight in the workspace zone.
    const retryAt = (guard as { retryAt: Date }).retryAt;
    expect(retryAt.getTime()).toBeGreaterThan(Date.now());
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(retryAt)).toBe('00:00');
  });

  it('the read guard uses the workspace zone: [8, 22] in Ho Chi Minh City while the process runs in UTC', async () => {
    const ws = await newWorkspace('guard');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    await systemPool.query('update social_accounts set active_hours_start = 8, active_hours_end = 22 where id = $1', [account]);
    const savedTz = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      const guard = (at: string) => inTenant(ws.id, () => hub.app.get(SocialAccounts).readGuard(account, new Date(at)));
      // 00:30 UTC is 07:30 local: refused although the UTC hour is far outside the window too.
      expect(await guard('2026-11-25T00:30:00Z')).toMatchObject({ ok: false, reason: 'off-hours' });
      // 01:30 UTC is 08:30 local: allowed although 01:00 UTC is outside [8, 22].
      expect(await guard('2026-11-25T01:30:00Z')).toMatchObject({ ok: true, agentId: agent.agentId, profile: PROFILE });
      // 14:30 UTC is 21:30 local: allowed; 15:30 UTC is 22:30 local: refused although 15:00 UTC is inside.
      expect(await guard('2026-11-25T14:30:00Z')).toMatchObject({ ok: true });
      expect(await guard('2026-11-25T15:30:00Z')).toMatchObject({ ok: false, reason: 'off-hours', code: 'RATE_LIMITED' });
    } finally {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
    }
  });
});

describe('classify', () => {
  it('labels items of their current rev, shows topics in the API, and relabels after an edit', async () => {
    const ws = await newWorkspace('classify');
    const source = await groupSource(ws, 'classify');
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'cần làm app bán hàng'), collected('2', 'bầu cử Mỹ'), collected('3', '   ')]));
    const classifier = hub.app.get(ClassifyRunner);
    const pending = () => inTenant(ws.id, () => store().pendingTopics(100));
    await eventually(async () => {
      await classifier.tick();
      return (await pending()).length === 0;
    });
    const byId = async () => Object.fromEntries((await items(ws)).items.map((i) => [i.nativeId, i.topics]));
    expect(await byId()).toEqual({ '1': ['tech'], '2': ['politics'], '3': [] });
    expect(llmCalls.some((c) => c.includes('"""\n\n"""'))).toBe(false);
    expect((await items(ws, '?topic=politics')).items.map((i) => i.nativeId)).toEqual(['2']);

    await inTenant(ws.id, () => store().upsert(source, [collected('2', 'bầu cử Mỹ, cập nhật: cần làm app theo dõi kết quả')]));
    expect((await pending()).map((p) => p.id)).toHaveLength(1);
    await eventually(async () => {
      await classifier.tick();
      return (await pending()).length === 0;
    });
    expect((await byId())['2']).toEqual(['tech', 'politics']);
  });

  it("with workspace providers off, a stored route is ignored and the LLM routes do not exist", async () => {
    const ws = await newWorkspace('classify-hub-only');
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into llm_providers (workspace_id, kind, name, base_url, model) values ($1, 'ollama', 'Own', 'http://127.0.0.1:9', 'own-7b') returning id`,
      [ws.id],
    );
    await systemPool.query(`insert into llm_task_routing (workspace_id, task, provider_id) values ($1, 'classify', $2)`, [ws.id, rows[0]!.id]);
    const source = await groupSource(ws, 'classify-hub-only');
    const before = await lastSignalId(systemPool);
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'bầu cử Mỹ')]));
    const classifier = hub.app.get(ClassifyRunner);
    await eventually(async () => {
      await classifier.tick();
      return (await inTenant(ws.id, () => store().pendingTopics(100))).length === 0;
    });
    const calls = await systemPool.query(`select provider_id, model from llm_calls where workspace_id = $1`, [ws.id]);
    expect(calls.rows).toEqual([{ provider_id: null, model: 'fake-model' }]);
    const batches = (await signalsAfter(systemPool, before, 'classify')).filter((s) => s.workspace_id === ws.id);
    expect(batches).toEqual([
      expect.objectContaining({ payload: { scope: 'workspace', workspaceId: ws.id, posts: 1, matched: 0, llmCalls: calls.rows.length, llmErrors: 0 } }),
    ]);

    for (const [method, pathname] of [['GET', '/llm/providers'], ['GET', '/llm/routing'], ['PUT', '/llm/routing']] as const) {
      const res = await call(ws, method, pathname, method === 'PUT' ? { routes: {} } : undefined);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: { code: 'WORKSPACE_LLM_DISABLED' } });
    }
  });

  it('labelling an item gives it a new rev, so the changes feed brings it back with its topics', async () => {
    const ws = await newWorkspace('classify-changes');
    const source = await groupSource(ws, 'classify-changes');
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'bầu cử Mỹ')]));
    const changes = (afterRev = 0) => ws.owner.browser.getJson<ItemChanges>(`/api/w/${ws.id}/items/changes?afterRev=${afterRev}`);
    const [stored] = (await changes()).items;
    expect(stored).toMatchObject({ nativeId: '1', topics: null });

    const classifier = hub.app.get(ClassifyRunner);
    await eventually(async () => {
      await classifier.tick();
      return (await inTenant(ws.id, () => store().pendingTopics(100))).length === 0;
    });
    const after = (await changes(stored!.rev)).items;
    expect(after).toEqual([expect.objectContaining({ id: stored!.id, topics: ['politics'] })]);
    expect(after[0]!.rev).toBeGreaterThan(stored!.rev);
    // Labels follow the text: the new rev does not make the item pending again.
    expect(await inTenant(ws.id, () => store().pendingTopics(100))).toEqual([]);
    expect((await changes(after[0]!.rev)).items).toEqual([]);
  });

  it('saving the same labels again writes nothing and keeps the rev', async () => {
    const ws = await newWorkspace('classify-same');
    const source = await groupSource(ws, 'classify-same');
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'bầu cử Mỹ')]));
    const [pending] = await inTenant(ws.id, () => store().pendingTopics(100));
    const state = async () =>
      (
        await systemPool.query<{ rev: string; classified_at: Date }>(
          'select i.rev, t.classified_at from items i join item_topics t on t.item_id = i.id where i.id = $1',
          [pending!.id],
        )
      ).rows[0]!;
    await inTenant(ws.id, () => store().saveTopics(pending!.id, pending!.textRev, { topics: ['politics'], industryMatch: null }, 'm'));
    const first = await state();
    await inTenant(ws.id, () => store().saveTopics(pending!.id, pending!.textRev, { topics: ['politics'], industryMatch: null }, 'm'));
    expect(await state()).toEqual(first);
    await inTenant(ws.id, () => store().saveTopics(pending!.id, pending!.textRev, { topics: ['politics', 'tech'], industryMatch: null }, 'm'));
    expect(Number((await state()).rev)).toBeGreaterThan(Number(first.rev));
  });

  it('an item the model cannot label is tried a few times, then left unlabelled until it is edited', async () => {
    const ws = await newWorkspace('classify-bad');
    const source = await groupSource(ws, 'classify-bad');
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'garbage in')]));
    const classifier = hub.app.get(ClassifyRunner);
    const pending = async () => (await inTenant(ws.id, () => store().pendingTopics(100))).map((p) => p.id);
    const [bad] = await pending();
    for (let i = 0; i < CLASSIFY_MAX_ATTEMPTS; i++) await classifier.tick();
    expect(await pending()).toEqual([]);
    // It no longer holds the queue: a new post is labelled on the next pass.
    await inTenant(ws.id, () => store().upsert(source, [collected('2', 'cần làm app')]));
    await classifier.tick();
    const byId = async () => Object.fromEntries((await items(ws)).items.map((i) => [i.nativeId, i.topics]));
    expect(await byId()).toEqual({ '1': null, '2': ['tech'] });
    // An edit is a new text: it gets its attempts again.
    await inTenant(ws.id, () => store().upsert(source, [collected('1', 'garbage in, rewritten')]));
    expect(await pending()).toEqual([bad]);
    await classifier.tick();
    const { rows } = await systemPool.query<{ attempts: number }>('select attempts from item_classify_failures where item_id = $1', [bad]);
    expect(rows[0]!.attempts).toBe(1);
  });
});
