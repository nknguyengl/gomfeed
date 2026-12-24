import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PoolCollector } from '../../src/modules/collect/app/pool-collector.ts';
import { PoolStore } from '../../src/modules/collect/app/pool-store.ts';
import type { DataItem, RsshubFeed, RsshubFetcher } from '../../src/modules/collect/index.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { addToCatalog, groupKey, newIndustry, newWorkspace } from './pool-helpers.ts';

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

const post = (id: string, text: string): DataItem => ({
  guid: `facebook:${id}`,
  link: `https://www.facebook.com/groups/g/posts/${id}/`,
  description: text,
  author: 'Người A',
  pubDate: 'Mon, 23 Nov 2026 01:00:00 GMT',
});

const rsshub = new ScriptedRsshub();
let hub: TestHub;
let systemPool: pg.Pool;

const collector = () => hub.app.get(PoolCollector);

/** Ticks until no due feed is left, so every live feed (other tests' too) is read once. */
async function drain(): Promise<void> {
  while ((await collector().tick()).started > 0) await collector().idle();
}

/** Pool read signals written after `afterId` for the feed of `group`. */
async function readSignalsOf(afterId: number, group: string) {
  return (await signalsAfter(systemPool, afterId, 'read')).filter((s) => s.payload.label === `group ${group}`);
}

/** Makes the feed of `group` due now. */
async function due(group: string): Promise<void> {
  await systemPool.query(`update pool_feeds set next_run_at = now() where channel = 'facebook' and action = 'group' and params = $1`, [{ group }]);
}

async function feedsOf(group: string) {
  const { rows } = await systemPool.query<{ id: string; next_run_at: Date; last_fetched: number | null }>(
    `select id, next_run_at, last_fetched from pool_feeds where channel = 'facebook' and action = 'group' and params = $1`,
    [{ group }],
  );
  return rows;
}

