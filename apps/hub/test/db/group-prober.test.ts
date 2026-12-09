import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { RsshubFetchError, RsshubSlots, type DataItem, type RsshubFeed, type RsshubFetcher } from '../../src/modules/collect/index.ts';
import { GroupProber, PROBE_FAILURES_TO_PAUSE, PROBE_MODEL_PAUSE_MS } from '../../src/modules/discovery/app/group-prober.ts';
import { GroupStore } from '../../src/modules/discovery/app/group-store.ts';
import { GROUP_HUB_CAP, GROUP_INDUSTRY_CAP } from '../../src/modules/discovery/domain/group-rules.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import { LlmError, type LlmClient } from '../../src/platform/llm/llm-client.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { newIndustry, newWorkspace } from './pool-helpers.ts';

/** RSSHub as the test scripts it: the group (last path segment) picks the answer; unknown groups fail. */
class ScriptedRsshub implements RsshubFetcher {
  readonly answers = new Map<string, RsshubFeed>();

  fetch(path: string, limit: number): Promise<RsshubFeed> {
    const group = decodeURIComponent(path.split('/').at(-1) ?? '');
    const feed = this.answers.get(group);
    if (!feed) return Promise.reject(new RsshubFetchError('UPSTREAM_BROKEN', 'route failed'));
    return Promise.resolve({ ...feed, items: feed.items.slice(0, limit) });
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

const BUYER = 'Cần tìm người làm dịch vụ gấp';
const OTHER = 'Chia sẻ ảnh đẹp cuối tuần';
/**
 * In every post this file feeds a probe. The database is shared with earlier test files, and this hub's
 * workspace classify schedule may label their leftover items with the same fake model; only calls
 * carrying the marker are this file's.
 */
const PROBE_MARK = 'probe-sample';

/** A group page of `buyers` buyer posts out of `total`. */
function groupFeed(group: string, title: string, buyers: number, total = 20): RsshubFeed {
  const items: DataItem[] = Array.from({ length: total }, (_, n) => ({
    guid: `facebook:${group}-${n}`,
    link: `https://www.facebook.com/groups/${group}/posts/${n + 1}/`,
    description: `${n < buyers ? BUYER : OTHER} #${n} ${PROBE_MARK}`,
    author: 'Người A',
    pubDate: 'Mon, 23 Nov 2026 01:00:00 GMT',
  }));
  return { title, items };
}

/**
 * Detect: a lead when the post asks ("Cần"); group-fit: the ids in `fitIds`. Counts calls per
 * prompt. `llmMode` makes the model unreachable, or answer detect with text that does not parse.
 */
const llmCalls: string[] = [];
let fitIds: string[] = [];
let llmMode: 'ok' | 'down' | 'garbled' = 'ok';
const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    const user = request.messages.at(-1)?.content ?? '';
    if (user.includes(PROBE_MARK)) llmCalls.push(request.schemaName ?? '');
    if (llmMode === 'down') return Promise.reject(new LlmError('RATE_LIMITED', 'out of credit'));
    if (llmMode === 'garbled' && request.schemaName !== 'group_fit') return Promise.resolve({ text: 'not json', inputTokens: 10, outputTokens: 5 });
    const text = request.schemaName === 'group_fit' ? { industryIds: fitIds } : { isLead: user.includes('Cần'), reason: 'Test.' };
    return Promise.resolve({ text: JSON.stringify(text), inputTokens: 10, outputTokens: 5 });
  },
};

const rsshub = new ScriptedRsshub();
let hub: TestHub;
let systemPool: pg.Pool;
/** The prober's clock: each probe a few minutes after the last, so spacing never holds one back. */
let clock = Date.now() + 86_400_000;

const prober = () => hub.app.get(GroupProber);

async function probe(): Promise<boolean> {
  clock += 5 * 60_000;
  const { started } = await prober().tick(clock);
  await prober().idle();
  return started;
}

