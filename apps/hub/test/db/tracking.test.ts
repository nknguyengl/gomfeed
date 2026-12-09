import { randomUUID } from 'node:crypto';
import {
  EnrollResponse,
  HUB_EVENTS_CHANNEL,
  PollResponse,
  type EnrollmentCreated,
  type Job,
  type JobKind,
  type MarkRepliesSeenResult,
  type ReplyPage,
  type ReplyRow,
  type UnseenReplies,
} from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { ChatChannel, Delivery } from '../../src/modules/approval/adapters/chat/chat-transport.ts';
import { ReplyOutbox } from '../../src/modules/approval/adapters/chat/reply-outbox.ts';
import { renderNotice, renderPlan, type RenderedCard } from '../../src/modules/approval/adapters/telegram/card-render.ts';
import { SocialAccounts } from '../../src/modules/accounts/index.ts';
import { COLLECT_RESERVE_PERCENT } from '../../src/modules/tracking/app/reply-tracker.ts';
import { ReplyTracker } from '../../src/modules/tracking/index.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { expectSqlState } from './helpers.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

const AGENT_VERSION = '0.2.0';
const PROFILE = 'Default';
const HOUR_S = 3600;
const REPLY_KINDS: JobKind[] = ['read.feed', 'write.comment', 'verify.comment', 'read.replies'];

let hub: TestHub;
/** Superuser: seeds comments and moves clocks without going through RLS. */
let su: pg.Pool;
/** hub_app, for the RLS checks. */
let appPool: pg.Pool;
let tenantDb: TenantDb;
let tracker: ReplyTracker;

interface Workspace {
  id: string;
  owner: SignedUp & { memberId: string };
}

interface TestAgent {
  agentId: string;
  secret: string;
  /** Sent with every poll; null: an agent older than reply tracking (sends none). */
  kinds: JobKind[] | null;
}

interface Comment {
  id: string;
  leadId: string;
  postUrl: string;
  postedAt: Date;
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  const id = await createWorkspace(owner.browser, label);
  const { rows } = await su.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [id, owner.userId]);
  return { id, owner: { ...owner, memberId: rows[0]!.id } };
}

const call = (ws: Workspace, method: string, pathname: string, json?: unknown) => ws.owner.browser.request(`/api/w/${ws.id}${pathname}`, { method, json });

async function agentCall(agent: TestAgent, pathname: string, json: unknown): Promise<Response> {
  return fetch(new URL(pathname, hub.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.agentId}:${agent.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
}

async function poll(agent: TestAgent): Promise<Job | null> {
  const body = { version: AGENT_VERSION, waitMs: 100, ...(agent.kinds ? { kinds: agent.kinds } : {}) };
  const res = await agentCall(agent, '/agent/v1/poll', body);
  if (res.status !== 200) throw new Error(`poll → ${res.status}: ${await res.text()}`);
  return PollResponse.parse(await res.json()).job;
}

async function enrollAgent(ws: Workspace, kinds: JobKind[] | null = REPLY_KINDS): Promise<TestAgent> {
  const created = await ws.owner.browser.post(`/api/w/${ws.id}/agents/enrollments`, {});
  if (created.status !== 201) throw new Error(`enrollment → ${created.status}: ${await created.text()}`);
  const { token } = (await created.json()) as EnrollmentCreated;
  const res = await fetch(new URL('/agent/v1/enroll', hub.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, hostname: 'laptop', os: 'linux', version: AGENT_VERSION, profiles: [PROFILE] }),
  });
  if (res.status !== 200) throw new Error(`enroll → ${res.status}: ${await res.text()}`);
  const body = EnrollResponse.parse(await res.json());
  const agent = { agentId: body.agentId, secret: body.deviceSecret, kinds };
  // The first poll reports the kinds (and marks the agent online).
  expect(await poll(agent)).toBeNull();
  return agent;
}

async function createAccount(ws: Workspace, agent: TestAgent, platform = 'facebook'): Promise<string> {
  const res = await call(ws, 'POST', '/accounts', {
    platform,
    handle: `page-${randomUUID().slice(0, 8)}`,
    assignment: { agentId: agent.agentId, profile: PROFILE },
  });
  if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

/** A comment the account posted `agoSeconds` ago under a new post, on a lead held by the owner. */
async function seedComment(
  ws: Workspace,
  accountId: string | null,
  options: { agoSeconds?: number; channel?: string; commentUrl?: string | null; text?: string | null } = {},
): Promise<Comment> {
  const nativeId = randomUUID();
  const channel = options.channel ?? 'facebook';
  const postUrl = `https://www.${channel === 'threads' ? 'threads.net' : `${channel}.com`}/shop/posts/${nativeId}`;
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, $2, $3, $4, 'Lan', 'Cần làm app') returning id`,
    [ws.id, channel, nativeId, postUrl],
  );
  const itemId = items[0]!.id;
  const { rows: leads } = await su.query<{ id: string }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, assignee_member_id, approved_by, approved_at)
     values ($1, $2, 'posted', 0.9, 'Chào bạn', $3, $3, now()) returning id`,
    [ws.id, itemId, ws.owner.memberId],
  );
  const leadId = leads[0]!.id;
  const commentUrl = options.commentUrl === undefined ? `${postUrl}?comment_id=${randomUUID().slice(0, 8)}` : options.commentUrl;
  const text = options.text === undefined ? 'Chào bạn, mình làm được' : options.text;
  const { rows } = await su.query<{ id: string; posted_at: Date }>(
    `insert into posted_comments (workspace_id, lead_id, item_id, job_id, account_id, comment_url, text, posted_at)
     values ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(secs => $8)) returning id, posted_at`,
    [ws.id, leadId, itemId, randomUUID(), accountId, commentUrl, text, options.agoSeconds ?? 2 * HOUR_S],
  );
  return { id: rows[0]!.id, leadId, postUrl, postedAt: rows[0]!.posted_at };
}

