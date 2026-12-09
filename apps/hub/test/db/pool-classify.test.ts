import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import { POOL_CLASSIFY_CAP, POOL_WARMUP_CALLS_PER_DAY, PoolClassifier } from '../../src/modules/classify/app/pool-classifier.ts';
import { systemPrompt } from '../../src/modules/classify/domain/topic-prompt.ts';
import { CLASSIFY_MAX_ATTEMPTS } from '../../src/modules/collect/index.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import { LlmError, type LlmClient } from '../../src/platform/llm/llm-client.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { addToCatalog, groupKey, newFeed, newIndustry, newWorkspace } from './pool-helpers.ts';

/** Labels by keyword; records each call's system and user message. `down`: the provider fails. */
const calls: { system: string; user: string }[] = [];
let down = false;
const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    const system = request.messages[0]?.content ?? '';
    const user = request.messages.at(-1)?.content ?? '';
    calls.push({ system, user });
    if (down) return Promise.reject(new LlmError('UPSTREAM_BROKEN', 'provider down'));
    const reply = (text: string) => Promise.resolve({ text, inputTokens: 10, outputTokens: 5 });
    if (user.includes('garbage')) return reply('not json');
    return reply(JSON.stringify({ ai: user.includes('AI'), tech: user.includes('app'), politics: false, industryMatch: user.includes('Cần') }));
  },
};

let hub: TestHub;
let systemPool: pg.Pool;

const classifier = () => hub.app.get(PoolClassifier);
const callsFor = (marker: string) => calls.filter((c) => c.user.includes(marker));