/** A live industry: approved and picked by a workspace. */
async function liveIndustry(tag: string): Promise<string> {
  const id = await newIndustry(systemPool, `Discovery ${tag} ${randomUUID().slice(0, 4)}`);
  await newWorkspace(hub, systemPool, `discovery-${randomUUID().slice(0, 8)}`, id);
  return id;
}

async function candidate(group: string, found: { industryId: string } | 'feed'): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into group_candidates (channel, group_key, found_by, found_industry_id) values ('facebook', $1, $2, $3) returning id`,
    [group, found === 'feed' ? 'feed' : 'search', found === 'feed' ? null : found.industryId],
  );
  return rows[0]!.id;
}

async function candidateRow(id: string) {
  const { rows } = await systemPool.query<{ state: string; title: string | null; probe_count: number; next_probe_at: Date | null }>(
    'select state, title, probe_count, next_probe_at from group_candidates where id = $1',
    [id],
  );
  return rows[0]!;
}

async function scoresOf(id: string) {
  const { rows } = await systemPool.query<{ industry_id: string; verdict: string; reason: string; sample_size: number; buyer_posts: number; model: string | null }>(
    'select industry_id, verdict, reason, sample_size, buyer_posts, model from group_candidate_scores where candidate_id = $1 order by scored_at, id',
    [id],
  );
  return rows;
}

async function catalogOf(group: string) {
  const { rows } = await systemPool.query<{ industry_id: string; created_by: string; enabled: boolean; note: string | null }>(
    `select industry_id, created_by, enabled, note from industry_sources where channel = 'facebook' and action = 'group' and lower(params->>'group') = $1`,
    [group],
  );
  return rows;
}

async function count(table: string, where = 'true', params: unknown[] = []): Promise<number> {
  const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from ${table} where ${where}`, params);
  return rows[0]!.n;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on', HUB_GROUP_DISCOVERY: 'on' }, collect: { rsshub }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

beforeEach(async () => {
  // Only the candidate a test adds is due: earlier ones wait.
  await systemPool.query(`update group_candidates set next_probe_at = now() + interval '1 year' where next_probe_at is not null`);
  llmCalls.length = 0;
  fitIds = [];
  llmMode = 'ok';
});

