import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, onTestFinished, vi } from 'vitest';
import type { GroupSearchEngine, SearchAnswer } from '../../src/modules/discovery/adapters/group-search-engines.ts';
import { GroupFinder, SEARCH_WARMUP_PER_WEEK } from '../../src/modules/discovery/app/group-finder.ts';
import { GroupNotices } from '../../src/modules/discovery/app/group-notices.ts';
import { everyTask } from '../../src/modules/llm/app/hub-models.ts';
import type { LlmClient } from '../../src/platform/llm/llm-client.ts';
import { startTestHub, type TestHub } from './hub-client.ts';
import { newIndustry, newWorkspace } from './pool-helpers.ts';

/** A search engine as the test scripts it: per query an answer, otherwise no group. Records each query. */
class ScriptedEngine implements GroupSearchEngine {
  readonly answers = new Map<string, SearchAnswer>();
  readonly asked: string[] = [];
  fallback: SearchAnswer = { ok: true, keys: [] };

  constructor(readonly name: string) {}

  search(query: string): Promise<SearchAnswer> {
    this.asked.push(query);
    return Promise.resolve(this.answers.get(query) ?? this.fallback);
  }
}

const first = new ScriptedEngine('first-engine');
const second = new ScriptedEngine('second-engine');
let queries: string[] = [];
const fakeLlm: LlmClient = {
  model: 'fake-model',
  complete(request) {
    const reply = request.schemaName === 'group_queries' ? { queries } : { isLead: false, reason: 'Test.' };
    return Promise.resolve({ text: JSON.stringify(reply), inputTokens: 10, outputTokens: 5 });
  },
};

let hub: TestHub;
let systemPool: pg.Pool;
/** The finder's clock: a day apart per run, so each run also takes in account feeds. */
let clock = Date.now();

const finder = () => hub.app.get(GroupFinder);
const run = () => {
  clock += 86_400_000 + 60_000;
  return finder().tick(clock);
};

/** A live industry nobody searched yet: the one the next run searches. */
async function dueIndustry(tag: string): Promise<string> {
  const id = await newIndustry(systemPool, `Finder ${tag} ${randomUUID().slice(0, 4)}`);
  await newWorkspace(hub, systemPool, `finder-${randomUUID().slice(0, 8)}`, id);
  return id;
}

async function candidates(where: string, params: unknown[]) {
  const { rows } = await systemPool.query<{ group_key: string; state: string; found_by: string; found_industry_id: string | null }>(
    `select group_key, state, found_by, found_industry_id from group_candidates where ${where} order by group_key`,
    params,
  );
  return rows;
}

async function searches(industryId: string) {
  const { rows } = await systemPool.query<{ query: string; engine: string; ok: boolean; error_code: string | null; result_count: number }>(
    'select query, engine, ok, error_code, result_count from group_searches where industry_id = $1 order by searched_at, id',
    [industryId],
  );
  return rows;
}

