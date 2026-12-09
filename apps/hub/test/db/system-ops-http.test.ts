import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Browser, createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';
import { seedWorkspace } from './helpers.ts';
import { addToCatalog, groupKey, newFeed, newIndustry, poolPost } from './pool-helpers.ts';

/** Both hubs share the database and the auth secret, so a session of one is valid on the other. */
const secret = randomBytes(32).toString('hex');
const tag = randomUUID().slice(0, 8);

let plain: TestHub;
let admins: TestHub;
let admin: SignedUp;
let user: SignedUp;
let systemPool: pg.Pool;

/** The same signed-in browser, pointed at another hub. */
function on(hub: TestHub, from: SignedUp): Browser {
  const browser = new Browser(hub);
  (browser as unknown as { cookies: Map<string, string> }).cookies = (from.browser as unknown as { cookies: Map<string, string> }).cookies;
  return browser;
}

const asAdmin = () => on(admins, admin);

/** An approved industry a workspace uses: the finder searches it. */
async function liveIndustry(): Promise<string> {
  const industryId = await newIndustry(systemPool, `Ops discovery ${randomUUID().slice(0, 8)}`);
  const workspaceId = randomUUID();
  await seedWorkspace(systemPool, workspaceId, 'GroupOps');
  await systemPool.query(
    `insert into lead_settings (workspace_id, industry_id, keywords, min_score, stale_after_hours, service_profile)
     values ($1, $2, '{}', 0.5, 72, '{"services":[],"tone":"","notes":""}')`,
    [workspaceId, industryId],
  );
  return industryId;
}

