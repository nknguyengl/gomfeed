import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { GroupNotices } from '../../src/modules/discovery/app/group-notices.ts';
import { GroupReviewer } from '../../src/modules/discovery/app/group-reviewer.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import type { LlmClient } from '../../src/platform/llm/llm-client.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { newIndustry, newWorkspace } from './pool-helpers.ts';

/** Detect: a lead when the post asks ("Cần"). */
const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    const user = request.messages.at(-1)?.content ?? '';
    return Promise.resolve({ text: JSON.stringify({ isLead: user.includes('Cần'), reason: 'Test.' }), inputTokens: 10, outputTokens: 5 });
  },
};

let hub: TestHub;
let systemPool: pg.Pool;
let appPool: pg.Pool;

const reviewer = () => hub.app.get(GroupReviewer);
const tag = () => randomUUID().slice(0, 8);

async function liveIndustry(label: string): Promise<{ industryId: string; workspaceId: string }> {
  const industryId = await newIndustry(systemPool, `Review ${label} ${tag()}`);
  const workspaceId = await newWorkspace(hub, systemPool, `review-${tag()}`, industryId);
  return { industryId, workspaceId };
}

interface Seed {
  /** Posts first seen through the group's feed, `ageDays` ago. */
  posts?: { text: string; ageDays: number }[];
  failCount?: number;
  lastErrorCode?: string | null;
  createdBy?: string;
}

/** A group discovery admitted to the industry 8 days ago, with its pool feed and what it read. */
async function admittedGroup(industryId: string, group: string, seed: Seed = {}): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into group_candidates (channel, group_key, title, found_by, found_industry_id, state)
     values ('facebook', $1, $2, 'search', $3, 'probed') returning id`,
    [group, `Hội ${group}`, industryId],
  );
  const candidateId = rows[0]!.id;
  await systemPool.query(
    `insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason, scored_at)
     values ($1, $2, 'probe', 20, 4, 'admitted', '4/20 buyer posts', now() - interval '8 days')`,
    [candidateId, industryId],
  );
  await systemPool.query(
    `insert into industry_sources (industry_id, channel, action, params, created_by, note) values ($1, 'facebook', 'group', $2, $3, 'auto: 4/20 buyer posts')`,
    [industryId, { group }, seed.createdBy ?? 'discovery'],
  );
  const feed = await systemPool.query<{ id: string }>(
    `insert into pool_feeds (channel, action, params, fail_count, last_error_code) values ('facebook', 'group', $1, $2, $3) returning id`,
    [{ group }, seed.failCount ?? 0, seed.lastErrorCode ?? null],
  );
  for (const post of seed.posts ?? []) {
    const nativeId = randomUUID();
    const item = await systemPool.query<{ id: string }>(
      `insert into pool_items (channel, native_id, url, text, first_seen_at)
       values ('facebook', $1, $2, $3, now() - make_interval(days => $4)) returning id`,
      [nativeId, `https://www.facebook.com/groups/${group}/posts/${nativeId}/`, post.text, post.ageDays],
    );
    await systemPool.query(`insert into pool_item_feeds (pool_item_id, feed_id, first_seen_at) values ($1, $2, now() - make_interval(days => $3))`, [
      item.rows[0]!.id,
      feed.rows[0]!.id,
      post.ageDays,
    ]);
  }
  return candidateId;
}

const posts = (n: number, text: string, ageDays = 2) => Array.from({ length: n }, (_, i) => ({ text: `${text} #${i}`, ageDays }));

async function reviewsOf(candidateId: string) {
  const { rows } = await systemPool.query<{ verdict: string; reason: string; new_posts: number; buyer_posts: number; sample_size: number; leads: number }>(
    `select verdict, reason, new_posts, buyer_posts, sample_size, leads from group_candidate_scores where candidate_id = $1 and kind = 'review' order by scored_at`,
    [candidateId],
  );
  return rows;
}