async function lastSearched(industryId: string): Promise<Date | null> {
  const { rows } = await systemPool.query<{ last_searched_at: Date | null }>(
    'select last_searched_at from group_discovery_industries where industry_id = $1',
    [industryId],
  );
  return rows[0]?.last_searched_at ?? null;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({
    env: { HUB_POOL: 'on', HUB_GROUP_DISCOVERY: 'on' },
    llm: { hubModels: everyTask(fakeLlm) },
    discovery: { engines: [first, second], pause: () => Promise.resolve() },
  });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

beforeEach(async () => {
  // Every industry so far counts as just searched, and no engine as blocked: only the test's industry is due.
  await systemPool.query(
    `insert into group_discovery_industries (industry_id, last_searched_at, requested_at)
     select id, now(), null from industries
     on conflict (industry_id) do update set last_searched_at = now(), requested_at = null`,
  );
  await systemPool.query('delete from group_searches');
  for (const engine of [first, second]) {
    engine.answers.clear();
    engine.asked.length = 0;
    engine.fallback = { ok: true, keys: [] };
  }
  queries = [];
  vi.restoreAllMocks();
});

describe('a search run', () => {
  it('stores each group it finds once, records every query and repeats none within 30 days', async () => {
    const industryId = await dueIndustry('run');
    const tag = randomUUID().slice(0, 6);
    queries = [`hỏi thợ ${tag}`, `review dịch vụ ${tag}`];
    first.answers.set(queries[0]!, { ok: true, keys: [`found-a-${tag}`, `found-b-${tag}`] });
    first.answers.set(queries[1]!, { ok: true, keys: [`found-b-${tag}`] });

    const summary = await run();
    expect(summary).toMatchObject({ industryId, queries: 2, added: 2, blocked: false });
    expect(await candidates('group_key like $1', [`found-%-${tag}`])).toEqual([
      { group_key: `found-a-${tag}`, state: 'new', found_by: 'search', found_industry_id: industryId },
      { group_key: `found-b-${tag}`, state: 'new', found_by: 'search', found_industry_id: industryId },
    ]);
    expect(await searches(industryId)).toEqual([
      { query: queries[0], engine: 'first-engine', ok: true, error_code: null, result_count: 2 },
      { query: queries[1], engine: 'first-engine', ok: true, error_code: null, result_count: 1 },
    ]);
    expect(second.asked).toEqual([]);
    expect(await lastSearched(industryId)).not.toBeNull();

    // Asked again for the same industry: the model's queries were all sent this month.
    await systemPool.query('update group_discovery_industries set requested_at = now() where industry_id = $1', [industryId]);
    first.asked.length = 0;
    await run();
    expect(first.asked).toEqual([]);
    expect(await searches(industryId)).toHaveLength(2);
  });

  it('sends a query to the second engine when the first refuses', async () => {
    const industryId = await dueIndustry('fallback');
    const tag = randomUUID().slice(0, 6);
    queries = [`cần tìm ${tag}`, `nhờ tư vấn ${tag}`];
    first.fallback = { ok: false, code: 'RATE_LIMITED', message: 'challenge page' };
    second.answers.set(queries[0]!, { ok: true, keys: [`second-${tag}`] });

    const summary = await run();
    expect(summary).toMatchObject({ queries: 2, added: 1, blocked: false });
    // The refusing engine is asked once, then left out for the rest of the run.
    expect(first.asked).toEqual([queries[0]]);
    expect(second.asked).toEqual(queries);
    expect((await searches(industryId)).map((s) => [s.engine, s.ok, s.error_code])).toEqual([
      ['first-engine', false, 'RATE_LIMITED'],
      ['second-engine', true, null],
      ['second-engine', true, null],
    ]);
    expect(await candidates('group_key = $1', [`second-${tag}`])).toHaveLength(1);
  });

  it('stops when every engine refuses, keeps what it found, sends one notice and searches again later', async () => {
    const industryId = await dueIndustry('blocked');
    const tag = randomUUID().slice(0, 6);
    queries = [`một ${tag}`, `hai ${tag}`, `ba ${tag}`];
    first.answers.set(queries[0]!, { ok: true, keys: [`kept-${tag}`] });
    first.answers.set(queries[1]!, { ok: false, code: 'RATE_LIMITED', message: 'HTTP 202' });
    second.fallback = { ok: false, code: 'RATE_LIMITED', message: 'captcha' };
    const send = vi.spyOn(hub.app.get(GroupNotices), 'send');

    const summary = await run();
    expect(summary).toMatchObject({ industryId, queries: 1, blocked: true });
    expect(await candidates('group_key = $1', [`kept-${tag}`])).toHaveLength(1);
    expect(first.asked).toEqual(queries.slice(0, 2));
    expect(second.asked).toEqual([queries[1]]);
    expect(await lastSearched(industryId)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toContain('chặn');

    // The next run, the same day: no engine is asked and no second notice is sent.
    first.asked.length = 0;
    second.asked.length = 0;
    clock += 60 * 60_000;
    expect(await finder().tick(clock)).toMatchObject({ blocked: true, queries: 0 });
    expect([...first.asked, ...second.asked]).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('leaves an engine whose results ignore the site restriction for the next one, without blocking it', async () => {
    const industryId = await dueIndustry('off-target');
    queries = [`lạc đề ${randomUUID().slice(0, 6)}`];
    first.fallback = { ok: false, code: 'NOT_FOUND', message: 'no result on facebook.com' };

    await run();
    expect((await searches(industryId)).map((s) => [s.engine, s.error_code])).toEqual([
      ['first-engine', 'NOT_FOUND'],
      ['second-engine', null],
    ]);
    expect(await lastSearched(industryId)).not.toBeNull();
  });
});

describe('priority industries no workspace picked', () => {
  // Same day: the clock stays, so the account-feed window of later tests does not move.
  const searchRun = () => finder().tick(clock);

  /** A priority industry nobody searched yet and no workspace uses. */
  async function warmIndustry(tag: string): Promise<string> {
    const id = await newIndustry(systemPool, `Finder warm ${tag} ${randomUUID().slice(0, 4)}`);
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query('update industries set priority = false where id = any($1)', [[id]]); });
    await systemPool.query('update industries set priority = true where id = $1', [id]);
    return id;
  }

  it('are searched after the live industries that are due', async () => {
    const warm = await warmIndustry('after');
    const live = await dueIndustry('before-warm');
    queries = [`thứ tự ${randomUUID().slice(0, 6)}`];
    expect(await searchRun()).toMatchObject({ industryId: live });
    expect(await searchRun()).toMatchObject({ industryId: warm });
  });

  it('search within their own share of the week, and wait once it is spent', async () => {
    const warm = await warmIndustry('share');
    const tag = randomUUID().slice(0, 6);
    queries = Array.from({ length: 5 }, (_, i) => `ấm ${i} ${tag}`);
    // All but two requests of the share are spent on another warm industry.
    const other = await warmIndustry('spent');
    await systemPool.query('insert into group_discovery_industries (industry_id, last_searched_at) values ($1, now())', [other]);
    await systemPool.query(
      `insert into group_searches (industry_id, query, engine, ok, result_count) select $1, 'cũ ' || g || ' ${tag}', 'first-engine', true, 0 from generate_series(1, $2::int) g`,
      [other, SEARCH_WARMUP_PER_WEEK - 2],
    );
    expect(await searchRun()).toMatchObject({ industryId: warm, queries: 2 });
    expect(first.asked).toEqual(queries.slice(0, 2));

    // The share is spent: a due warm industry waits, a due live one is still searched.
    const next = await warmIndustry('waits');
    expect(await searchRun()).toMatchObject({ industryId: null, queries: 0 });
    const live = await dueIndustry('while-warm-waits');
    expect(await searchRun()).toMatchObject({ industryId: live });
    expect(await lastSearched(next)).toBeNull();
  });
});

describe('a run started now', () => {
  it('searches the industry though it is not due and the week is spent, and refuses while a run is in flight', async () => {
    const industryId = await dueIndustry('now');
    await systemPool.query('update group_discovery_industries set last_searched_at = now() where industry_id = $1', [industryId]);
    const tag = randomUUID().slice(0, 6);
    // The weekly budget is used up by older searches.
    await systemPool.query(
      `insert into group_searches (industry_id, query, engine, ok, result_count) select $1, 'cũ ' || g || ' ${tag}', 'first-engine', true, 0 from generate_series(1, 120) g`,
      [industryId],
    );
    queries = [`ngay ${tag}`];
    first.answers.set(queries[0]!, { ok: true, keys: [`now-${tag}`] });
    expect(await run()).toMatchObject({ industryId: null, queries: 0 });

    expect(await finder().unavailable()).toBeNull();
    expect(await finder().runNow(industryId)).toBe(true);
    expect(await finder().unavailable()).toBe('busy');
    expect(await finder().runNow(industryId)).toBe(false);
    await finder().idle();
    expect(first.asked).toEqual(queries);
    expect(await candidates('group_key = $1', [`now-${tag}`])).toHaveLength(1);
  });

  it('starts nothing for an industry the finder does not search', async () => {
    const unused = await newIndustry(systemPool, `Finder unused ${randomUUID().slice(0, 4)}`);
    expect(await finder().runNow(unused)).toBe(false);
    expect(await finder().runNow(randomUUID())).toBe(false);
  });

  it('says every engine is blocking', async () => {
    const industryId = await dueIndustry('now-blocked');
    for (const engine of ['first-engine', 'second-engine']) {
      await systemPool.query(`insert into group_searches (industry_id, query, engine, ok, result_count, error_code) values ($1, $2, $3, false, 0, 'RATE_LIMITED')`, [
        industryId,
        `chặn ${engine}`,
        engine,
      ]);
    }
    expect(await finder().unavailable()).toBe('blocked');
    expect(await finder().runNow(industryId)).toBe(false);
  });
});

describe('groups seen in account feeds', () => {
  it('become feed candidates by key alone', async () => {
    const tag = randomUUID().slice(0, 8);
    const workspaceId = await newWorkspace(hub, systemPool, `finder-feed-${tag}`, null);
    const {
      rows: [source],
    } = await systemPool.query<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes) values ($1, 'facebook', 'feed', '{}', 'account', 60) returning id`,
      [workspaceId],
    );
    const {
      rows: [item],
    } = await systemPool.query<{ id: string }>(
      `insert into items (workspace_id, channel, native_id, url, text) values ($1, 'facebook', $2, $3, 'Cần tìm thợ sửa nhà riêng') returning id`,
      [workspaceId, randomUUID(), `https://www.facebook.com/groups/Feed-${tag}/posts/1/`],
    );
    await systemPool.query('insert into item_sources (workspace_id, item_id, source_id) values ($1, $2, $3)', [workspaceId, item!.id, source!.id]);

    const summary = await run();
    expect(summary?.feedKeys).toBeGreaterThanOrEqual(1);
    expect(await candidates('group_key = $1', [`feed-${tag}`])).toEqual([
      { group_key: `feed-${tag}`, state: 'new', found_by: 'feed', found_industry_id: null },
    ]);
    // Nothing of the workspace or its post crosses over: the row has no column for them.
    const { rows } = await systemPool.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'group_candidates'`,
    );
    const columns = rows.map((r) => r.column_name);
    expect(columns).not.toContain('workspace_id');
    expect(columns.some((c) => /text|url|item/.test(c))).toBe(false);
  });
});