async function candidate(key: string, industryId: string, state: string, createdAt: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into group_candidates (channel, group_key, title, found_by, found_industry_id, state, probe_count, created_at)
     values ('facebook', $1, $1, 'search', $2, $3, 1, $4) returning id`,
    [key, industryId, state, createdAt],
  );
  return rows[0]!.id;
}

async function auditCount(action: string, reason?: string): Promise<number> {
  const { rows } = await systemPool.query<{ n: number }>(
    `select count(*)::int as n from audit_log where actor_id = $1 and action = $2 and ($3::text is null or metadata->>'reason' = $3)`,
    [`web:${admin.userId}`, action, reason ?? null],
  );
  return rows[0]!.n;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  plain = await startTestHub({ env: { BETTER_AUTH_SECRET: secret } });
  admin = await signUp(plain, 'opsadmin');
  user = await signUp(plain, 'opsuser');
  admins = await startTestHub({ env: { BETTER_AUTH_SECRET: secret, HUB_SYSTEM_ADMINS: admin.userId } });
});

afterAll(async () => {
  await admins?.close();
  await plain?.close();
  await systemPool?.end();
});

describe('back office group discovery', () => {
  let industry: string;
  let other: string;
  const key = (name: string) => `ops-${name}-${tag}`;

  beforeAll(async () => {
    industry = await liveIndustry();
    other = await liveIndustry();
    const probed = await candidate(key('probed'), industry, 'probed', '2026-01-03T00:00:00Z');
    await candidate(key('unreadable'), industry, 'unreadable', '2026-01-02T00:00:00Z');
    await candidate(key('other'), other, 'new', '2026-01-01T00:00:00Z');
    await systemPool.query(
      `insert into group_candidate_scores (candidate_id, industry_id, kind, sample_size, buyer_posts, verdict, reason, scored_at) values
         ($1, $2, 'probe', 20, 2, 'rejected', '2/20 buyer posts', now() - interval '1 hour'),
         ($1, $2, 'probe', 20, 4, 'admitted', '4/20 buyer posts', now()),
         ($1, $3, 'probe', 20, 1, 'rejected', '1/20 buyer posts', now())`,
      [probed, industry, other],
    );
    await systemPool.query(
      `insert into group_searches (industry_id, query, engine, ok, result_count, searched_at) values
         ($1, 'hỏi thợ ops', 'some-engine', true, 3, now()),
         ($1, 'cũ quá', 'some-engine', true, 1, now() - interval '30 days'),
         ($2, 'ngành khác', 'some-engine', false, 0, now())`,
      [industry, other],
    );
  });

  it('pages the candidates of an industry, newest first, with the latest score per industry', async () => {
    const page = await asAdmin().getJson<{ items: { key: string; state: string; scores: { industryId: string; verdict: string; buyerPosts: number }[] }[]; total: number }>(
      `/api/system/group-discovery?industryId=${industry}`,
    );
    // `other` was scored for `industry`'s probed group, so only the probed group carries its scores; the other industry's group is not listed.
    expect(page.items.map((c) => c.key)).toEqual([key('probed'), key('unreadable')]);
    expect(page.total).toBe(2);
    expect(page.items[0]!.scores.map((s) => [s.industryId, s.verdict, s.buyerPosts]).sort()).toEqual(
      [
        [industry, 'admitted', 4],
        [other, 'rejected', 1],
      ].sort(),
    );
    const second = await asAdmin().getJson<{ items: { key: string }[]; total: number }>(`/api/system/group-discovery?industryId=${industry}&perPage=1&page=2`);
    expect(second).toMatchObject({ items: [{ key: key('unreadable') }], total: 2 });
    const past = await asAdmin().getJson<{ items: unknown[]; total: number }>(`/api/system/group-discovery?industryId=${industry}&page=9`);
    expect(past).toMatchObject({ items: [], total: 2 });
  });

  it('filters the candidates by state and lists a group scored for an industry it was not found for', async () => {
    const unreadable = await asAdmin().getJson<{ items: { key: string }[] }>(`/api/system/group-discovery?industryId=${industry}&state=unreadable`);
    expect(unreadable.items.map((c) => c.key)).toEqual([key('unreadable')]);
    const byOther = await asAdmin().getJson<{ items: { key: string }[] }>(`/api/system/group-discovery?industryId=${other}`);
    expect(byOther.items.map((c) => c.key)).toEqual([key('probed'), key('other')]);
    expect((await asAdmin().request(`/api/system/group-discovery?state=bogus`)).status).toBe(400);
  });

  it('lists the searches of the last 7 days with the industry name', async () => {
    const list = await asAdmin().getJson<{ days: number; items: { query: string; industryId: string; industry: string }[] }>(
      `/api/system/group-discovery/searches?industryId=${industry}`,
    );
    expect(list.days).toBe(7);
    expect(list.items).toEqual([expect.objectContaining({ query: 'hỏi thợ ops', industryId: industry, industry: expect.stringContaining('Ops discovery') })]);
  });

  it('audits none of the reads', async () => {
    const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from audit_log where actor_id = $1`, [`web:${admin.userId}`]);
    await asAdmin().getJson('/api/system/group-discovery');
    await asAdmin().getJson('/api/system/group-discovery/searches');
    const after = await systemPool.query<{ n: number }>(`select count(*)::int as n from audit_log where actor_id = $1`, [`web:${admin.userId}`]);
    expect(after.rows[0]!.n).toBe(rows[0]!.n);
  });

  it('asks for a search on the next run, audited with the reason', async () => {
    const res = await asAdmin().request('/api/system/group-discovery/requests', {
      method: 'POST',
      json: { industryId: industry, reason: 'new industry rollout' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ industryId: industry, industry: expect.stringContaining('Ops discovery'), requestedAt: expect.any(String) });
    const { rows } = await systemPool.query('select requested_at from group_discovery_industries where industry_id = $1', [industry]);
    expect(rows[0]?.requested_at).toBeInstanceOf(Date);
    expect(await auditCount('system.write', 'request a group discovery search: new industry rollout')).toBe(1);
  });

  it('refuses an industry the finder would not search', async () => {
    const unused = await newIndustry(systemPool, `Ops unused ${tag}`);
    const refused = await asAdmin().request('/api/system/group-discovery/requests', {
      method: 'POST',
      json: { industryId: unused, reason: 'try it' },
    });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string; message: string } }).error).toEqual({
      code: 'CONFLICT',
      message: `no workspace uses industry ${unused} and it is not priority, so it is not searched`,
    });
    const missing = await asAdmin().request('/api/system/group-discovery/requests', {
      method: 'POST',
      json: { industryId: randomUUID(), reason: 'try it' },
    });
    expect(missing.status).toBe(404);
  });

  it('lists how many workspaces are on each industry, the ones the finder searches', async () => {
    const unused = await newIndustry(systemPool, `Ops nobody ${tag}`);
    const page = await asAdmin().getJson<{ items: { id: string; workspaces: number }[] }>(`/api/system/industries?status=approved&perPage=100&q=${encodeURIComponent('Ops ')}`);
    expect(page.items.find((i) => i.id === industry)?.workspaces).toBe(1);
    expect(page.items.find((i) => i.id === unused)?.workspaces).toBe(0);
  });

  it('lists the coverage of each industry: enabled sources by kind, groups, pool posts and buyers of 7 days, last search', async () => {
    const covered = await newIndustry(systemPool, `Ops coverage ${tag}`);
    const bare = await newIndustry(systemPool, `Ops bare ${tag}`);
    const group = `cover-${tag}`;
    await addToCatalog(systemPool, covered, groupKey(group));
    await addToCatalog(systemPool, covered, groupKey(`cover-two-${tag}`));
    await addToCatalog(systemPool, covered, { channel: 'threads', action: 'search', params: { q: `cover ${tag}`, type: 'recent' } });
    const off = await addToCatalog(systemPool, covered, groupKey(`cover-off-${tag}`));
    await systemPool.query('update industry_sources set enabled = false where id = $1', [off]);
    const feed = await newFeed(systemPool, group);
    await poolPost(systemPool, feed, covered, { text: 'Cần thợ', ageDays: 1, match: true });
    await poolPost(systemPool, feed, covered, { text: 'Bán đồ', ageDays: 1, match: false });
    const old = await poolPost(systemPool, feed, covered, { text: 'Cũ rồi', ageDays: 20, match: true });
    await systemPool.query(`update pool_items set first_seen_at = now() - interval '20 days' where native_id = $1`, [old]);
    await systemPool.query(`update pool_item_feeds set first_seen_at = now() - interval '20 days' where pool_item_id = (select id from pool_items where native_id = $1)`, [old]);
    await systemPool.query(`insert into group_discovery_industries (industry_id, last_searched_at) values ($1, '2026-12-01T00:00:00Z')`, [covered]);

    const page = await asAdmin().getJson<{ items: { id: string; coverage: unknown }[] }>(`/api/system/industries?perPage=100&q=${encodeURIComponent(tag)}`);
    expect(page.items.find((i) => i.id === covered)?.coverage).toEqual({
      sources: { 'facebook.group': 2, 'threads.search': 1 },
      groups: 2,
      posts7d: 2,
      labelled7d: 2,
      buyers7d: 1,
      lastSearchedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(page.items.find((i) => i.id === bare)?.coverage).toEqual({ sources: {}, groups: 0, posts7d: 0, labelled7d: 0, buyers7d: 0, lastSearchedAt: null });
  });

  it('refuses to run a search now on a hub without the finder, before auditing anything', async () => {
    const res = await asAdmin().request('/api/system/group-discovery/runs', {
      method: 'POST',
      json: { industryId: industry, reason: 'run it now' },
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string; message: string } }).error).toEqual({ code: 'CONFLICT', message: 'group discovery is off on this hub' });
    expect(await auditCount('system.write', 'run a group discovery search now: run it now')).toBe(0);
  });

  it('answers 404 to a user outside the list and to a signed-out visitor', async () => {
    for (const route of ['/api/system/group-discovery', '/api/system/group-discovery/searches']) {
      expect((await on(admins, user).request(route)).status, route).toBe(404);
      expect((await new Browser(admins).request(route)).status, route).toBe(404);
    }
    for (const route of ['/api/system/group-discovery/requests', '/api/system/group-discovery/runs']) {
      const res = await on(admins, user).request(route, {
        method: 'POST',
        json: { industryId: industry, reason: 'try it' },
      });
      expect(res.status, route).toBe(404);
    }
  });
});

