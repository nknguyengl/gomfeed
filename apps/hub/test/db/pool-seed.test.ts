import { randomUUID } from 'node:crypto';
import type { ItemMatchCount } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { POOL_SEED_DAYS, POOL_SEED_MAX } from '../../src/modules/collect/index.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import type { LlmClient } from '../../src/platform/llm/llm-client.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';
import { addToCatalog, groupKey, headRev as feedHead, newFeed, newIndustry, pickIndustry as pick, poolPost as addPost, type PoolPost } from './pool-helpers.ts';

/**
 * Keeps each call's system message: a call that names the test's industry breaks the seed's promise
 * of no model calls. Calls for workspaces other test files left in the database, which the
 * `classify.tick` schedule labels with this default model meanwhile, name other industries or none.
 */
const systemMessages: string[] = [];
const callsAbout = (industryName: string) => systemMessages.filter((m) => m.includes(`Industry: ${industryName}`)).length;
const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    systemMessages.push(request.messages[0]?.content ?? '');
    return Promise.resolve({ text: '{}', inputTokens: null, outputTokens: null });
  },
};

let hub: TestHub;
let systemPool: pg.Pool;

interface Workspace {
  owner: SignedUp;
  id: string;
}

const pickIndustry = (ws: Workspace, industryId: string) => pick(ws.owner, ws.id, industryId);
const poolPost = (feedId: string, industryId: string, post: PoolPost) => addPost(systemPool, feedId, industryId, post);
const headRev = (feedId: string, industryId: string) => feedHead(systemPool, feedId, industryId);

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  return { owner, id: await createWorkspace(owner.browser, label) };
}

interface SeededItem {
  native_id: string;
  text: string;
  old: boolean;
  industry_id: string | null;
  industry_match: boolean | null;
  at_text: boolean | null;
  sources: number;
}

async function itemsOf(ws: Workspace): Promise<SeededItem[]> {
  const { rows } = await systemPool.query<SeededItem>(
    `select i.native_id, i.text, coalesce(i.posted_at, i.first_seen_at) < now() - make_interval(days => $2) as old,
            t.industry_id, t.industry_match, t.rev = i.text_rev as at_text,
            (select count(*)::int from item_pool_feeds f where f.item_id = i.id) as sources
     from items i left join item_topics t on t.item_id = i.id where i.workspace_id = $1`,
    [ws.id, POOL_SEED_DAYS],
  );
  return rows;
}

/** The cursor of the workspace's pool subscription. */
async function subscriptionRev(ws: Workspace): Promise<number | undefined> {
  const { rows } = await systemPool.query<{ rev: string }>('select rev from pool_subscriptions where workspace_id = $1', [ws.id]);
  return rows[0] && Number(rows[0].rev);
}

const classifyCalls = async (ws: Workspace) =>
  Number((await systemPool.query<{ n: string }>(`select count(*) as n from llm_calls where workspace_id = $1 and task = 'classify'`, [ws.id])).rows[0]!.n);