async function postsOf(group: string) {
  const { rows } = await systemPool.query<{ native_id: string; text: string; text_rev: string }>(
    `select i.native_id, i.text, i.text_rev from pool_items i
       join pool_item_feeds f on f.pool_item_id = i.id
       join pool_feeds d on d.id = f.feed_id
      where d.params = $1 order by i.native_id`,
    [{ group }],
  );
  return rows;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on' }, collect: { rsshub } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('the pool collector', () => {
  it('reads a key two live industries list once, and never a key of an industry without a workspace', async () => {
    const tag = randomUUID().slice(0, 8);
    const shared = `shared-${tag}`;
    const unused = `unused-${tag}`;
    const a = await newIndustry(systemPool, `Pool A ${tag}`);
    const b = await newIndustry(systemPool, `Pool B ${tag}`);
    const idle = await newIndustry(systemPool, `Pool idle ${tag}`);
    await addToCatalog(systemPool, a, groupKey(shared));
    await addToCatalog(systemPool, b, groupKey(shared));
    await addToCatalog(systemPool, idle, groupKey(unused));
    await newWorkspace(hub, systemPool, `pool-a-${tag}`, a);
    await newWorkspace(hub, systemPool, `pool-b1-${tag}`, b);
    await newWorkspace(hub, systemPool, `pool-b2-${tag}`, b);
    rsshub.answers.set(shared, [post(`${tag}-2`, 'Cần thiết kế logo'), post(`${tag}-1`, 'Tìm thợ sửa nhà')]);
    const before = await lastSignalId(systemPool);

    await drain();

    expect(rsshub.readsOf(shared)).toBe(1);
    expect(rsshub.readsOf(unused)).toBe(0);
    expect(await feedsOf(unused)).toEqual([]);
    const [feed] = await feedsOf(shared);
    expect(feed).toMatchObject({ last_fetched: 2 });
    // Next run one cycle (±20 %) ahead, so the next tick does not read it again.
    expect(feed!.next_run_at.getTime()).toBeGreaterThan(Date.now() + 60 * 60_000);
    expect((await postsOf(shared)).map((p) => p.native_id)).toEqual([`${tag}-1`, `${tag}-2`]);
    expect(await readSignalsOf(before, shared)).toEqual([
      expect.objectContaining({
        severity: 'info',
        workspace_id: null,
        channel: 'facebook',
        payload: { scope: 'pool', channel: 'facebook', ok: true, new: 2, label: `group ${shared}` },
      }),
    ]);

    await drain();
    expect(rsshub.readsOf(shared)).toBe(1);
  });

  it('bumps text_rev once for an edit the same feed reports, and ignores another feed reporting a different text', async () => {
    const tag = randomUUID().slice(0, 8);
    const first = `edit-${tag}`;
    const other = `other-${tag}`;
    const industry = await newIndustry(systemPool, `Pool edit ${tag}`);
    await addToCatalog(systemPool, industry, groupKey(first));
    await addToCatalog(systemPool, industry, groupKey(other));
    await newWorkspace(hub, systemPool, `pool-edit-${tag}`, industry);
    const id = `${tag}-1`;
    rsshub.answers.set(first, [post(id, 'Cần làm web bán hàng')]);
    await drain();
    // The other feed reads the post after the first one stored it.
    rsshub.answers.set(other, [post(id, 'Một nội dung khác hẳn')]);
    await due(other);
    await drain();
    const [stored] = await postsOf(first);
    expect(stored!.text).toBe('Cần làm web bán hàng');

    rsshub.answers.set(first, [post(id, 'Cần làm web bán hàng, ngân sách 10 triệu')]);
    await due(first);
    await drain();
    const [edited] = await postsOf(first);
    expect(edited!.text).toBe('Cần làm web bán hàng, ngân sách 10 triệu');
    expect(Number(edited!.text_rev)).toBeGreaterThan(Number(stored!.text_rev));

    // The same text again, or a partial read, is no edit.
    rsshub.answers.set(first, [post(id, 'ngân sách 10 triệu')]);
    await due(first);
    await drain();
    const [again] = await postsOf(first);
    expect(again).toEqual(edited);
  });

  it('notes the comments of a post seen again without a new text_rev or label rev', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `counts-${tag}`;
    const industry = await newIndustry(systemPool, `Pool counts ${tag}`);
    await addToCatalog(systemPool, industry, groupKey(group));
    await newWorkspace(hub, systemPool, `pool-counts-${tag}`, industry);
    const id = `${tag}-1`;
    const stored = async () =>
      (
        await systemPool.query(
          `select i.id, i.text_rev, i.comment_counts, (select l.rev from pool_item_labels l where l.pool_item_id = i.id) as label_rev from pool_items i where i.native_id = $1`,
          [id],
        )
      ).rows[0];
    rsshub.answers.set(group, [{ ...post(id, 'Cần làm web'), comments: 2 }]);
    await drain();
    const { id: itemId } = await stored();
    await systemPool.query(`insert into pool_item_labels (pool_item_id, industry_id, text_rev, topics, industry_match, model, rev) select id, $2, text_rev, '[]', true, 'fake', nextval('pool_rev_seq') from pool_items where id = $1`, [itemId, industry]);
    await systemPool.query(`update pool_items set comment_counts = jsonb_build_array(jsonb_build_array(2, now() - interval '2 hours')) where id = $1`, [itemId]);
    const before = await stored();

    rsshub.answers.set(group, [{ ...post(id, 'Cần làm web'), comments: 8 }]);
    await due(group);
    await drain();
    const after = await stored();
    expect(after.comment_counts.map((c: [number, string]) => c[0])).toEqual([2, 8]);
    expect([after.text_rev, after.label_rev]).toEqual([before.text_rev, before.label_rev]);
  });

  it('drops the result of a read whose claim expired and was taken again', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `lease-${tag}`;
    const industry = await newIndustry(systemPool, `Pool lease ${tag}`);
    await addToCatalog(systemPool, industry, groupKey(group));
    await newWorkspace(hub, systemPool, `pool-lease-${tag}`, industry);
    await drain();
    const [feed] = await feedsOf(group);
    const store = hub.app.get(PoolStore);
    const stale = { feedId: feed!.id, channel: 'facebook' as const, action: 'group', params: { group }, claimedAt: '1970-01-01 00:00:00+00' };
    const outcome = { ok: true as const, feed: { items: [], warnings: [] } };
    const before = await lastSignalId(systemPool);
    expect(await store.finishRead(stale, outcome)).toBeNull();
    expect(await readSignalsOf(before, group)).toEqual([]);
    expect((await feedsOf(group))[0]).toEqual(feed);
  });
});