interface WatchRow {
  step: number;
  next_check_at: Date | null;
  job_id: string | null;
  missing_seen: number;
  failures: number;
  stopped_reason: string | null;
  comment_deleted_at: Date | null;
}

async function watchOf(commentId: string): Promise<WatchRow | undefined> {
  const { rows } = await su.query<WatchRow>(
    'select step, next_check_at, job_id, missing_seen, failures, stopped_reason, comment_deleted_at from reply_watches where posted_comment_id = $1',
    [commentId],
  );
  return rows[0];
}

const makeDue = (commentId: string) => su.query(`update reply_watches set next_check_at = now() - interval '1 second' where posted_comment_id = $1`, [commentId]);

async function count(table: 'comment_replies' | 'reply_notifications' | 'reply_watches', workspaceId: string): Promise<number> {
  const { rows } = await su.query<{ n: number }>(`select count(*)::int as n from ${table} where workspace_id = $1`, [workspaceId]);
  return rows[0]!.n;
}

async function jobsOf(accountId: string, kind: JobKind = 'read.replies') {
  const { rows } = await su.query<{ id: string; state: string; error: { code: string } | null }>(
    'select id, state, error from agent_jobs where social_account_id = $1 and kind = $2 order by created_at',
    [accountId, kind],
  );
  return rows;
}

async function runsToday(accountId: string): Promise<number> {
  const { rows } = await su.query<{ runs_today: number }>('select runs_today from account_health where social_account_id = $1', [accountId]);
  return rows[0]?.runs_today ?? 0;
}

const reply = (fields: Partial<ReplyRow> = {}): ReplyRow => ({
  nativeId: null,
  author: 'Minh',
  authorUrl: 'https://www.facebook.com/minh',
  text: 'Bạn inbox mình nhé',
  url: null,
  publishedAt: null,
  ...fields,
});

/** Takes the next job, which must be the reply check of `comment`, and reports `body` for it. */
async function report(agent: TestAgent, comment: Comment, body: Record<string, unknown>): Promise<Job> {
  const job = await poll(agent);
  expect(job).toMatchObject({ kind: 'read.replies' });
  expect((job!.input as { url: string }).url).toBe(comment.postUrl);
  expect((await agentCall(agent, `/agent/v1/jobs/${job!.id}/start`, { leaseToken: job!.leaseToken })).status).toBe(200);
  const res = await agentCall(agent, `/agent/v1/jobs/${job!.id}/result`, { leaseToken: job!.leaseToken, ...body });
  expect(res.status).toBe(200);
  return job!;
}

const ok = (replies: ReplyRow[]) => ({ status: 'succeeded', output: { state: 'ok', complete: true, replies } });

/** Makes the comment's check due, starts it and reports `body`. */
async function check(agent: TestAgent, comment: Comment, body: Record<string, unknown>): Promise<void> {
  await makeDue(comment.id);
  expect((await tracker.tick()).started).toBeGreaterThanOrEqual(1);
  await report(agent, comment, body);
}

/** `reply.new` events of the hub, as LISTEN sees them; `settle` waits for every one sent so far. */
class EventLog {
  private readonly events: { type: string; workspaceId: string }[] = [];
  private readonly markers = new Map<string, () => void>();
  private constructor(private readonly client: pg.Client) {
    client.on('notification', (msg) => {
      const event = JSON.parse(msg.payload ?? '{}') as { type: string; workspaceId: string };
      if (event.type === 'resync' && this.markers.has(event.workspaceId)) this.markers.get(event.workspaceId)!();
      else this.events.push(event);
    });
  }

  static async open(): Promise<EventLog> {
    const client = new pg.Client({ connectionString: inject('superUrl') });
    await client.connect();
    await client.query(`listen ${HUB_EVENTS_CHANNEL}`);
    return new EventLog(client);
  }

  /** Notifications arrive in commit order: once our own marker is in, every earlier one is too. */
  async settle(): Promise<void> {
    const marker = randomUUID();
    const seen = new Promise<void>((resolve) => this.markers.set(marker, resolve));
    await su.query('select pg_notify($1, $2)', [HUB_EVENTS_CHANNEL, JSON.stringify({ type: 'resync', workspaceId: marker })]);
    await seen;
    this.markers.delete(marker);
  }

  replyEvents(workspaceId: string): number {
    return this.events.filter((e) => e.type === 'reply.new' && e.workspaceId === workspaceId).length;
  }

  close(): Promise<void> {
    return this.client.end();
  }
}

let events: EventLog;

beforeAll(async () => {
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  tenantDb = createTenantDb(appPool);
  hub = await startTestHub();
  tracker = hub.app.get(ReplyTracker);
  events = await EventLog.open();
});

afterAll(async () => {
  await events?.close();
  await hub?.close();
  await Promise.all([su?.end(), appPool?.end()]);
});

describe('watches', () => {
  it('are seeded once for each comment of the last 72 hours with a URL and a text, on Facebook or Threads', async () => {
    const ws = await newWorkspace('track-seed');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const fresh = await seedComment(ws, account);
    const threads = await seedComment(ws, account, { channel: 'threads' });
    const noUrl = await seedComment(ws, account, { commentUrl: null });
    const noText = await seedComment(ws, account, { text: '  ' });
    const old = await seedComment(ws, account, { agoSeconds: 73 * HOUR_S });
    const other = await seedComment(ws, account, { channel: 'reddit' });
    const accountless = await seedComment(ws, null);

    await tracker.tick();
    await tracker.tick();
    const fb = await watchOf(fresh.id);
    expect(fb).toMatchObject({ step: 0, missing_seen: 0, failures: 0, stopped_reason: null });
    expect(fb!.next_check_at!.getTime()).toBe(fresh.postedAt.getTime() + HOUR_S * 1000);
    expect(await watchOf(threads.id)).toBeDefined();
    for (const skipped of [noUrl, noText, old, other, accountless]) expect(await watchOf(skipped.id)).toBeUndefined();
    expect(await count('reply_watches', ws.id)).toBe(2);
  });
});

