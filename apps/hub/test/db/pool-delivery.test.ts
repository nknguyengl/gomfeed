import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { PoolClassifier } from '../../src/modules/classify/app/pool-classifier.ts';
import { PoolCollector } from '../../src/modules/collect/app/pool-collector.ts';
import { CollectRunner, ItemStore, type DataItem, type RsshubFeed, type RsshubFetcher } from '../../src/modules/collect/index.ts';
import type { TenantDb } from '../../src/platform/db/with-tenant.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import { LlmError, type LlmClient } from '../../src/platform/llm/llm-client.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';
import { addToCatalog, groupKey, headRev, newFeed, newIndustry, pickIndustry, poolPost, type PoolPost } from './pool-helpers.ts';
import { POOL_DELIVERY_PAGE } from '../../src/modules/collect/app/pool-delivery.ts';

/** RSSHub as the test scripts it: the group name (last path segment) picks the answer. */
class ScriptedRsshub implements RsshubFetcher {
  readonly paths: string[] = [];
  readonly answers = new Map<string, DataItem[]>();

  fetch(path: string, limit: number): Promise<RsshubFeed> {
    this.paths.push(path);
    const group = decodeURIComponent(path.split('/').at(-1) ?? '');
    return Promise.resolve({ items: (this.answers.get(group) ?? []).slice(0, limit) });
  }

  readsOf(group: string): number {
    return this.paths.filter((p) => p.endsWith(`/${group}`)).length;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Labels by keyword and keeps each call's system message. It is also the default model of every
 * workspace other test files left in the database, which the `classify.tick` schedule labels
 * meanwhile, so a test counts only the calls that name its own industry. The burst test's edit is
 * refused: otherwise the `classify.pool-tick` schedule could label it at any minute. So are the
 * posts a test expects to find unlabelled, which `classify.tick` could otherwise label between
 * their write and the check.
 */
const systemMessages: string[] = [];
const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    systemMessages.push(request.messages[0]?.content ?? '');
    const user = request.messages.at(-1)?.content ?? '';
    if (UNLABELLED.some((text) => user.includes(text))) return Promise.reject(new LlmError('UPSTREAM_BROKEN', 'this edit stays unlabelled'));
    return Promise.resolve({ text: JSON.stringify({ ai: false, tech: user.includes('web'), politics: false, industryMatch: user.includes('Cần') }), inputTokens: 1, outputTokens: 1 });
  },
};

const UNLABELLED_EDIT = 'Cần burst sửa';
const OWN_POST = 'Bài riêng của B';
const NO_VERDICT = 'Không rõ';
const UNLABELLED = [UNLABELLED_EDIT, OWN_POST, NO_VERDICT];
const callsAbout = (industryName: string) => systemMessages.filter((m) => m.includes(`Industry: ${industryName}`)).length;

const post = (id: string, text: string): DataItem => ({
  guid: `facebook:${id}`,
  link: `https://www.facebook.com/groups/g/posts/${id}/`,
  description: text,
  author: 'Người A',
  // An hour ago: inside the window the pool labels.
  pubDate: new Date(Date.now() - 3_600_000).toUTCString(),
});

const rsshub = new ScriptedRsshub();
let hub: TestHub;
let systemPool: pg.Pool;

interface Workspace {
  owner: SignedUp;
  id: string;
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  return { owner, id: await createWorkspace(owner.browser, label) };
}

/** An industry whose catalog lists one group. */
async function industryOf(tag: string): Promise<{ industryId: string; name: string; group: string }> {
  const name = `Pool delivery ${tag} ${randomUUID().slice(0, 6)}`;
  const industryId = await newIndustry(systemPool, name);
  const group = `deliver-${randomUUID().slice(0, 8)}`;
  await addToCatalog(systemPool, industryId, groupKey(group));
  return { industryId, name, group };
}

/** A workspace that picked the industry, and so is subscribed to its pool. */
async function subscriber(label: string, industryId: string): Promise<Workspace> {
  const ws = await newWorkspace(label);
  await pickIndustry(ws.owner, ws.id, industryId);
  return ws;
}