describe('a probe of a group found by search', () => {
  it('admits a group with 3 buyer posts of 20 and stores none of its posts', async () => {
    const industryId = await liveIndustry('admit');
    const group = `buyers-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Hội hỏi đáp dịch vụ', 3));
    const id = await candidate(group, { industryId });
    const poolItems = await count('pool_items');
    const items = await count('items');

    expect(await probe()).toBe(true);

    expect(await scoresOf(id)).toEqual([
      { industry_id: industryId, verdict: 'admitted', reason: '3/20 buyer posts', sample_size: 20, buyer_posts: 3, model: 'fake-model' },
    ]);
    expect(await catalogOf(group)).toEqual([{ industry_id: industryId, created_by: 'discovery', enabled: true, note: 'auto: 3/20 buyer posts' }]);
    expect(await candidateRow(id)).toMatchObject({ state: 'probed', title: 'Hội hỏi đáp dịch vụ', probe_count: 1, next_probe_at: null });
    expect(llmCalls.filter((c) => c === 'lead_detection')).toHaveLength(20);
    expect(await count('pool_llm_calls', 'industry_id = $1', [industryId])).toBe(20);
    expect(await count('pool_items')).toBe(poolItems);
    expect(await count('items')).toBe(items);
  });

  it('rejects a group with 2 buyer posts of 20, leaving no catalog row or pool feed', async () => {
    const industryId = await liveIndustry('reject');
    const group = `few-buyers-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Hội chia sẻ', 2));
    const id = await candidate(group, { industryId });

    await probe();

    expect(await scoresOf(id)).toMatchObject([{ verdict: 'rejected', reason: '2/20 buyer posts', sample_size: 20, buyer_posts: 2 }]);
    expect(await catalogOf(group)).toEqual([]);
    expect(await count('pool_feeds', `params = $1`, [{ group }])).toBe(0);
    expect((await candidateRow(id)).state).toBe('probed');
  });

  it('filters a job group by its name without calling the model', async () => {
    const industryId = await liveIndustry('name');
    const group = `jobs-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'TUYỂN DỤNG Hà Nội', 20));
    const id = await candidate(group, { industryId });

    await probe();

    expect(llmCalls).toEqual([]);
    expect(await candidateRow(id)).toMatchObject({ state: 'name_filtered', next_probe_at: null });
    expect(await scoresOf(id)).toMatchObject([{ verdict: 'rejected', reason: 'name: tuyển dụng', sample_size: 0 }]);
  });

  it('marks an unreadable group and probes it again in 7 days', async () => {
    const industryId = await liveIndustry('unreadable');
    const id = await candidate(`gone-${randomUUID().slice(0, 8)}`, { industryId });

    await probe();

    const row = await candidateRow(id);
    expect(row).toMatchObject({ state: 'unreadable', probe_count: 1 });
    const days = (row.next_probe_at!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    expect(await scoresOf(id)).toMatchObject([{ verdict: 'rejected', reason: 'unreadable: UPSTREAM_BROKEN', sample_size: 0 }]);
    expect(llmCalls).toEqual([]);
  });

  it('scores a group on its retry once it reads, despite the failed first probe', async () => {
    const industryId = await liveIndustry('retry');
    const group = `retry-${randomUUID().slice(0, 8)}`;
    const id = await candidate(group, { industryId });
    await probe();
    expect(await candidateRow(id)).toMatchObject({ state: 'unreadable' });

    rsshub.answers.set(group, groupFeed(group, 'Hội đọc lại được', 4));
    await systemPool.query('update group_candidates set next_probe_at = now() where id = $1', [id]);
    expect(await probe()).toBe(true);
    expect((await scoresOf(id)).at(-1)).toMatchObject({ verdict: 'admitted', buyer_posts: 4, sample_size: 20 });
    expect(await catalogOf(group)).toEqual([expect.objectContaining({ industry_id: industryId, enabled: true })]);
  });

  it('sets aside a group the model cannot judge, like one with too few posts', async () => {
    const industryId = await liveIndustry('garbled');
    const group = `garbled-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Hội khó hiểu', 5));
    const id = await candidate(group, { industryId });
    llmMode = 'garbled';

    await probe();
    expect(await candidateRow(id)).toMatchObject({ state: 'too_few_posts', probe_count: 1 });
    expect(await scoresOf(id)).toMatchObject([{ verdict: 'rejected', reason: 'not judged: 0 of 20 posts scored', sample_size: 0 }]);
    expect(await count('pool_llm_calls', `error_code = 'BAD_INPUT' and industry_id = $1`, [industryId])).toBe(20);
  });

  it('marks a group with fewer than 10 posts and judges nothing', async () => {
    const industryId = await liveIndustry('quiet');
    const group = `quiet-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Nhóm vắng', 5, 8));
    const id = await candidate(group, { industryId });

    await probe();

    expect(await candidateRow(id)).toMatchObject({ state: 'too_few_posts', probe_count: 1 });
    expect(llmCalls).toEqual([]);
  });
});

describe('a probe of a group seen in an account feed', () => {
  it('scores only the industries the group fits, and records the fit call without an industry', async () => {
    const fits = await liveIndustry('fit');
    const other = await liveIndustry('no-fit');
    fitIds = [fits, randomUUID()];
    const group = `feed-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Cư dân hỏi đáp', 4));
    const id = await candidate(group, 'feed');
    const fitCalls = await count('pool_llm_calls', 'industry_id is null');

    await probe();

    expect(llmCalls.filter((c) => c === 'group_fit')).toHaveLength(1);
    expect(await count('pool_llm_calls', 'industry_id is null')).toBe(fitCalls + 1);
    expect(await scoresOf(id)).toMatchObject([{ industry_id: fits, verdict: 'admitted' }]);
    expect((await catalogOf(group)).map((r) => r.industry_id)).toEqual([fits]);
    expect(await count('group_candidate_scores', 'candidate_id = $1 and industry_id = $2', [id, other])).toBe(0);
  });
});