/** An industry whose catalog lists one group, with the pool feed of that group. */
async function industryWithFeed(tag: string): Promise<{ industryId: string; name: string; group: string; feedId: string }> {
  const name = `Pool seed ${tag} ${randomUUID().slice(0, 6)}`;
  const industryId = await newIndustry(systemPool, name);
  const group = `seed-${randomUUID().slice(0, 8)}`;
  await addToCatalog(systemPool, industryId, groupKey(group));
  return { industryId, name, group, feedId: await newFeed(systemPool, group) };
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on' }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('seeding from the pool', () => {
  it('gives a workspace that picks an industry its newest matching posts, labelled, with no model call', async () => {
    const { industryId, name, feedId } = await industryWithFeed('newest');
    for (let i = 0; i < POOL_SEED_MAX + 5; i++) await poolPost(feedId, industryId, { text: `Cần thiết kế ${i}`, ageDays: 1 + i / 100, match: true });
    await poolPost(feedId, industryId, { text: 'Không liên quan', ageDays: 0.5, match: false });
    await poolPost(feedId, industryId, { text: 'Cũ quá', ageDays: POOL_SEED_DAYS + 1, match: true });
    const ws = await newWorkspace('seed-newest');

    await pickIndustry(ws, industryId);

    const seeded = await itemsOf(ws);
    expect(seeded).toHaveLength(POOL_SEED_MAX);
    for (const item of seeded) {
      expect(item).toMatchObject({ old: false, industry_id: industryId, industry_match: true, at_text: true, sources: 1 });
      expect(item.text).toMatch(/^Cần thiết kế \d+$/);
    }
    // The newest ones.
    expect(seeded.map((i) => Number(i.text.split(' ').at(-1))).toSorted((a, b) => a - b)).toEqual([...Array(POOL_SEED_MAX).keys()]);
    expect(callsAbout(name)).toBe(0);
    expect(await classifyCalls(ws)).toBe(0);
    expect(await subscriptionRev(ws)).toBe(await headRev(feedId, industryId));
    expect((await ws.owner.browser.getJson<ItemMatchCount>(`/api/w/${ws.id}/items/matches`)).industry).toBe(POOL_SEED_MAX);
    // Nothing is left for the workspace classifier.
    const { rows: pending } = await systemPool.query(
      `select 1 from items i left join item_topics t on t.item_id = i.id where i.workspace_id = $1 and (t.item_id is null or t.rev < i.text_rev)`,
      [ws.id],
    );
    expect(pending).toEqual([]);
  });

  it('does not seed again when the same industry is saved again', async () => {
    const { industryId, feedId } = await industryWithFeed('resave');
    await poolPost(feedId, industryId, { text: 'Cần thiết kế', ageDays: 1, match: true });
    const ws = await newWorkspace('seed-resave');
    await pickIndustry(ws, industryId);
    await poolPost(feedId, industryId, { text: 'Cần thiết kế nữa', ageDays: 0.1, match: true });

    await pickIndustry(ws, industryId);
    expect((await itemsOf(ws)).map((i) => i.text)).toEqual(['Cần thiết kế']);
  });

  it('keeps the text of a post the workspace already holds and gives it no pool label', async () => {
    const { industryId, feedId } = await industryWithFeed('held');
    const nativeId = await poolPost(feedId, industryId, { text: 'Bản trong pool', ageDays: 1, match: true });
    const ws = await newWorkspace('seed-held');
    await systemPool.query(
      `insert into items (workspace_id, channel, native_id, url, text) values ($1, 'facebook', $2, 'https://www.facebook.com/groups/g/posts/1/', 'Bản của workspace')`,
      [ws.id, nativeId],
    );

    await pickIndustry(ws, industryId);
    expect(await itemsOf(ws)).toEqual([expect.objectContaining({ text: 'Bản của workspace', industry_id: null, industry_match: null, sources: 1 })]);
  });

  it('seeds the new industry on a change and keeps the posts of the old one', async () => {
    const first = await industryWithFeed('first');
    const second = await industryWithFeed('second');
    await poolPost(first.feedId, first.industryId, { text: 'Bài ngành một', ageDays: 1, match: true });
    await poolPost(second.feedId, second.industryId, { text: 'Bài ngành hai', ageDays: 1, match: true });
    const ws = await newWorkspace('seed-change');

    await pickIndustry(ws, first.industryId);
    await pickIndustry(ws, second.industryId);
    const byText = Object.fromEntries((await itemsOf(ws)).map((i) => [i.text, i.industry_id]));
    expect(byText).toEqual({ 'Bài ngành một': first.industryId, 'Bài ngành hai': second.industryId });
    expect(await subscriptionRev(ws)).toBe(await headRev(second.feedId, second.industryId));
  });

  it('seeds nothing and starts the cursor at zero for an industry the pool has no posts of', async () => {
    const { industryId } = await industryWithFeed('empty');
    const ws = await newWorkspace('seed-empty');
    await pickIndustry(ws, industryId);
    expect(await itemsOf(ws)).toEqual([]);
    expect(await subscriptionRev(ws)).toBe(0);
  });

  it('seeds from every feed of the industry catalog', async () => {
    const { industryId, feedId } = await industryWithFeed('feeds');
    const otherGroup = `seed-other-${randomUUID().slice(0, 8)}`;
    await addToCatalog(systemPool, industryId, groupKey(otherGroup));
    await poolPost(feedId, industryId, { text: 'Bài nhóm một', ageDays: 1, match: true });
    await poolPost(await newFeed(systemPool, otherGroup), industryId, { text: 'Bài nhóm hai', ageDays: 1, match: true });

    const ws = await newWorkspace('seed-feeds');
    await pickIndustry(ws, industryId);
    expect((await itemsOf(ws)).map((i) => i.text).sort()).toEqual(['Bài nhóm hai', 'Bài nhóm một']);
  });
});