async function catalogRow(industryId: string, group: string) {
  const { rows } = await systemPool.query<{ enabled: boolean; note: string | null }>(
    `select enabled, note from industry_sources where industry_id = $1 and channel = 'facebook' and action = 'group' and params->>'group' = $2`,
    [industryId, group],
  );
  return rows[0];
}

async function inPoolCatalog(group: string): Promise<boolean> {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.pool', 'on', true)`);
    const { rows } = await client.query(`select 1 from lookup.pool_catalog() where channel = 'facebook' and action = 'group' and params = $1`, [{ group }]);
    return rows.length > 0;
  } finally {
    await client.query('rollback');
    client.release();
  }
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on', HUB_GROUP_DISCOVERY: 'on' }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
  await appPool?.end();
});

// Each test seeds the one group that is due: every earlier one was reviewed, retired or admitted just now.
beforeEach(() => {
  vi.restoreAllMocks();
});

describe('the weekly review of an admitted group', () => {
  it('retires a quiet group, which then leaves the pool catalog', async () => {
    const { industryId } = await liveIndustry('quiet');
    const group = `quiet-${tag()}`;
    const id = await admittedGroup(industryId, group, { posts: [...posts(3, 'Cần thợ'), ...posts(10, 'Cần thợ', 10)] });
    expect(await inPoolCatalog(group)).toBe(true);

    expect(await reviewer().tick()).toMatchObject({ retired: 1, kept: 0 });
    expect(await reviewsOf(id)).toEqual([{ verdict: 'retired', reason: '3 new posts in 7 days', new_posts: 3, buyer_posts: 0, sample_size: 0, leads: 0 }]);
    expect(await catalogRow(industryId, group)).toEqual({ enabled: false, note: 'auto: retired, 3 new posts in 7 days' });
    expect(await inPoolCatalog(group)).toBe(false);
  });

  it('retires a group whose reads all failed', async () => {
    const { industryId } = await liveIndustry('failing');
    const group = `failing-${tag()}`;
    const id = await admittedGroup(industryId, group, { failCount: 6, lastErrorCode: 'UPSTREAM_BROKEN' });

    await reviewer().tick();
    expect((await reviewsOf(id))[0]).toMatchObject({ verdict: 'retired', reason: 'reads failed for 7 days (UPSTREAM_BROKEN)' });
  });

  it('keeps a seller-only group and records its low rate and its leads', async () => {
    const { industryId, workspaceId } = await liveIndustry('sellers');
    const group = `sellers-${tag()}`;
    const id = await admittedGroup(industryId, group, { posts: posts(12, 'Bán nhà giá tốt') });
    // One lead a workspace of the industry got from the pool feed of the group.
    const feed = await systemPool.query<{ id: string }>(
      `select id from pool_feeds where channel = 'facebook' and action = 'group' and params = $1`,
      [{ group }],
    );
    const item = await systemPool.query<{ id: string }>(
      `insert into items (workspace_id, channel, native_id, url, text) values ($1, 'facebook', $2, $3, 'Cần mua nhà') returning id`,
      [workspaceId, randomUUID(), `https://www.facebook.com/groups/${group}/posts/1/`],
    );
    await systemPool.query('insert into item_pool_feeds (workspace_id, item_id, pool_feed_id) values ($1, $2, $3)', [workspaceId, item.rows[0]!.id, feed.rows[0]!.id]);
    await systemPool.query(`insert into leads (workspace_id, item_id, status) values ($1, $2, 'detected')`, [workspaceId, item.rows[0]!.id]);

    await reviewer().tick();
    expect(await reviewsOf(id)).toEqual([{ verdict: 'kept', reason: '12 new posts in 7 days', new_posts: 12, buyer_posts: 0, sample_size: 12, leads: 1 }]);
    expect((await catalogRow(industryId, group))?.enabled).toBe(true);
  });

  it('keeps a healthy group, measuring at most 40 of its newest posts', async () => {
    const { industryId } = await liveIndustry('healthy');
    const group = `healthy-${tag()}`;
    const id = await admittedGroup(industryId, group, { posts: [...posts(20, 'Cần tìm thợ', 1), ...posts(30, 'Ảnh đẹp', 3)] });

    await reviewer().tick();
    expect(await reviewsOf(id)).toEqual([{ verdict: 'kept', reason: '50 new posts in 7 days', new_posts: 50, buyer_posts: 20, sample_size: 40, leads: 0 }]);
    // Reviewed again only a week later.
    await reviewer().tick();
    expect(await reviewsOf(id)).toHaveLength(1);
  });

  it('never reviews a group an operator added', async () => {
    const { industryId } = await liveIndustry('operator');
    const group = `operator-${tag()}`;
    const id = await admittedGroup(industryId, group, { createdBy: 'test' });

    await reviewer().tick();
    expect(await reviewsOf(id)).toEqual([]);
    expect((await catalogRow(industryId, group))?.enabled).toBe(true);
  });
});