describe('the probe tick', () => {
  it('starts nothing while both reader slots are busy', async () => {
    const industryId = await liveIndustry('slots');
    const group = `slots-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Hội', 5));
    const id = await candidate(group, { industryId });
    const slots = hub.app.get(RsshubSlots);
    await slots.acquire('pool');
    await slots.acquire('pool');
    try {
      expect(await probe()).toBe(false);
    } finally {
      slots.release('pool');
      slots.release('pool');
    }
    expect(await candidateRow(id)).toMatchObject({ state: 'new', probe_count: 0 });
    expect(await probe()).toBe(true);
    expect((await candidateRow(id)).state).toBe('probed');
  });

  it(`pauses after ${PROBE_FAILURES_TO_PAUSE} unreadable groups in a row`, async () => {
    const industryId = await liveIndustry('pause');
    for (let n = 0; n < PROBE_FAILURES_TO_PAUSE; n++) {
      await candidate(`blocked-${n}-${randomUUID().slice(0, 8)}`, { industryId });
      expect(await probe()).toBe(true);
    }
    const group = `after-pause-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Hội', 5));
    const id = await candidate(group, { industryId });
    expect(await probe()).toBe(false);
    clock += 6 * 3_600_000;
    expect(await probe()).toBe(true);
    expect((await candidateRow(id)).state).toBe('probed');
  });
});

/** An enabled discovery group of the industry, last measured at `buyers` of 20. */
async function admittedGroup(industryId: string, group: string, buyers: number): Promise<void> {
  const id = await candidate(group, { industryId });
  await systemPool.query(`update group_candidates set state = 'probed', next_probe_at = null where id = $1`, [id]);
  await systemPool.query(
    `insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason)
     values ($1, $2, 'probe', 20, $3, 'admitted', 'seeded')`,
    [id, industryId, buyers],
  );
  await systemPool.query(
    `insert into industry_sources (industry_id, channel, action, params, created_by, note) values ($1, 'facebook', 'group', $2, 'discovery', 'seeded')`,
    [industryId, { group }],
  );
}

describe('an unusable model', () => {
  it('leaves the group due, and pauses probing so no group is read for nothing', async () => {
    const industryId = await liveIndustry('model-down');
    const group = `model-down-${randomUUID().slice(0, 8)}`;
    rsshub.answers.set(group, groupFeed(group, 'Hội chờ mô hình', 5));
    const id = await candidate(group, { industryId });
    llmMode = 'down';

    expect(await probe()).toBe(true);
    expect(await candidateRow(id)).toMatchObject({ state: 'new', probe_count: 0 });
    expect(await scoresOf(id)).toEqual([]);
    expect(llmCalls).toHaveLength(1);

    llmMode = 'ok';
    expect(await probe()).toBe(false);
    clock += PROBE_MODEL_PAUSE_MS;
    expect(await probe()).toBe(true);
    expect((await scoresOf(id)).at(-1)).toMatchObject({ verdict: 'admitted', buyer_posts: 5 });
  });
});