const runner = () => hub.app.get(CollectRunner);
const makeDue = (ws: Workspace) => systemPool.query(`update pool_subscriptions set next_run_at = now() - interval '1 second' where workspace_id = $1`, [ws.id]);
const setCursor = (ws: Workspace, rev: number) => systemPool.query('update pool_subscriptions set rev = $2 where workspace_id = $1', [ws.id, rev]);

/** One scheduler pass for every collecting workspace, then the live reads it started are stored. */
async function tick(): Promise<void> {
  await runner().tick();
  await runner().idle();
}

interface Held {
  native_id: string;
  text: string;
  industry_match: boolean | null;
  at_text: boolean | null;
  versions: number;
}

async function itemsOf(workspaceId: string): Promise<Held[]> {
  const { rows } = await systemPool.query<Held>(
    `select i.native_id, i.text, t.industry_match, t.rev = i.text_rev as at_text,
            (select count(*)::int from item_versions v where v.item_id = i.id) as versions
     from items i left join item_topics t on t.item_id = i.id where i.workspace_id = $1 order by i.first_seen_at, i.native_id`,
    [workspaceId],
  );
  return rows;
}

async function subscriptionOf(ws: Workspace) {
  const { rows } = await systemPool.query<{ rev: string; due_in_minutes: number; delivered: boolean }>(
    `select rev, (extract(epoch from next_run_at - now()) / 60)::float8 as due_in_minutes, last_delivered_at is not null as delivered
     from pool_subscriptions where workspace_id = $1`,
    [ws.id],
  );
  const row = rows[0]!;
  return { ...row, rev: Number(row.rev) };
}