describe('a group that waited for room', () => {
  it('is admitted once its industry has room, and the operators hear of it', async () => {
    const { industryId } = await liveIndustry('waiting');
    const group = `waiting-${tag()}`;
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into group_candidates (channel, group_key, title, found_by, found_industry_id, state) values ('facebook', $1, 'Hội chờ', 'search', $2, 'probed') returning id`,
      [group, industryId],
    );
    await systemPool.query(
      `insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason)
       values ($1, $2, 'probe', 20, 5, 'over_capacity', '5/20 buyer posts, industry full')`,
      [rows[0]!.id, industryId],
    );
    const admitted = vi.spyOn(hub.app.get(GroupNotices), 'admitted');

    expect(await reviewer().tick()).toMatchObject({ admitted: 1 });
    expect(await catalogRow(industryId, group)).toEqual({ enabled: true, note: 'auto: 5/20 buyer posts (waited for room)' });
    expect(admitted.mock.calls[0]![0]).toEqual([{ industryId, key: group, title: 'Hội chờ', buyerPosts: 5, sampleSize: 20, replaced: null }]);
  });
});

describe('a waiting group an operator switched off', () => {
  it('stays out, whatever the case of the key the operator listed', async () => {
    const { industryId } = await liveIndustry('switched-off');
    const group = `switched-off-${tag()}`;
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into group_candidates (channel, group_key, title, found_by, found_industry_id, state) values ('facebook', $1, 'Hội tắt', 'search', $2, 'probed') returning id`,
      [group, industryId],
    );
    await systemPool.query(
      `insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason)
       values ($1, $2, 'probe', 20, 6, 'over_capacity', '6/20 buyer posts, industry full')`,
      [rows[0]!.id, industryId],
    );
    await systemPool.query(
      `insert into industry_sources (industry_id, channel, action, params, created_by, enabled) values ($1, 'facebook', 'group', $2, 'test', false)`,
      [industryId, { group: group.toUpperCase() }],
    );

    await reviewer().tick();
    const { rows: catalog } = await systemPool.query<{ created_by: string; enabled: boolean }>(
      `select created_by, enabled from industry_sources where industry_id = $1 and lower(params->>'group') = $2`,
      [industryId, group],
    );
    expect(catalog).toEqual([{ created_by: 'test', enabled: false }]);
  });
});

describe('the weekly summary', () => {
  it('counts what discovery added, kept and retired, and lists the groups', async () => {
    const send = vi.spyOn(hub.app.get(GroupNotices), 'send');
    const text = await reviewer().weeklySummary();
    expect(text).toMatch(/^Discovery tuần qua: thêm \d+, giữ \d+, tắt \d+ nhóm Facebook\./);
    expect(text).toContain('Đã tắt');
    expect(text).toContain('3 new posts in 7 days');
    expect(send).toHaveBeenCalledWith(text);
  });
});