describe('a reply check', () => {
  it('stores each reply once, announces and queues only new ones, and a check reported again adds nothing', async () => {
    const ws = await newWorkspace('track-store');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id) values ($1, $2, 'telegram', '1001'), ($1, $2, 'discord', '2002')`, [
      ws.id,
      ws.owner.memberId,
    ]);
    const comment = await seedComment(ws, account);
    const replies = [
      reply({ nativeId: 'r1', author: 'Minh', text: 'Bạn inbox nhé', url: `${comment.postUrl}?reply_comment_id=r1` }),
      reply({ author: 'Lan Anh', text: 'Giá bao nhiêu?' }),
      // The same reply twice on the page (once under "most relevant"): one row.
      reply({ author: 'lan anh', text: ' Giá  bao nhiêu? ' }),
    ];

    await events.settle();
    const before = events.replyEvents(ws.id);
    expect((await tracker.tick()).started).toBe(1);
    const job = await report(agent, comment, ok(replies));
    expect(job.input).toMatchObject({ platform: 'facebook', text: 'Chào bạn, mình làm được' });
    await events.settle();

    expect(await count('comment_replies', ws.id)).toBe(2);
    expect(await count('reply_notifications', ws.id)).toBe(4);
    expect(events.replyEvents(ws.id) - before).toBe(2);
    expect(await runsToday(account)).toBe(1);
    const watch = await watchOf(comment.id);
    expect(watch).toMatchObject({ step: 1, job_id: null, failures: 0, stopped_reason: null });
    // Checked two hours after posting: the 1 h check is done, the 6 h one is next.
    expect(watch!.next_check_at!.getTime()).toBe(comment.postedAt.getTime() + 6 * HOUR_S * 1000);

    // The next check reads the same page: nothing new, nobody told again.
    await check(agent, comment, ok([...replies].reverse()));
    await events.settle();
    expect(await count('comment_replies', ws.id)).toBe(2);
    expect(await count('reply_notifications', ws.id)).toBe(4);
    expect(events.replyEvents(ws.id) - before).toBe(2);
    expect(await runsToday(account)).toBe(2);

    // A third reply shows up: only it is new.
    await check(agent, comment, ok([...replies, reply({ nativeId: 'r3', text: 'Ok' })]));
    await events.settle();
    expect(await count('comment_replies', ws.id)).toBe(3);
    expect(await count('reply_notifications', ws.id)).toBe(6);
    expect(events.replyEvents(ws.id) - before).toBe(3);
  });

  it('a comment not found twice in a row stops the watch as deleted; found again in between, it goes on', async () => {
    const ws = await newWorkspace('track-missing');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    const missing = { status: 'succeeded', output: { state: 'comment_missing', complete: true, replies: [] } };

    await tracker.tick();
    await report(agent, comment, missing);
    const first = await watchOf(comment.id);
    expect(first).toMatchObject({ step: 0, missing_seen: 1, stopped_reason: null, comment_deleted_at: null });
    expect(first!.next_check_at!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);

    await check(agent, comment, missing);
    expect(await watchOf(comment.id)).toMatchObject({ next_check_at: null, stopped_reason: 'comment_deleted', comment_deleted_at: expect.any(Date) });
    // A stopped watch is never due again.
    expect((await tracker.tick()).started).toBe(0);
  });

  it('a signed-out profile puts the check off without counting it; every other failed code counts', async () => {
    const ws = await newWorkspace('track-signed-out');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    const failed = (code: string) => ({ status: 'failed', error: { code, message: 'not signed in', retryable: false } });

    await tracker.tick();
    await report(agent, comment, failed('NEED_LOGIN'));
    const first = await watchOf(comment.id);
    expect(first).toMatchObject({ step: 0, failures: 0, job_id: null, stopped_reason: null });
    expect(first!.next_check_at!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    await check(agent, comment, failed('FORBIDDEN'));
    expect(await watchOf(comment.id)).toMatchObject({ failures: 0, stopped_reason: null });
    let failures = 0;
    for (const code of ['BAD_INPUT', 'UPSTREAM_BROKEN', 'TIMEOUT']) {
      await check(agent, comment, failed(code));
      expect(await watchOf(comment.id), code).toMatchObject({ failures: ++failures, stopped_reason: null });
    }
  });

  it('a missing post stops the watch only when missed twice in a row, an hour apart', async () => {
    const ws = await newWorkspace('track-post-missing');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    const missing = { status: 'succeeded', output: { state: 'post_missing', complete: false, replies: [] } };

    await tracker.tick();
    await report(agent, comment, missing);
    const first = await watchOf(comment.id);
    expect(first).toMatchObject({ step: 0, missing_seen: 1, stopped_reason: null });
    expect(first!.next_check_at!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);

    await check(agent, comment, missing);
    expect(await watchOf(comment.id)).toMatchObject({ next_check_at: null, stopped_reason: 'post_missing', comment_deleted_at: null });
  });

  it('refuses reply text Postgres cannot store (NUL, half an emoji) as bad input, not a server error', async () => {
    const ws = await newWorkspace('track-bad-text');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    const job = await poll(agent);
    expect((await agentCall(agent, `/agent/v1/jobs/${job!.id}/start`, { leaseToken: job!.leaseToken })).status).toBe(200);
    for (const bad of [{ author: 'Lan\u0000' }, { text: 'Inbox 😀'.slice(0, -1) }]) {
      const res = await agentCall(agent, `/agent/v1/jobs/${job!.id}/result`, { leaseToken: job!.leaseToken, ...ok([reply({ nativeId: 'b1', ...bad })]) });
      expect(res.status, JSON.stringify(bad)).toBe(422);
    }
    expect(await count('comment_replies', ws.id)).toBe(0);
    expect(await watchOf(comment.id)).toMatchObject({ failures: 0, job_id: job!.id });
  });

  it('five failed checks in a row give the watch up; output that does not parse is refused', async () => {
    const ws = await newWorkspace('track-failures');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    const failed = { status: 'failed', error: { code: 'INTERNAL', message: 'the page did not load', retryable: false } };

    await tracker.tick();
    const job = await poll(agent);
    expect((await agentCall(agent, `/agent/v1/jobs/${job!.id}/start`, { leaseToken: job!.leaseToken })).status).toBe(200);
    const bad = await agentCall(agent, `/agent/v1/jobs/${job!.id}/result`, { leaseToken: job!.leaseToken, status: 'succeeded', output: { state: 'ok', replies: 'none' } });
    expect(bad.status).toBe(422);
    expect(await watchOf(comment.id)).toMatchObject({ failures: 0, job_id: job!.id });
    expect((await agentCall(agent, `/agent/v1/jobs/${job!.id}/result`, { leaseToken: job!.leaseToken, ...failed })).status).toBe(200);
    expect(await watchOf(comment.id)).toMatchObject({ failures: 1, step: 0, stopped_reason: null });
    for (let i = 2; i <= 4; i++) {
      await check(agent, comment, failed);
      expect(await watchOf(comment.id)).toMatchObject({ failures: i, stopped_reason: null });
    }
    await check(agent, comment, failed);
    expect(await watchOf(comment.id)).toMatchObject({ failures: 5, next_check_at: null, stopped_reason: 'failed' });
    expect(await count('comment_replies', ws.id)).toBe(0);
  });
});

describe('starting checks', () => {
  it('starts one check per account and tick', async () => {
    const ws = await newWorkspace('track-one-per-account');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const a = await seedComment(ws, account);
    const b = await seedComment(ws, account);
    expect((await tracker.tick()).started).toBe(1);
    const watches = [await watchOf(a.id), await watchOf(b.id)];
    expect(watches.filter((w) => w?.job_id !== null)).toHaveLength(1);
    // The account is busy with that check: the other waits, still due.
    expect((await tracker.tick()).started).toBe(0);
    expect(await jobsOf(account)).toHaveLength(1);
  });

  it('leaves the collector its share of the daily cap and respects locks and active hours', async () => {
    const ws = await newWorkspace('track-guard');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await su.query('update workspace_settings set timezone = $2 where workspace_id = $1', [ws.id, 'Etc/GMT']);
    await su.query('update social_accounts set daily_run_cap = 10 where id = $1', [account]);
    const today = new Date().toISOString().slice(0, 10);
    // Cap 10, 20 % kept for the collector: tracking stops at 8 reads.
    await su.query(`insert into account_health (social_account_id, workspace_id, runs_today, runs_day) values ($1, $2, 8, $3)`, [account, ws.id, today]);
    await tracker.tick();
    expect(await jobsOf(account)).toHaveLength(0);
    expect((await watchOf(comment.id))!.next_check_at!.getTime()).toBeGreaterThan(Date.now());

    await su.query(`update account_health set runs_today = 7, locked_until = now() + interval '2 hours' where social_account_id = $1`, [account]);
    await makeDue(comment.id);
    await tracker.tick();
    expect(await jobsOf(account)).toHaveLength(0);
    const locked = (await watchOf(comment.id))!.next_check_at!.getTime();
    expect(locked).toBeGreaterThan(Date.now() + 110 * 60_000);

    const hour = new Date().getUTCHours();
    await su.query('update account_health set locked_until = null where social_account_id = $1', [account]);
    await su.query('update social_accounts set active_hours_start = $2, active_hours_end = $3 where id = $1', [account, (hour + 2) % 24, (hour + 3) % 24]);
    await makeDue(comment.id);
    await tracker.tick();
    expect(await jobsOf(account)).toHaveLength(0);

    await su.query('update social_accounts set active_hours_start = null, active_hours_end = null where id = $1', [account]);
    await makeDue(comment.id);
    expect((await tracker.tick()).started).toBe(1);
    expect(await jobsOf(account)).toHaveLength(1);
  });

  it('the share kept for the collector leaves the plain read guard as it was, and a cap of 1 leaves tracking nothing', async () => {
    const ws = await newWorkspace('track-reserve');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const tenant = hub.app.get(TenantTx);
    const guard = (reservePercent?: number) =>
      hub.app.get<TenantDb>(TENANT_DB).withTenant(ws.id, (tx) =>
        tenant.run(ws.id, tx, () => hub.app.get(SocialAccounts).readGuard(account, new Date(), reservePercent === undefined ? {} : { reservePercent })),
      );
    const setRuns = (cap: number, runs: number) =>
      Promise.all([
        su.query('update social_accounts set daily_run_cap = $2 where id = $1', [account, cap]),
        su.query(
          `insert into account_health (social_account_id, workspace_id, runs_today, runs_day)
           values ($1, $2, $3, (now() at time zone 'Asia/Ho_Chi_Minh')::date)
           on conflict (social_account_id) do update set runs_today = excluded.runs_today, runs_day = excluded.runs_day`,
          [account, ws.id, runs],
        ),
      ]);

    // Cap 10: the collector (no option) reads up to 10, tracking (20 % kept back) up to 8.
    for (const [runs, plain, tracking] of [
      [7, true, true],
      [8, true, false],
      [9, true, false],
      [10, false, false],
    ] as const) {
      await setRuns(10, runs);
      expect((await guard()).ok, `plain at ${runs}`).toBe(plain);
      expect((await guard(COLLECT_RESERVE_PERCENT)).ok, `tracking at ${runs}`).toBe(tracking);
    }
    expect(await guard(COLLECT_RESERVE_PERCENT)).toMatchObject({ ok: false, code: 'RATE_LIMITED', message: 'The account used its 8 reads of today' });

    // A read queued, leased or started counts as one of today's (it has not finished, so it is not
    // in runs_today yet); a finished one or a write does not.
    await setRuns(10, 7);
    const job = async (kind: string, state: string) =>
      su.query(
        `insert into agent_jobs (workspace_id, kind, input, agent_id, profile, social_account_id, state, lease_until)
         values ($1, $2, '{}'::jsonb, $3, $4, $5, $6, case when $6 in ('leased', 'started') then now() + interval '5 minutes' end)`,
        [ws.id, kind, agent.agentId, PROFILE, account, state],
      );
    await job('read.feed', 'succeeded');
    await job('write.comment', 'queued');
    expect((await guard(COLLECT_RESERVE_PERCENT)).ok).toBe(true);
    await job('read.feed', 'started');
    expect((await guard(COLLECT_RESERVE_PERCENT)).ok).toBe(false);
    expect((await guard()).ok).toBe(true);
    await job('read.replies', 'queued');
    expect((await guard()).ok).toBe(true);
    await job('read.feed', 'queued');
    expect((await guard()).ok).toBe(false);
    await su.query('delete from agent_jobs where social_account_id = $1', [account]);

    // Cap 1: 20 % rounded up is the whole cap. The collector still reads once; tracking never does.
    await setRuns(1, 0);
    expect(await guard()).toMatchObject({ ok: true });
    expect(await guard(COLLECT_RESERVE_PERCENT)).toMatchObject({ ok: false, message: 'The account used its 0 reads of today' });
    await seedComment(ws, account);
    await tracker.tick();
    expect(await jobsOf(account)).toHaveLength(0);
  });

  it('holds back while a write of the account is due soon', async () => {
    const ws = await newWorkspace('track-write-guard');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await su.query(
      `insert into agent_jobs (workspace_id, kind, input, agent_id, profile, social_account_id, not_before)
       values ($1, 'write.comment', '{}'::jsonb, $2, $3, $4, now() + interval '5 minutes')`,
      [ws.id, agent.agentId, PROFILE, account],
    );
    await tracker.tick();
    expect(await jobsOf(account)).toHaveLength(0);
    const next = (await watchOf(comment.id))!.next_check_at!.getTime();
    expect(next).toBeGreaterThan(Date.now() + 9 * 60_000);
    expect(next).toBeLessThan(Date.now() + 11 * 60_000);
  });

  it('waits for an agent that runs reply checks; an agent sending no kinds still enrolls and polls, and is never handed one', async () => {
    const ws = await newWorkspace('track-kinds');
    const agent = await enrollAgent(ws, null);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    expect(await jobsOf(account)).toHaveLength(0);
    expect((await watchOf(comment.id))!.next_check_at!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);

    // A check queued anyway (the agent was downgraded after) is not claimed by it.
    await su.query(
      `insert into agent_jobs (workspace_id, kind, input, agent_id, profile, social_account_id)
       values ($1, 'read.replies', $5::jsonb, $2, $3, $4)`,
      [
        ws.id,
        agent.agentId,
        PROFILE,
        account,
        JSON.stringify({ platform: 'facebook', url: comment.postUrl, commentUrl: `${comment.postUrl}?comment_id=1`, text: 'Chào bạn', account: 'page' }),
      ],
    );
    expect(await poll(agent)).toBeNull();
    // Updated, it says it runs them, and takes it.
    agent.kinds = REPLY_KINDS;
    const job = await poll(agent);
    expect(job?.kind).toBe('read.replies');
    await su.query(`update agent_jobs set state = 'cancelled', finished_at = now(), lease_token = null, lease_until = null where id = $1`, [job!.id]);

    // Downgraded again, its poll sends no kinds: the kinds reported before are forgotten, so no
    // check is queued for it any more (start and heartbeat, which carry none, keep them).
    agent.kinds = null;
    expect(await poll(agent)).toBeNull();
    const { rows } = await su.query<{ kinds: string[] | null }>('select kinds from agents where id = $1', [agent.agentId]);
    expect(rows[0]!.kinds ?? []).toEqual([]);
    await makeDue(comment.id);
    expect((await tracker.tick()).started).toBe(0);
    expect(await jobsOf(account)).toHaveLength(1);
  });

  it('lets go of a check queued too long for an offline agent, without counting a failure', async () => {
    const ws = await newWorkspace('track-offline');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    const [job] = await jobsOf(account);
    expect(job).toMatchObject({ state: 'queued' });
    await su.query('update agents set online = false where id = $1', [agent.agentId]);
    await su.query(`update agent_jobs set created_at = now() - interval '20 minutes' where id = $1`, [job!.id]);
    await tracker.tick();
    const [cancelled] = await jobsOf(account);
    expect(cancelled).toMatchObject({ id: job!.id, state: 'cancelled', error: { code: 'BROWSER_OFFLINE' } });
    expect(await watchOf(comment.id)).toMatchObject({ step: 0, failures: 0, stopped_reason: null });
    expect(await runsToday(account)).toBe(0);

    // Still offline, tick after tick: no check is queued again, the watch waits an hour each time.
    for (let i = 0; i < 3; i++) {
      await makeDue(comment.id);
      expect((await tracker.tick()).started).toBe(0);
      expect(await jobsOf(account)).toHaveLength(1);
      expect((await watchOf(comment.id))!.next_check_at!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    }

    // Back online: the next due tick queues the check.
    expect(await poll(agent)).toBeNull();
    await makeDue(comment.id);
    expect((await tracker.tick()).started).toBe(1);
    expect((await jobsOf(account)).map((j) => j.state)).toEqual(['cancelled', 'queued']);
  });

  it('gives a watch up a day past its last offset, whatever kept its checks back', async () => {
    const ws = await newWorkspace('track-expired');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    await su.query(`update agent_jobs set state = 'cancelled', finished_at = now() where social_account_id = $1`, [account]);
    await su.query('update agents set online = false where id = $1', [agent.agentId]);
    // Last offset (72 h) plus a day, less a minute: still waiting for the agent.
    await su.query(`update posted_comments set posted_at = now() - interval '96 hours' + interval '1 minute' where id = $1`, [comment.id]);
    await su.query(`update reply_watches set job_id = null where posted_comment_id = $1`, [comment.id]);
    await makeDue(comment.id);
    await tracker.tick();
    expect(await watchOf(comment.id)).toMatchObject({ stopped_reason: null });
    await su.query(`update posted_comments set posted_at = now() - interval '96 hours' where id = $1`, [comment.id]);
    await makeDue(comment.id);
    await tracker.tick();
    expect(await watchOf(comment.id)).toMatchObject({ next_check_at: null, stopped_reason: 'failed' });
    expect(await jobsOf(account)).toHaveLength(1);
  });

  it('stops watching a comment whose account was deleted', async () => {
    const ws = await newWorkspace('track-account-gone');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    await report(agent, comment, ok([]));
    await su.query('delete from social_accounts where id = $1', [account]);
    await makeDue(comment.id);
    await tracker.tick();
    expect(await watchOf(comment.id)).toMatchObject({ next_check_at: null, stopped_reason: 'account_gone' });
  });
});

describe('replies screen', () => {
  async function withReplies(label: string, n: number): Promise<{ ws: Workspace; comment: Comment }> {
    const ws = await newWorkspace(label);
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    await report(agent, comment, ok(Array.from({ length: n }, (_, i) => reply({ nativeId: `r${i}`, text: `Reply ${i}` }))));
    return { ws, comment };
  }

  it('lists replies newest first, page by page, counts the unseen ones and marks them seen', async () => {
    const { ws, comment } = await withReplies('track-list', 5);
    // Distinct first-seen times, two of them equal, so the cursor needs the id too.
    await su.query(
      `update comment_replies set first_seen_at = now() - make_interval(mins => case when native_id in ('r1', 'r2') then 30 else (substr(native_id, 2)::int) end)
       where workspace_id = $1`,
      [ws.id],
    );
    expect(await ws.owner.browser.getJson<UnseenReplies>(`/api/w/${ws.id}/replies/unseen-count`)).toEqual({ count: 5 });

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: ReplyPage = await ws.owner.browser.getJson<ReplyPage>(`/api/w/${ws.id}/replies?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(page.replies.length).toBeLessThanOrEqual(2);
      seen.push(...page.replies.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);
    const all = await ws.owner.browser.getJson<ReplyPage>(`/api/w/${ws.id}/replies`);
    expect(seen).toEqual(all.replies.map((r) => r.id));
    expect(new Set(seen).size).toBe(5);
    const times = all.replies.map((r) => Date.parse(r.firstSeenAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(all.replies[0]).toMatchObject({
      leadId: comment.leadId,
      platform: 'facebook',
      seenAt: null,
      seenByName: null,
      comment: { text: 'Chào bạn, mình làm được' },
      post: { url: comment.postUrl, author: 'Lan' },
    });

    const one = all.replies[0]!.id;
    const marked = await call(ws, 'POST', '/replies/seen', { ids: [one] });
    expect(marked.status).toBe(200);
    expect((await marked.json()) as MarkRepliesSeenResult).toEqual({ updated: 1 });
    expect(await ws.owner.browser.getJson<UnseenReplies>(`/api/w/${ws.id}/replies/unseen-count`)).toEqual({ count: 4 });
    const unseen = await ws.owner.browser.getJson<ReplyPage>(`/api/w/${ws.id}/replies?unseen=true`);
    expect(unseen.replies.map((r) => r.id)).not.toContain(one);

    // "Mark all seen" up to the newest listed time covers every reply listed, and only those not seen yet.
    const all2 = await call(ws, 'POST', '/replies/seen', { upTo: all.replies[0]!.firstSeenAt });
    expect((await all2.json()) as MarkRepliesSeenResult).toEqual({ updated: 4 });
    const after = await ws.owner.browser.getJson<ReplyPage>(`/api/w/${ws.id}/replies`);
    expect(after.replies.every((r) => r.seenAt !== null && r.seenByName === "track-list")).toBe(true);
    expect(await ws.owner.browser.getJson<UnseenReplies>(`/api/w/${ws.id}/replies/unseen-count`)).toEqual({ count: 0 });
  });

  it('refuses a cursor it did not issue, and never shows another workspace its replies', async () => {
    const { ws } = await withReplies('track-cursor', 1);
    expect((await call(ws, 'GET', '/replies?cursor=bm9wZQ')).status).toBe(400);
    const other = await newWorkspace('track-cursor-other');
    expect((await other.owner.browser.getJson<ReplyPage>(`/api/w/${other.id}/replies`)).replies).toEqual([]);
    expect((await other.owner.browser.request(`/api/w/${ws.id}/replies`)).status).toBe(403);
    const [row] = (await su.query<{ id: string }>('select id from comment_replies where workspace_id = $1', [ws.id])).rows;
    const marked = await call(other, 'POST', '/replies/seen', { ids: [row!.id] });
    expect((await marked.json()) as MarkRepliesSeenResult).toEqual({ updated: 0 });
  });
});

describe('isolation and clean-up', () => {
  it('RLS (forced) keeps each tracking table to its workspace', async () => {
    const { rows: forced } = await su.query<{ relname: string; relforcerowsecurity: boolean; relrowsecurity: boolean }>(
      `select relname, relrowsecurity, relforcerowsecurity from pg_class
       where relname in ('reply_watches', 'comment_replies', 'reply_notifications') order by relname`,
    );
    expect(forced).toEqual([
      { relname: 'comment_replies', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'reply_notifications', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'reply_watches', relrowsecurity: true, relforcerowsecurity: true },
    ]);

    const a = await newWorkspace('track-rls-a');
    const b = await newWorkspace('track-rls-b');
    const agent = await enrollAgent(a);
    const account = await createAccount(a, agent);
    await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id) values ($1, $2, 'telegram', '3003')`, [a.id, a.owner.memberId]);
    const comment = await seedComment(a, account);
    await tracker.tick();
    await report(agent, comment, ok([reply({ nativeId: 'x' })]));
    const [replyRow] = (await su.query<{ id: string }>('select id from comment_replies where workspace_id = $1', [a.id])).rows;

    for (const table of ['reply_watches', 'comment_replies', 'reply_notifications']) {
      const own = await tenantDb.withTenant(a.id, (tx) => tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`)));
      expect(own.rows[0]!.n, table).toBe(1);
      const theirs = await tenantDb.withTenant(b.id, (tx) => tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n from ${table}`)));
      expect(theirs.rows[0]!.n, table).toBe(0);
      const touched = await tenantDb.withTenant(b.id, (tx) => tx.execute(sql.raw(`update ${table} set workspace_id = workspace_id`)));
      expect(touched.rowCount, table).toBe(0);
    }
    await expectSqlState(
      tenantDb.withTenant(b.id, (tx) =>
        tx.execute(sql`insert into reply_notifications (workspace_id, reply_id, member_id, channel) values (${a.id}, ${replyRow!.id}, ${a.owner.memberId}, 'discord')`),
      ),
      '42501',
    );
    await expectSqlState(
      tenantDb.withTenant(b.id, (tx) =>
        tx.execute(sql`insert into reply_watches (workspace_id, posted_comment_id, lead_id, platform, next_check_at) values (${a.id}, ${comment.id}, ${comment.leadId}, 'facebook', now())`),
      ),
      '42501',
    );
    await expectSqlState(
      tenantDb.withTenant(b.id, (tx) =>
        tx.execute(
          sql`insert into comment_replies (workspace_id, posted_comment_id, lead_id, platform, dedupe_key, author, text) values (${a.id}, ${comment.id}, ${comment.leadId}, 'facebook', 'n:y', 'x', 'y')`,
        ),
      ),
      '42501',
    );
  });

  it('a member leaving keeps the replies they saw and drops their notices; a deleted lead takes everything with it', async () => {
    const ws = await newWorkspace('track-cascade');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const helper = await signUp(hub, 'track-cascade-member');
    const { rows } = await su.query<{ id: string }>(`insert into member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), $1, $2, 'operator', now()) returning id`, [
      ws.id,
      helper.userId,
    ]);
    const memberId = rows[0]!.id;
    await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id) values ($1, $2, 'telegram', '4004')`, [ws.id, memberId]);
    const comment = await seedComment(ws, account);
    await su.query('update leads set assignee_member_id = $2 where id = $1', [comment.leadId, memberId]);
    await tracker.tick();
    await report(agent, comment, ok([reply({ nativeId: 'c1' })]));
    expect(await count('reply_notifications', ws.id)).toBe(1);
    await su.query('update comment_replies set seen_at = now(), seen_by = $2 where workspace_id = $1', [ws.id, memberId]);

    await su.query('delete from member where id = $1', [memberId]);
    expect(await count('reply_notifications', ws.id)).toBe(0);
    const { rows: kept } = await su.query<{ seen_by: string | null; seen_at: Date | null }>('select seen_by, seen_at from comment_replies where workspace_id = $1', [ws.id]);
    expect(kept).toEqual([{ seen_by: null, seen_at: expect.any(Date) }]);

    await su.query('delete from leads where id = $1', [comment.leadId]);
    expect(await count('comment_replies', ws.id)).toBe(0);
    expect(await count('reply_watches', ws.id)).toBe(0);
  });
});