const runsOf = async (workspaceId: string) => Number((await systemPool.query<{ n: string }>('select count(*) as n from runs where workspace_id = $1', [workspaceId])).rows[0]!.n);
const classifyCalls = async (workspaceId: string) =>
  Number((await systemPool.query<{ n: string }>(`select count(*) as n from llm_calls where workspace_id = $1 and task = 'classify'`, [workspaceId])).rows[0]!.n);

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on' }, collect: { rsshub }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('delivery from the pool', () => {
  it('reads a feed once for two workspaces, which both get its posts labelled, and an edit as a new version', async () => {
    const { industryId, name, group } = await industryOf('e2e');
    const a = await subscriber('deliver-a', industryId);
    const b = await subscriber('deliver-b', industryId);
    const id = randomUUID().slice(0, 8);
    rsshub.answers.set(group, [post(id, 'Cần làm web bán hàng')]);

    const collector = hub.app.get(PoolCollector);
    const drainPool = async () => {
      while ((await collector.tick()).started > 0) await collector.idle();
      await hub.app.get(PoolClassifier).tick();
    };
    await drainPool();
    await makeDue(a);
    await makeDue(b);
    await tick();

    expect(rsshub.readsOf(group)).toBe(1);
    // Labelled once by the hub model for the industry, not once per workspace.
    expect(callsAbout(name)).toBe(1);
    for (const ws of [a, b]) {
      expect(await itemsOf(ws.id)).toEqual([{ native_id: id, text: 'Cần làm web bán hàng', industry_match: true, at_text: true, versions: 0 }]);
      expect(await classifyCalls(ws.id)).toBe(0);
      // The system's reads are not the workspace's: no source, no run.
      expect(await runsOf(ws.id)).toBe(0);
      expect((await systemPool.query('select 1 from sources where workspace_id = $1', [ws.id])).rows).toEqual([]);
      const state = await subscriptionOf(ws);
      expect(state.delivered).toBe(true);
      expect(state.due_in_minutes).toBeGreaterThan(5);
      expect(state.due_in_minutes).toBeLessThanOrEqual(10);
    }

    rsshub.answers.set(group, [post(id, 'Cần làm web bán hàng, ngân sách 10 triệu')]);
    await systemPool.query(`update pool_feeds set next_run_at = now() where params = $1`, [{ group }]);
    await drainPool();
    await makeDue(a);
    await makeDue(b);
    await tick();
    for (const ws of [a, b]) {
      expect(await itemsOf(ws.id)).toEqual([{ native_id: id, text: 'Cần làm web bán hàng, ngân sách 10 triệu', industry_match: true, at_text: true, versions: 1 }]);
    }
  });

  describe('with a pool written by the test', () => {
    let industryId: string;
    let group: string;
    let feedId: string;
    const add = (p: PoolPost) => poolPost(systemPool, feedId, industryId, p);

    beforeAll(async () => {
      ({ industryId, group } = await industryOf('pool'));
      feedId = await newFeed(systemPool, group);
    });

    it('pages a burst forward until caught up, then waits, and holds back an unlabelled edit', async () => {
      const ws = await subscriber('deliver-burst', industryId);
      await setCursor(ws, await headRev(systemPool, feedId, industryId));
      await systemPool.query(`delete from items where workspace_id = $1`, [ws.id]);

      const total = POOL_DELIVERY_PAGE * 2 + 20;
      for (let i = 0; i < total; i++) await add({ text: `Cần burst ${i}`, ageDays: 0.5, match: i % 2 === 0 });
      // The hub's own `collect.tick` schedule may deliver a page between two of these ticks, so only
      // the page size and the end state are checked, not which tick brought which page.
      for (let i = 0; i < 5 && (await itemsOf(ws.id)).length < total; i++) {
        await makeDue(ws);
        await tick();
        const held = (await itemsOf(ws.id)).length;
        expect(held % POOL_DELIVERY_PAGE === 0 || held === total).toBe(true);
      }
      const all = await itemsOf(ws.id);
      expect(all).toHaveLength(total);
      expect(all.filter((h) => h.industry_match).length).toBe(total / 2);
      const caughtUp = await subscriptionOf(ws);
      expect(caughtUp.rev).toBe(await headRev(systemPool, feedId, industryId));
      expect(caughtUp.due_in_minutes).toBeGreaterThan(5);
      expect(await runsOf(ws.id)).toBe(0);

      // The pool post's text changes and is not labelled yet: it is not served with its old label.
      const edited = all.find((h) => h.text === 'Cần burst 0')!.native_id;
      await systemPool.query(`update pool_items set text = $2, text_rev = nextval('pool_rev_seq') where native_id = $1`, [edited, UNLABELLED_EDIT]);
      await makeDue(ws);
      await tick();
      expect((await itemsOf(ws.id)).find((h) => h.native_id === edited)!.text).toBe('Cần burst 0');
    });

    it('looks every minute while a young subscription has no post, then every ten', async () => {
      const ws = await subscriber('deliver-eager', industryId);
      await setCursor(ws, await headRev(systemPool, feedId, industryId));
      await systemPool.query(`delete from items where workspace_id = $1`, [ws.id]);
      await makeDue(ws);
      await tick();
      expect((await subscriptionOf(ws)).due_in_minutes).toBeLessThanOrEqual(1);

      await add({ text: 'Cần bài đầu tiên', ageDays: 0.01, match: true });
      await makeDue(ws);
      await tick();
      // The post an earlier test edited may get its label meanwhile and come too: only this test's post counts.
      expect((await itemsOf(ws.id)).map((h) => h.text).filter((text) => !text.startsWith('Cần burst'))).toEqual(['Cần bài đầu tiên']);
      expect((await subscriptionOf(ws)).due_in_minutes).toBeGreaterThan(5);
    });

    it('stores a post the pool gave up on without a label, for the workspace classifier', async () => {
      const ws = await subscriber('deliver-no-verdict', industryId);
      await setCursor(ws, await headRev(systemPool, feedId, industryId));
      const nativeId = await add({ text: NO_VERDICT, ageDays: 0.1, match: null });
      await makeDue(ws);
      await tick();
      expect((await itemsOf(ws.id)).find((h) => h.native_id === nativeId)).toMatchObject({ industry_match: null, at_text: null });
    });

    it('skips a feed the workspace opted out of, and moves its cursor past it', async () => {
      const ws = await subscriber('deliver-optout', industryId);
      await setCursor(ws, await headRev(systemPool, feedId, industryId));
      await systemPool.query(`insert into pool_feed_optouts (workspace_id, channel, action, params) values ($1, 'facebook', 'group', $2)`, [ws.id, { group }]);
      const nativeId = await add({ text: 'Cần bài bị bỏ qua', ageDays: 0.01, match: true });
      await makeDue(ws);
      await tick();
      expect((await itemsOf(ws.id)).map((h) => h.native_id)).not.toContain(nativeId);
      expect((await subscriptionOf(ws)).rev).toBe(await headRev(systemPool, feedId, industryId));
    });

    it('never edits or labels a post the workspace holds from its own source, and never takes it into the pool', async () => {
      const ws = await subscriber('deliver-isolated', industryId);
      const nativeId = `own-${randomUUID().slice(0, 8)}`;
      const ownSource = (
        (await (
          await ws.owner.browser.request(`/api/w/${ws.id}/sources`, {
            method: 'POST',
            json: { channel: 'facebook', action: 'group', backend: 'public', params: { group: `private-${nativeId}` }, everyMinutes: 60 },
          })
        ).json()) as { id: string }
      ).id;
      const tenantDb = hub.app.get<TenantDb>(TENANT_DB);
      const tenant = hub.app.get(TenantTx);
      await tenantDb.withTenant(ws.id, (tx) =>
        tenant.run(ws.id, tx, () =>
          hub.app.get(ItemStore).upsert(ownSource, [
            { channel: 'facebook', nativeId, url: 'https://www.facebook.com/groups/p/posts/1/', author: 'B', text: OWN_POST, postedAt: null, raw: {} },
          ]),
        ),
      );
      await setCursor(ws, await headRev(systemPool, feedId, industryId));
      await add({ text: 'Cần bản pool', ageDays: 0.05, match: true, nativeId });
      await makeDue(ws);
      await tick();

      expect((await itemsOf(ws.id)).find((h) => h.native_id === nativeId)).toMatchObject({ text: OWN_POST, industry_match: null, versions: 0 });
      const { rows } = await systemPool.query(`select 1 from pool_items where text = $1`, [OWN_POST]);
      expect(rows).toEqual([]);
    });

    it('lists the feed with its post count for the operator', async () => {
      const stdout: string[] = [];
      const code = await main(['system', 'pool', 'feeds'], {
        env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester' },
        logger: createLogger({ name: 'cli-test', level: 'fatal' }),
        stdout: (line) => stdout.push(line),
        stderr: () => undefined,
      });
      expect(code).toBe(0);
      const row = stdout.map((line) => JSON.parse(line) as { id: string; params: unknown; industries: number; posts: number }).find((r) => r.id === feedId);
      expect(row).toMatchObject({ params: { group }, industries: 1 });
      expect(row!.posts).toBeGreaterThan(0);
    });
  });

  it('reads live an own source with a pool key', async () => {
    const { industryId, group } = await industryOf('own');
    const feed = await newFeed(systemPool, group);
    await poolPost(systemPool, feed, industryId, { text: 'Cần từ pool', ageDays: 0.1, match: true });
    const ws = await subscriber('deliver-own-live', industryId);
    const res = await ws.owner.browser.request(`/api/w/${ws.id}/sources`, {
      method: 'POST',
      json: { channel: 'facebook', action: 'group', backend: 'public', params: { group }, everyMinutes: 60 },
    });
    expect(res.status).toBe(201);
    const { id: sourceId } = (await res.json()) as { id: string };
    const id = randomUUID().slice(0, 8);
    rsshub.answers.set(group, [post(id, 'Đọc trực tiếp')]);
    const reads = rsshub.readsOf(group);
    await systemPool.query(`update sources set next_run_at = now() - interval '1 second' where id = $1`, [sourceId]);
    for (let i = 0; i < 20 && rsshub.readsOf(group) === reads; i++) await tick();
    expect(rsshub.readsOf(group)).toBeGreaterThan(reads);
    expect((await itemsOf(ws.id)).map((h) => h.text)).toContain('Đọc trực tiếp');
  });
});