/** A post of `feedId`, first seen (and posted) `ageMinutes` ago. */
async function newPost(feedId: string, text: string, ageMinutes = 0): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into pool_items (channel, native_id, url, text, posted_at, first_seen_at)
     values ('facebook', $1, 'https://www.facebook.com/groups/g/posts/1/', $2, now() - make_interval(mins => $3), now() - make_interval(mins => $3))
     returning id`,
    [randomUUID(), text, ageMinutes],
  );
  await systemPool.query('insert into pool_item_feeds (pool_item_id, feed_id) values ($1, $2)', [rows[0]!.id, feedId]);
  return rows[0]!.id;
}

interface LabelRow {
  industry_id: string;
  text_rev: string;
  topics: string[] | null;
  industry_match: boolean | null;
  failures: number;
  rev: string | null;
  model: string | null;
}

async function labelsOf(postId: string): Promise<LabelRow[]> {
  const { rows } = await systemPool.query<LabelRow>(
    'select industry_id, text_rev, topics, industry_match, failures, rev, model from pool_item_labels where pool_item_id = $1 order by industry_id',
    [postId],
  );
  return rows;
}

/** A live industry (catalog lists `group`, a workspace screens for it). */
async function liveIndustry(tag: string, group: string): Promise<string> {
  const id = await newIndustry(systemPool, `Pool classify ${tag} ${randomUUID().slice(0, 4)}`);
  await addToCatalog(systemPool, id, groupKey(group));
  await newWorkspace(hub, systemPool, `pool-classify-${randomUUID().slice(0, 8)}`, id);
  return id;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_POOL: 'on' }, llm: { hubModels: everyTask(fakeLlm) } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('the pool classifier', () => {
  it('labels a post once per live industry listing its feed, with that industry in the prompt, and logs each call', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-${tag}`;
    const a = await liveIndustry(tag, group);
    const b = await liveIndustry(tag, group);
    const notLive = await newIndustry(systemPool, `Pool classify idle ${tag}`);
    await addToCatalog(systemPool, notLive, groupKey(group));
    const post = await newPost(await newFeed(systemPool, group), `Cần làm app AI ${tag}`);
    const before = await lastSignalId(systemPool);

    await classifier().tick();

    const labels = await labelsOf(post);
    expect(labels.map((l) => l.industry_id).toSorted()).toEqual([a, b].toSorted());
    for (const l of labels) {
      expect(l).toMatchObject({ topics: ['ai', 'tech'], industry_match: true, failures: 0, model: 'fake-model' });
      expect(l.rev).not.toBeNull();
    }
    expect(labels[0]!.rev).not.toBe(labels[1]!.rev);
    // The prompt is the one ClassifyRunner sends for the same industry.
    const { rows: profiles } = await systemPool.query<{ id: string; name_en: string; lead_definition: string }>(
      'select id, name_en, lead_definition from industries where id = any ($1)',
      [[a, b]],
    );
    expect(callsFor(tag).map((c) => c.system).toSorted()).toEqual(
      profiles.map((p) => systemPrompt({ nameEn: p.name_en, leadDefinition: p.lead_definition })).toSorted(),
    );
    const { rows: logged } = await systemPool.query<{ industry_id: string; ok: boolean; input_tokens: number }>(
      'select industry_id, ok, input_tokens from pool_llm_calls where industry_id = any ($1)',
      [[a, b, notLive]],
    );
    expect(logged.map((r) => r.industry_id).toSorted()).toEqual([a, b].toSorted());
    expect(logged.every((r) => r.ok && r.input_tokens === 10)).toBe(true);
    // One batch signal per industry, its call count the calls logged for that industry.
    const batches = (await signalsAfter(systemPool, before, 'classify')).filter((s) => [a, b, notLive].includes(s.industry_id!));
    expect(batches.map((s) => s.industry_id).toSorted()).toEqual([a, b].toSorted());
    for (const s of batches) {
      const llmCalls = logged.filter((r) => r.industry_id === s.industry_id).length;
      expect(s.payload).toEqual({ scope: 'pool', industryId: s.industry_id, posts: 1, matched: 1, llmCalls, llmErrors: 0 });
    }

    await classifier().tick();
    expect(callsFor(tag)).toHaveLength(2);
  });

  it('labels an edited text again', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-edit-${tag}`;
    await liveIndustry(tag, group);
    const post = await newPost(await newFeed(systemPool, group), `Tìm người làm web ${tag}`);
    await classifier().tick();
    const [before] = await labelsOf(post);
    expect(before).toMatchObject({ industry_match: false });

    await systemPool.query(`update pool_items set text = $2, text_rev = nextval('pool_rev_seq') where id = $1`, [post, `Cần làm app ${tag}`]);
    await classifier().tick();
    const [after] = await labelsOf(post);
    expect(after).toMatchObject({ industry_match: true, topics: ['tech'] });
    expect(Number(after!.text_rev)).toBeGreaterThan(Number(before!.text_rev));
    expect(Number(after!.rev)).toBeGreaterThan(Number(before!.rev));
    expect(callsFor(tag)).toHaveLength(2);
  });

  it('stops asking after the max attempts and saves a label with no verdict, so delivery is not held', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-fail-${tag}`;
    await liveIndustry(tag, group);
    const post = await newPost(await newFeed(systemPool, group), `garbage ${tag}`);

    for (let i = 1; i < CLASSIFY_MAX_ATTEMPTS; i++) {
      await classifier().tick();
      expect(await labelsOf(post)).toEqual([expect.objectContaining({ failures: i, rev: null, topics: null })]);
    }
    await classifier().tick();
    const [saved] = await labelsOf(post);
    expect(saved).toMatchObject({ failures: CLASSIFY_MAX_ATTEMPTS, topics: [], industry_match: null, model: 'fake-model' });
    expect(saved!.rev).not.toBeNull();

    await classifier().tick();
    expect(callsFor(tag)).toHaveLength(CLASSIFY_MAX_ATTEMPTS);
  });

  it('labels for a priority industry no workspace picked, live industries first, up to its calls of the day', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-warm-${tag}`;
    const warm = await newIndustry(systemPool, `Pool classify warm ${tag}`);
    await addToCatalog(systemPool, warm, groupKey(group));
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query('update industries set priority = false where id = $1', [warm]); });
    await systemPool.query('update industries set priority = true where id = $1', [warm]);
    const feed = await newFeed(systemPool, group);
    const first = await newPost(feed, `Cần làm app ${tag} 1`);

    await classifier().tick();
    expect((await labelsOf(first)).map((l) => l.industry_id)).toEqual([warm]);

    // The day's calls for it are spent: its posts wait, and nothing is asked.
    await systemPool.query(
      `insert into pool_llm_calls (industry_id, task, model, prompt_version, input_sha256, latency_ms, ok)
       select $1, 'classify', 'fake-model', 'v', 'x', 1, true from generate_series(1, $2::int)`,
      [warm, POOL_WARMUP_CALLS_PER_DAY],
    );
    const second = await newPost(feed, `Cần làm app ${tag} 2`);
    await classifier().tick();
    expect(await labelsOf(second)).toEqual([]);
    expect(callsFor(tag)).toHaveLength(1);
  });

  it('makes at most POOL_CLASSIFY_CAP calls in one tick, whatever is waiting', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-cap-${tag}`;
    for (let i = 0; i < 4; i++) await liveIndustry(tag, group);
    const feed = await newFeed(systemPool, group);
    for (let i = 0; i < 20; i++) await newPost(feed, `Bài ${i} ${tag}`);

    const before = calls.length;
    await classifier().tick();
    expect(calls.length - before).toBe(POOL_CLASSIFY_CAP);
  });
  it('labels only posts of the seed window, so a long-read feed newly listed is not labelled back to its start', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-window-${tag}`;
    await liveIndustry(tag, group);
    const feed = await newFeed(systemPool, group);
    const recent = await newPost(feed, `Cần làm app mới ${tag}`, 6 * 24 * 60);
    const old = await newPost(feed, `Cần làm app cũ ${tag}`, 8 * 24 * 60);
    await classifier().tick();
    expect(await labelsOf(recent)).toHaveLength(1);
    expect(await labelsOf(old)).toEqual([]);
    expect(callsFor(tag)).toHaveLength(1);
  });

  it('while the hub model is down, gives posts waiting over half an hour a label with no verdict, and keeps newer ones waiting', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-down-${tag}`;
    await liveIndustry(tag, group);
    const feed = await newFeed(systemPool, group);
    const waiting = await newPost(feed, `Cần làm app chờ ${tag}`, 45);
    const fresh = await newPost(feed, `Cần làm app mới ${tag}`, 5);
    down = true;
    try {
      const summary = await classifier().tick();
      expect(summary.error).toMatchObject({ code: 'UPSTREAM_BROKEN' });
    } finally {
      down = false;
    }
    const [released] = await labelsOf(waiting);
    expect(released).toMatchObject({ topics: [], industry_match: null, model: null });
    expect(released!.rev).not.toBeNull();
    expect(await labelsOf(fresh)).toEqual([]);

    // Back up: the newer post is labelled; the released one is not asked again.
    await classifier().tick();
    expect(await labelsOf(fresh)).toMatchObject([{ industry_match: true }]);
    expect(await labelsOf(waiting)).toEqual([released]);
  });

  it('while the hub model is down, keeps the waiting posts of a priority industry no workspace picked for a real label', async () => {
    const tag = randomUUID().slice(0, 8);
    const group = `classify-down-warm-${tag}`;
    const warm = await newIndustry(systemPool, `Pool classify down warm ${tag}`);
    await addToCatalog(systemPool, warm, groupKey(group));
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query('update industries set priority = false where id = $1', [warm]); });
    await systemPool.query('update industries set priority = true where id = $1', [warm]);
    const feed = await newFeed(systemPool, group);
    const waiting = await newPost(feed, `Cần làm app chờ ${tag}`, 45);
    down = true;
    try {
      await classifier().tick();
    } finally {
      down = false;
    }
    // No workspace waits on its delivery: nothing is released with no verdict.
    expect(await labelsOf(waiting)).toEqual([]);
    await classifier().tick();
    expect(await labelsOf(waiting)).toMatchObject([{ industry_id: warm, industry_match: true }]);
  });
});