describe('reply notices in chat', () => {
  interface Sent {
    chatId: string;
    text: string;
  }

  /** A chat app that records what it was asked to send and answers with `next`. */
  function fakeChannel(sent: Sent[], next: () => Delivery): ChatChannel<{ workspaceId: string; botId: string }, RenderedCard> {
    return {
      channel: 'telegram',
      keyInfo: 'telegram-callback',
      ids: 'int64',
      transport: {
        send: async (_bot, chatId, message) => {
          sent.push({ chatId, text: message.text });
          return next();
        },
        edit: async () => {
          throw new Error('a notice is never edited');
        },
      },
      render: renderPlan,
      renderNotice,
      errorText: String,
    };
  }

  const control = () => ({ stopping: false, signal: new AbortController().signal });

  async function notified(label: string, chatId: string): Promise<Workspace> {
    const ws = await newWorkspace(label);
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id) values ($1, $2, 'telegram', $3)`, [ws.id, ws.owner.memberId, chatId]);
    const comment = await seedComment(ws, account);
    await tracker.tick();
    await report(agent, comment, ok([reply({ nativeId: 'n1', author: 'Minh', text: 'Bạn inbox nhé' }), reply({ nativeId: 'n2', text: 'Còn không?' })]));
    return ws;
  }

  let outbox: ReplyOutbox;
  beforeEach(() => {
    outbox = hub.app.get(ReplyOutbox, { strict: false });
  });

  it('sends each notice once to the linked chat, then nothing', async () => {
    const ws = await notified('track-notice', '5005');
    const sent: Sent[] = [];
    const channel = fakeChannel(sent, () => ({ kind: 'sent', messageId: String(sent.length) }));
    const bot = { workspaceId: ws.id, botId: '1' };
    await outbox.sync(channel, bot, control());
    expect(sent.map((s) => s.chatId)).toEqual(['5005', '5005']);
    expect(sent[0]!.text).toContain('<b>Minh</b> replied to your comment');
    const { rows } = await su.query<{ n: number }>('select count(*)::int as n from reply_notifications where workspace_id = $1 and sent_at is not null', [ws.id]);
    expect(rows[0]!.n).toBe(2);
    await outbox.sync(channel, bot, control());
    expect(sent).toHaveLength(2);
  });

  it('a chat that blocked the bot keeps its notices for later; a failure puts the notice off', async () => {
    const ws = await notified('track-notice-blocked', '6006');
    const sent: Sent[] = [];
    const bot = { workspaceId: ws.id, botId: '1' };
    await outbox.sync(
      fakeChannel(sent, () => ({ kind: 'blocked' })),
      bot,
      control(),
    );
    // The first send found the chat blocked; the second was not tried.
    expect(sent).toHaveLength(1);
    const { rows: link } = await su.query<{ blocked_at: Date | null }>('select blocked_at from member_links where workspace_id = $1', [ws.id]);
    expect(link[0]!.blocked_at).not.toBeNull();
    expect(await count('reply_notifications', ws.id)).toBe(2);
    await outbox.sync(
      fakeChannel(sent, () => ({ kind: 'sent', messageId: '1' })),
      bot,
      control(),
    );
    expect(sent).toHaveLength(1);

    await su.query('update member_links set blocked_at = null where workspace_id = $1', [ws.id]);
    await outbox.sync(
      fakeChannel(sent, () => ({ kind: 'failed', badRequest: false })),
      bot,
      control(),
    );
    const { rows } = await su.query<{ attempts: number; retry_at: Date | null; sent_at: Date | null }>(
      'select attempts, retry_at, sent_at from reply_notifications where workspace_id = $1',
      [ws.id],
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.attempts === 1 && r.retry_at !== null && r.sent_at === null)).toBe(true);
  });

  it('a chat at its hourly limit, with hundreds of notices waiting, does not hold back the other chats', async () => {
    const ws = await notified('track-notice-quota', '8001');
    const helper = await signUp(hub, 'track-notice-quota-member');
    const { rows: members } = await su.query<{ id: string }>(
      `insert into member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), $1, $2, 'operator', now()) returning id`,
      [ws.id, helper.userId],
    );
    const other = members[0]!.id;
    await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id) values ($1, $2, 'telegram', '8002')`, [ws.id, other]);
    // More notices than one read used to take (200), all older than the other member's one; 20 of
    // them (the hourly limit) sent in the last hour.
    const notices = async (memberId: string, n: number, createdAgo: string, sentAgo: string | null) =>
      su.query(
        `with r as (
           insert into comment_replies (workspace_id, posted_comment_id, lead_id, account_id, platform, dedupe_key, author, text)
           select c.workspace_id, c.posted_comment_id, c.lead_id, c.account_id, c.platform, 'bulk-' || gen_random_uuid(), 'Lan', 'Inbox ' || g
           from (select * from comment_replies where workspace_id = $1 limit 1) c, generate_series(1, $3::int) g
           returning id, workspace_id)
         insert into reply_notifications (workspace_id, reply_id, member_id, channel, created_at, sent_at)
         select r.workspace_id, r.id, $2, 'telegram', now() - $4::interval, now() - $5::interval from r`,
        [ws.id, memberId, n, createdAgo, sentAgo],
      );
    await notices(ws.owner.memberId, 18, '2 hours', '10 minutes');
    await notices(ws.owner.memberId, 250, '1 day', null);
    await notices(other, 1, '1 minute', null);

    const sent: Sent[] = [];
    const channel = fakeChannel(sent, () => ({ kind: 'sent', messageId: String(sent.length) }));
    const bot = { workspaceId: ws.id, botId: '1' };
    // Two more notices fill the owner's hour (18 sent); the other chat still gets its own.
    await outbox.sync(channel, bot, control());
    expect(sent.filter((s) => s.chatId === '8001')).toHaveLength(2);
    expect(sent.filter((s) => s.chatId === '8002')).toHaveLength(1);
    await outbox.sync(channel, bot, control());
    expect(sent).toHaveLength(3);

    // Three of the owner's sends fall out of the hour: exactly three more go out.
    await su.query(
      `update reply_notifications set sent_at = now() - interval '2 hours'
       where id in (select id from reply_notifications where member_id = $1 and sent_at is not null limit 3)`,
      [ws.owner.memberId],
    );
    await outbox.sync(channel, bot, control());
    expect(sent.slice(3).map((s) => s.chatId)).toEqual(['8001', '8001', '8001']);
  });

  it('the tracking tick forgets old notices, with no bot running and no watch left', async () => {
    const ws = await notified('track-notice-prune', '9009');
    await su.query(`update reply_watches set next_check_at = null, job_id = null, stopped_reason = 'done' where workspace_id = $1`, [ws.id]);
    await su.query(`update posted_comments set posted_at = now() - interval '5 days' where workspace_id = $1`, [ws.id]);
    const { rows } = await su.query<{ id: string }>('select id from reply_notifications where workspace_id = $1 order by created_at, id', [ws.id]);
    expect(rows).toHaveLength(2);
    // Sent 23 hours ago and unsent for 6 days: both kept.
    await su.query(`update reply_notifications set sent_at = now() - interval '23 hours' where id = $1`, [rows[0]!.id]);
    await su.query(`update reply_notifications set created_at = now() - interval '6 days' where id = $1`, [rows[1]!.id]);
    await tracker.tick();
    expect(await count('reply_notifications', ws.id)).toBe(2);
    await su.query(`update reply_notifications set sent_at = now() - interval '25 hours' where id = $1`, [rows[0]!.id]);
    await su.query(`update reply_notifications set created_at = now() - interval '8 days' where id = $1`, [rows[1]!.id]);
    await tracker.tick();
    expect(await count('reply_notifications', ws.id)).toBe(0);
  });

  it('drops the notices of a member who unlinked the chat', async () => {
    const ws = await notified('track-notice-unlinked', '7007');
    await su.query('delete from member_links where workspace_id = $1', [ws.id]);
    const sent: Sent[] = [];
    await outbox.sync(
      fakeChannel(sent, () => ({ kind: 'sent', messageId: '1' })),
      { workspaceId: ws.id, botId: '1' },
      control(),
    );
    expect(sent).toHaveLength(0);
    expect(await count('reply_notifications', ws.id)).toBe(0);
  });
});