describe('capacity', () => {
  it(`replaces the weakest of ${GROUP_INDUSTRY_CAP} groups only with a stronger one`, async () => {
    const industryId = await liveIndustry('full');
    const tag = randomUUID().slice(0, 6);
    const weakest = `weakest-${tag}`;
    await admittedGroup(industryId, weakest, 3);
    for (let n = 1; n < GROUP_INDUSTRY_CAP; n++) await admittedGroup(industryId, `strong-${n}-${tag}`, 10);

    const stronger = `stronger-${tag}`;
    rsshub.answers.set(stronger, groupFeed(stronger, 'Hội mạnh hơn', 4));
    const strongerId = await candidate(stronger, { industryId });
    expect(await probe()).toBe(true);
    expect((await scoresOf(strongerId)).at(-1)).toMatchObject({ verdict: 'admitted', buyer_posts: 4 });
    expect(await catalogOf(stronger)).toEqual([expect.objectContaining({ industry_id: industryId, enabled: true })]);
    expect(await catalogOf(weakest)).toEqual([expect.objectContaining({ enabled: false, note: `auto: replaced by ${stronger} (4/20 buyer posts)` })]);

    // The weakest is now the 4/20 group: a 3/20 group waits.
    const weaker = `weaker-${tag}`;
    rsshub.answers.set(weaker, groupFeed(weaker, 'Hội yếu hơn', 3));
    const weakerId = await candidate(weaker, { industryId });
    expect(await probe()).toBe(true);
    expect((await scoresOf(weakerId)).at(-1)).toMatchObject({ verdict: 'over_capacity', reason: '3/20 buyer posts, industry full' });
    expect(await catalogOf(weaker)).toEqual([]);
    expect(await count('industry_sources', `industry_id = $1 and created_by = 'discovery' and enabled`, [industryId])).toBe(GROUP_INDUSTRY_CAP);
  });

  it('retires no group when the stronger one turns out to be in the catalog already', async () => {
    const industryId = await liveIndustry('full-listed');
    const tag = randomUUID().slice(0, 6);
    const weakest = `weakest-${tag}`;
    await admittedGroup(industryId, weakest, 3);
    for (let n = 1; n < GROUP_INDUSTRY_CAP; n++) await admittedGroup(industryId, `strong-${n}-${tag}`, 10);
    // An operator lists the group while its probe is scoring it.
    const listed = `listed-${tag}`;
    const id = await candidate(listed, { industryId });
    await systemPool.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'facebook', 'group', $2, 'test')`, [
      industryId,
      { group: listed },
    ]);

    const admissions = await hub.app.get(GroupStore).finishProbe(
      { id, key: listed, title: null, foundBy: 'search', foundIndustryId: industryId, probeCount: 0 },
      { kind: 'scored', title: 'Hội', scores: [{ industryId, buyerPosts: 8, sampleSize: 20, eligible: true }], calls: [], promptVersion: 'test', model: 'fake-model' },
    );
    expect(admissions).toEqual([]);
    expect((await scoresOf(id)).at(-1)).toMatchObject({ verdict: 'rejected', reason: '8/20 buyer posts, already in the catalog' });
    expect(await catalogOf(weakest)).toEqual([expect.objectContaining({ enabled: true })]);
  });

  it(`admits no group past ${GROUP_HUB_CAP} across the hub`, async () => {
    const filler = await newIndustry(systemPool, `Discovery filler ${randomUUID().slice(0, 4)}`);
    const enabled = await count('industry_sources', `created_by = 'discovery' and enabled`);
    const params = Array.from({ length: Math.max(0, GROUP_HUB_CAP - enabled) }, (_, n) => ({ group: `filler-${n}-${randomUUID().slice(0, 6)}` }));
    await systemPool.query(
      `insert into industry_sources (industry_id, channel, action, params, created_by)
       select $1, 'facebook', 'group', p, 'discovery' from jsonb_array_elements($2::jsonb) p`,
      [filler, JSON.stringify(params)],
    );
    try {
      const industryId = await liveIndustry('hub-full');
      const group = `hub-full-${randomUUID().slice(0, 8)}`;
      rsshub.answers.set(group, groupFeed(group, 'Hội', 6));
      const id = await candidate(group, { industryId });
      expect(await probe()).toBe(true);
      expect((await scoresOf(id)).at(-1)).toMatchObject({ verdict: 'over_capacity', reason: '6/20 buyer posts, hub full' });
      expect(await catalogOf(group)).toEqual([]);
    } finally {
      await systemPool.query('delete from industry_sources where industry_id = $1', [filler]);
    }
  });
});