type Health = {
  sources: {
    total: number;
    enabled: number;
    failing: number;
    lastReadAt: string | null;
    failingList: { id: string; params: Record<string, string>; failCount: number; lastErrorCode: string | null }[];
  };
  pool: { subscribed: boolean; lastDeliveredAt: string | null; optOuts: number };
  agents: { hostname: string; version: string; online: boolean; lastSeenAt: string | null; writes: boolean; runningJobs: number }[];
  accounts: { handle: string; agentHostname: string | null; lockedUntil: string | null; strikes: number; lastErrorCode: string | null; runsToday: number; dailyRunCap: number }[];
  last7Days: { newItems: number; leads: number; hotLeads: number; lastItemAt: string | null; lastLeadAt: string | null };
};

describe('back office workspace health', () => {
  let ws: string;
  let otherWs: string;
  let failingSource: string;

  async function addSource(workspaceId: string, group: string, extra: { enabled?: boolean; failCount?: number } = {}): Promise<string> {
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes, enabled, fail_count)
       values ($1, 'facebook', 'group', $2, 'public', 60, $3, $4) returning id`,
      [workspaceId, { group }, extra.enabled ?? true, extra.failCount ?? 0],
    );
    return rows[0]!.id;
  }

  async function addRun(workspaceId: string, sourceId: string, ago: string, errorCode: string | null): Promise<void> {
    await systemPool.query(
      `insert into runs (workspace_id, source_id, started_at, finished_at, error_code) values ($1, $2, now() - $3::interval, now() - $3::interval, $4)`,
      [workspaceId, sourceId, ago, errorCode],
    );
  }

  async function addItem(workspaceId: string, ago: string, lead?: number): Promise<void> {
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into items (workspace_id, channel, native_id, url, text, first_seen_at) values ($1, 'facebook', $2, 'https://example.test/p', 'post', now() - $3::interval) returning id`,
      [workspaceId, randomUUID(), ago],
    );
    if (lead === undefined) return;
    await systemPool.query(`insert into leads (workspace_id, item_id, status, score, detected_at) values ($1, $2, 'detected', $3, now() - $4::interval)`, [
      workspaceId,
      rows[0]!.id,
      lead,
      ago,
    ]);
  }

  async function addAgent(workspaceId: string, hostname: string, online: boolean): Promise<string> {
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into agents (workspace_id, owner_user_id, hostname, os, version, secret_hash, online, last_seen_at, writes)
       values ($1, $2, $3, 'darwin', '0.1.3', 'x', $4, now() - interval '2 hours', $4) returning id`,
      [workspaceId, admin.userId, hostname, online],
    );
    const agentId = rows[0]!.id;
    await systemPool.query(`insert into agent_profiles (workspace_id, agent_id, name) values ($1, $2, 'Default')`, [workspaceId, agentId]);
    return agentId;
  }

  beforeAll(async () => {
    ws = await createWorkspace(admin.browser, `Health ${tag}`);
    // A legacy zone alias, as macOS browsers report it: Intl knows it, Postgres without legacy tzdata does not.
    await systemPool.query(
      `insert into workspace_settings (workspace_id, timezone) values ($1, 'Asia/Saigon') on conflict (workspace_id) do update set timezone = excluded.timezone`,
      [ws],
    );
    otherWs = await createWorkspace(admin.browser, `Elsewhere ${tag}`);

    failingSource = await addSource(ws, `fail${tag}`, { failCount: 3 });
    const healthy = await addSource(ws, `ok${tag}`);
    await addSource(ws, `off${tag}`, { enabled: false, failCount: 9 });
    await addRun(ws, failingSource, '3 hours', 'TIMEOUT');
    await addRun(ws, failingSource, '1 hour', 'CHECKPOINT');
    await addRun(ws, healthy, '10 minutes', null);
    await addItem(ws, '1 day', 0.9);
    await addItem(ws, '2 days', 0.3);
    await addItem(ws, '3 days');
    await addItem(ws, '10 days', 0.95);

    const offline = await addAgent(ws, `mac-${tag}`, false);
    await addAgent(ws, `pc-${tag}`, true);
    await systemPool.query(
      `insert into agent_jobs (workspace_id, kind, input, state, agent_id, profile) values ($1, 'read.feed', '{}', 'started', $2, 'Default'), ($1, 'read.feed', '{}', 'succeeded', $2, 'Default')`,
      [ws, offline],
    );
    const { rows } = await systemPool.query<{ id: string }>(
      `insert into social_accounts (workspace_id, platform, handle, agent_id, profile, daily_run_cap) values ($1, 'facebook', 'shop.owner', $2, 'Default', 40) returning id`,
      [ws, offline],
    );
    await systemPool.query(
      `insert into account_health (social_account_id, workspace_id, locked_until, strikes, last_error_code, last_error_at, runs_today, runs_day)
       values ($1, $2, now() + interval '5 hours', 2, 'CHECKPOINT', now(), 7, (now() at time zone 'Asia/Ho_Chi_Minh')::date)`,
      [rows[0]!.id, ws],
    );
    await systemPool.query(`insert into social_accounts (workspace_id, platform, handle) values ($1, 'threads', 'idle.one')`, [ws]);

    await systemPool.query(`insert into pool_subscriptions (workspace_id, rev, last_delivered_at) values ($1, 0, now())`, [ws]);
    await systemPool.query(`insert into pool_feed_optouts (workspace_id, channel, action, params) values ($1, 'facebook', 'group', $2)`, [ws, { group: `optout${tag}` }]);
    await systemPool.query(`insert into pool_feed_optouts (workspace_id, channel, action, params) values ($1, 'facebook', 'group', $2)`, [otherWs, { group: `leak${tag}` }]);

    // Another workspace's rows must not reach this one's health.
    const leak = await addSource(otherWs, `leak${tag}`, { failCount: 5 });
    await addRun(otherWs, leak, '1 minute', 'LEAK');
    await addItem(otherWs, '1 hour', 0.99);
    await addAgent(otherWs, `leak-${tag}`, true);
  });

  it('shows the failing sources with their parameters and latest error, the agents, the accounts and the last 7 days', async () => {
    const { health } = await asAdmin().getJson<{ health: Health }>(`/api/system/workspaces/${ws}`);
    expect(health.sources).toMatchObject({ total: 3, enabled: 2, failing: 1 });
    expect(Date.now() - Date.parse(health.sources.lastReadAt!)).toBeLessThan(15 * 60_000);
    expect(health.sources.failingList).toEqual([
      expect.objectContaining({ id: failingSource, params: { group: `fail${tag}` }, failCount: 3, lastErrorCode: 'CHECKPOINT' }),
    ]);

    expect(health.pool).toEqual({ subscribed: true, lastDeliveredAt: expect.any(String), optOuts: 1 });

    expect(health.agents.map((a) => [a.hostname, a.online, a.runningJobs])).toEqual([
      [`mac-${tag}`, false, 1],
      [`pc-${tag}`, true, 0],
    ]);
    expect(health.agents[0]).toMatchObject({ version: '0.1.3', writes: false, lastSeenAt: expect.any(String) });

    expect(health.accounts).toEqual([
      expect.objectContaining({ handle: 'shop.owner', agentHostname: `mac-${tag}`, lockedUntil: expect.any(String), strikes: 2, lastErrorCode: 'CHECKPOINT', runsToday: 7, dailyRunCap: 40 }),
      expect.objectContaining({ handle: 'idle.one', agentHostname: null, lockedUntil: null, strikes: 0, runsToday: 0 }),
    ]);

    expect(health.last7Days).toMatchObject({ newItems: 3, leads: 2, hotLeads: 1 });
    expect(Date.parse(health.last7Days.lastItemAt!)).toBeGreaterThan(Date.now() - 2 * 86_400_000);
    expect(health.last7Days.lastLeadAt).not.toBeNull();
    expect(JSON.stringify(health)).not.toContain('LEAK');
    expect(JSON.stringify(health)).not.toContain(`leak-${tag}`);
  });

  it('counts no reads of an earlier day and shows no lock that has ended', async () => {
    await systemPool.query(`update account_health set runs_day = runs_day - 1, locked_until = now() - interval '1 minute' where workspace_id = $1`, [ws]);
    const { health } = await asAdmin().getJson<{ health: Health }>(`/api/system/workspaces/${ws}`);
    expect(health.accounts[0]).toMatchObject({ handle: 'shop.owner', runsToday: 0, lockedUntil: null, strikes: 2 });
  });

  it('answers zeros and empty lists for a workspace with nothing, auditing the read once', async () => {
    const empty = randomUUID();
    await seedWorkspace(systemPool, empty, `Empty ${tag}`);
    const before = await auditCount('workspace.viewed');
    const { health } = await asAdmin().getJson<{ health: Health }>(`/api/system/workspaces/${empty}`);
    expect(health).toEqual({
      sources: { total: 0, enabled: 0, failing: 0, lastReadAt: null, failingList: [] },
      pool: { subscribed: false, lastDeliveredAt: null, optOuts: 0 },
      agents: [],
      accounts: [],
      last7Days: { newItems: 0, leads: 0, hotLeads: 0, lastItemAt: null, lastLeadAt: null },
    });
    expect(await auditCount('workspace.viewed')).toBe(before + 1);
  });
});
