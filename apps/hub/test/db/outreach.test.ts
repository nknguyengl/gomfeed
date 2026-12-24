import { randomUUID } from 'node:crypto';
import {
  EnrollResponse,
  OutreachBudgetList,
  OutreachBudgetPage,
  PollResponse,
  type EnrollmentCreated,
  type Job,
  type Lead,
  type LeadDetail,
  type OutreachPage,
  type OutreachPost,
  type UnknownPostList,
  type AgentList,
  type SocialAccountList,
} from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { SocialAccounts } from '../../src/modules/accounts/index.ts';
import { AgentAccess } from '../../src/modules/agents/app/agent-access.ts';
import { AgentReaper } from '../../src/modules/agents/app/agent-reaper.ts';
import { AutoPoster } from '../../src/modules/approval/app/auto-post.ts';
import { createWorkspace, openEvents, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

const AGENT_VERSION = '0.2.0';
const PROFILE = 'Default';
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

let hub: TestHub;
/** Superuser: seeds posts and leads and moves clocks without going through RLS. */
let su: pg.Pool;
/** The clock budgets are planned on; null: the system clock. Reset after every test. */
let clock: Date | null = null;

interface Workspace {
  id: string;
  owner: SignedUp & { memberId: string };
}

interface TestAgent {
  agentId: string;
  secret: string;
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  const id = await createWorkspace(owner.browser, label);
  const { rows } = await su.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [id, owner.userId]);
  return { id, owner: { ...owner, memberId: rows[0]!.id } };
}

/**
 * Sets the workspace to a fixed-offset zone where the system clock reads around noon, so writes
 * an agent takes now fall inside the default posting hours whenever the suite runs. (`Etc/GMT-k`
 * is UTC+k: the sign is reversed.)
 */
async function daytime(ws: Workspace): Promise<void> {
  const k = 12 - new Date().getUTCHours();
  const zone = k === 0 ? 'Etc/GMT' : k > 0 ? `Etc/GMT-${k}` : `Etc/GMT+${-k}`;
  await su.query('update workspace_settings set timezone = $2 where workspace_id = $1', [ws.id, zone]);
}

const call = (ws: Workspace, method: string, pathname: string, json?: unknown) => ws.owner.browser.request(`/api/w/${ws.id}${pathname}`, { method, json });

async function enrollAgent(ws: Workspace): Promise<TestAgent> {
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
  const agent = { agentId: body.agentId, secret: body.deviceSecret };
  // Posting is off on a new machine until its owner turns it on; these tests post.
  expect(await poll(agent)).toBeNull();
  return agent;
}

/**
 * An account (facebook unless said) on the agent's profile. `aged`: created on a fixed date well before every
 * clock a test sets, so it is past its ramp-up whatever the real date is. A date relative to the
 * real clock would fall inside the ramp-up of a fixed test clock once enough real days pass.
 */
async function createAccount(ws: Workspace, agent: TestAgent, options: { aged?: boolean; platform?: string } = {}): Promise<string> {
  const res = await call(ws, 'POST', '/accounts', {
    platform: options.platform ?? 'facebook',
    handle: `page-${randomUUID().slice(0, 8)}`,
    assignment: { agentId: agent.agentId, profile: PROFILE },
  });
  if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
  const { id } = (await res.json()) as { id: string };
  if (options.aged) await su.query(`update social_accounts set created_at = '2026-10-01T00:00:00Z' where id = $1`, [id]);
  return id;
}

async function setLimits(ws: Workspace, accountId: string, limits: { perHour: number; perDay: number; minGapMinutes: number; jitterMinutes: number }) {
  expect((await call(ws, 'PUT', `/outreach/budgets/${accountId}`, { limits })).status).toBe(200);
}

/** A post and its drafted lead; every draft is a different text unless one is given. */
async function seedLead(ws: Workspace, seed: { url?: string; draft?: string; score?: number; authorKey?: string } = {}): Promise<{ id: string; version: number }> {
  const nativeId = randomUUID();
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, 'facebook', $2, $3, 'Lan', 'Cần làm app') returning id`,
    [ws.id, nativeId, seed.url ?? `https://www.facebook.com/shop/posts/${nativeId}`],
  );
  const { rows } = await su.query<{ id: string; version: number }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at, author_key)
     values ($1, $2, 'drafted', $3, $4, 'fake-model', 'draft@v1', now(), $5) returning id, version`,
    [ws.id, items[0]!.id, seed.score ?? 0.8, seed.draft ?? `Chào bạn, mã ${randomUUID()}`, seed.authorKey ?? null],
  );
  return rows[0]!;
}

const approve = (ws: Workspace, lead: { id: string; version: number }, accountId: string) =>
  call(ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId });

/** Approves and returns the queued write's id. */
async function approved(ws: Workspace, accountId: string, seed: Parameters<typeof seedLead>[1] = {}): Promise<{ leadId: string; jobId: string }> {
  const lead = await seedLead(ws, seed);
  const res = await approve(ws, lead, accountId);
  if (res.status !== 200) throw new Error(`approve → ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as Lead;
  expect(body.post).toMatchObject({ attempt: 1, state: 'scheduled' });
  return { leadId: lead.id, jobId: body.post!.jobId };
}

/** Moves the job's slot to now, so an agent may take it. */
const dueNow = (jobId: string) => su.query(`update agent_jobs set not_before = now() - interval '1 second' where id = $1`, [jobId]);

/** The write started this long ago, so it no longer crowds the account's next one. */
const startedAgo = (jobId: string, hours: number) =>
  su.query(`update agent_jobs set started_at = now() - make_interval(hours => $2), last_heartbeat_at = null where id = $1`, [jobId, hours]);

async function agentCall(agent: TestAgent, pathname: string, json: unknown): Promise<Response> {
  return fetch(new URL(pathname, hub.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${agent.agentId}:${agent.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
}

/** One poll; `writes`: the machine's posting switch, sent with every poll. */
async function poll(agent: TestAgent, writes = true): Promise<Job | null> {
  const res = await agentCall(agent, '/agent/v1/poll', { version: AGENT_VERSION, waitMs: 100, writes });
  if (res.status !== 200) throw new Error(`poll → ${res.status}: ${await res.text()}`);
  return PollResponse.parse(await res.json()).job;
}

async function pollKind(agent: TestAgent, kind: Job['kind']): Promise<Job> {
  const job = await poll(agent);
  expect(job?.kind).toBe(kind);
  return job!;
}

async function start(agent: TestAgent, job: Job): Promise<void> {
  expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken })).status).toBe(200);
}

async function result(agent: TestAgent, job: Job, body: Record<string, unknown>): Promise<Response> {
  return agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, ...body });
}

/** The agent vanished after start: its lease runs out and the reaper takes over. */
async function killAfterStart(jobId: string): Promise<void> {
  await su.query(`update agent_jobs set lease_until = now() - interval '1 second' where id = $1`, [jobId]);
  await hub.app.get(AgentReaper).reap();
}

async function jobRow(id: string) {
  const { rows } = await su.query<{
    state: string;
    kind: string;
    not_before: Date;
    error: { code: string } | null;
    parent_job_id: string | null;
    cancel_requested: boolean;
    input: { idempotencyKey?: string };
  }>(
    'select state, kind, not_before, error, parent_job_id, cancel_requested, input from agent_jobs where id = $1',
    [id],
  );
  return rows[0]!;
}

async function leadRow(id: string) {
  const { rows } = await su.query<{ status: string; post_attempt: number; post_job_id: string | null; approved_by: string | null }>(
    'select status, post_attempt, post_job_id, approved_by from leads where id = $1',
    [id],
  );
  return rows[0]!;
}

async function reservationState(jobId: string): Promise<string | undefined> {
  const { rows } = await su.query<{ state: string }>('select state from budget_reservations where job_id = $1', [jobId]);
  return rows[0]?.state;
}

async function writeJobs(ws: Workspace): Promise<{ id: string; state: string; not_before: Date }[]> {
  const { rows } = await su.query<{ id: string; state: string; not_before: Date }>(
    `select id, state, not_before from agent_jobs where workspace_id = $1 and kind = 'write.comment' order by not_before, created_at`,
    [ws.id],
  );
  return rows;
}

async function audits(ws: Workspace, action: string) {
  const { rows } = await su.query<{ actor_type: string; actor_id: string | null; target: string | null; metadata: Record<string, unknown> }>(
    'select actor_type, actor_id, target, metadata from audit_log where workspace_id = $1 and action = $2 order by at, id',
    [ws.id, action],
  );
  return rows;
}

const leaseTokenOf = async (jobId: string) => (await su.query<{ lease_token: string }>('select lease_token from agent_jobs where id = $1', [jobId])).rows[0]!.lease_token;

const unknownPosts = (ws: Workspace) => ws.owner.browser.getJson<UnknownPostList>(`/api/w/${ws.id}/outreach/unknown`);

/** A write that started, whose agent then vanished: `unknown`, with a check of the page queued. */
async function unknownWrite(ws: Workspace, agent: TestAgent, accountId: string) {
  await daytime(ws);
  const { leadId, jobId } = await approved(ws, accountId);
  await dueNow(jobId);
  const write = await pollKind(agent, 'write.comment');
  await start(agent, write);
  await killAfterStart(jobId);
  return { leadId, jobId, write };
}

beforeAll(async () => {
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  hub = await startTestHub({ outreach: { now: () => clock ?? new Date() } });
});

afterEach(() => {
  clock = null;
});

afterAll(async () => {
  await hub?.close();
  await su?.end();
});

describe('a write that may have posted', () => {
  it('an agent killed after start never posts twice: the write is unknown and a check of the page is queued', async () => {
    const ws = await newWorkspace('outreach-killed');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId } = await unknownWrite(ws, agent, account);

    expect(await jobRow(jobId)).toMatchObject({ state: 'unknown', error: { code: 'WRITE_UNKNOWN' } });
    expect(await leadRow(leadId)).toMatchObject({ status: 'unknown', post_job_id: jobId });
    expect(await reservationState(jobId)).toBe('held');
    // The write is never handed out again; the next job is the check of it.
    const verify = await pollKind(agent, 'verify.comment');
    expect(await jobRow(verify.id)).toMatchObject({ parent_job_id: jobId });
    expect((await writeJobs(ws)).map((j) => j.id)).toEqual([jobId]);

    const { lead } = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${leadId}`);
    expect(lead.post).toMatchObject({ jobId, attempt: 1, state: 'unknown' });
    const listed = await unknownPosts(ws);
    expect(listed.items).toEqual([expect.objectContaining({ post: expect.objectContaining({ jobId, state: 'unknown' }), canMarkNotPosted: false })]);
    expect(listed.items[0]!.latestVerify).toMatchObject({ jobId: verify.id, state: 'leased', found: null });
    // Someone may resolve it by hand; a check found nothing yet, so only "posted" is allowed.
    const posted = await call(ws, 'POST', `/outreach/unknown/${jobId}/resolve`, { outcome: 'posted', commentUrl: 'https://www.facebook.com/c/1' });
    expect(posted.status).toBe(200);
    expect(((await posted.json()) as OutreachPost).state).toBe('posted');
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted' });
    expect(await reservationState(jobId)).toBe('used');
    expect(await audits(ws, 'outreach.unknown_resolved')).toEqual([expect.objectContaining({ target: jobId, metadata: expect.objectContaining({ outcome: 'posted' }) })]);
  });

  it("the agent's late result wins over an unknown: the lead is posted, a newer attempt is cancelled and its slot goes back", async () => {
    const ws = await newWorkspace('outreach-late');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId, write } = await unknownWrite(ws, agent, account);

    const verify = await pollKind(agent, 'verify.comment');
    await start(agent, verify);
    expect((await result(agent, verify, { status: 'succeeded', output: { found: false, commentUrl: null } })).status).toBe(200);
    expect((await unknownPosts(ws)).items[0]).toMatchObject({ canMarkNotPosted: true, latestVerify: { found: false } });
    const retried = await call(ws, 'POST', `/outreach/unknown/${jobId}/resolve`, { outcome: 'not_posted' });
    expect(retried.status).toBe(200);
    const second = (await retried.json()) as OutreachPost;
    expect(second).toMatchObject({ attempt: 2, state: 'scheduled' });
    expect(await leadRow(leadId)).toMatchObject({ status: 'approved', post_attempt: 2, post_job_id: second.jobId });
    expect(await reservationState(jobId)).toBe('released');

    // The first attempt did post after all: its result arrives under its old lease.
    expect((await result(agent, write, { status: 'succeeded', output: { commentUrl: 'https://www.facebook.com/c/late' } })).status).toBe(200);
    // The lead points back at the first attempt; its attempt count never goes down.
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted', post_attempt: 2, post_job_id: jobId });
    expect(await jobRow(second.jobId)).toMatchObject({ state: 'cancelled' });
    expect(await reservationState(second.jobId)).toBe('released');
    expect(await reservationState(jobId)).toBe('used');
    const { rows } = await su.query<{ job_id: string; comment_url: string | null }>('select job_id, comment_url from posted_comments where lead_id = $1', [leadId]);
    expect(rows).toEqual([{ job_id: jobId, comment_url: 'https://www.facebook.com/c/late' }]);
  });

  it('"not posted" is refused unless a check that found nothing finished after the last heartbeat', async () => {
    const ws = await newWorkspace('outreach-not-posted');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId } = await unknownWrite(ws, agent, account);
    const notPosted = () => call(ws, 'POST', `/outreach/unknown/${jobId}/resolve`, { outcome: 'not_posted' });

    // No finished check yet.
    let res = await notPosted();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'CONFLICT' } });

    const verify = await pollKind(agent, 'verify.comment');
    await start(agent, verify);
    expect((await result(agent, verify, { status: 'succeeded', output: { found: false, commentUrl: null } })).status).toBe(200);
    // The write was still alive after the check looked: the check proves nothing.
    await su.query(`update agent_jobs set last_heartbeat_at = v.finished_at + interval '1 minute' from agent_jobs v where v.id = $2 and agent_jobs.id = $1`, [
      jobId,
      verify.id,
    ]);
    expect((await unknownPosts(ws)).items[0]).toMatchObject({ canMarkNotPosted: false });
    res = await notPosted();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(await leadRow(leadId)).toMatchObject({ status: 'unknown', post_attempt: 1 });
    expect(await reservationState(jobId)).toBe('held');

    // Another check can be asked for: 202, and it is queued under the write.
    expect((await call(ws, 'POST', `/outreach/unknown/${jobId}/verify`)).status).toBe(202);
    const again = await pollKind(agent, 'verify.comment');
    expect(await jobRow(again.id)).toMatchObject({ parent_job_id: jobId });
    expect(await audits(ws, 'outreach.verify_requested')).toHaveLength(1);
  });
});

describe('proof that an earlier attempt posted', () => {
  /** An unknown first attempt resolved as not posted: the lead waits on a second, queued attempt. */
  async function secondAttempt(ws: Workspace, agent: TestAgent, account: string) {
    const first = await unknownWrite(ws, agent, account);
    const check = await pollKind(agent, 'verify.comment');
    await start(agent, check);
    expect((await result(agent, check, { status: 'succeeded', output: { found: false, commentUrl: null } })).status).toBe(200);
    return { ...first, check };
  }

  async function resolveNotPosted(ws: Workspace, jobId: string): Promise<OutreachPost> {
    const res = await call(ws, 'POST', `/outreach/unknown/${jobId}/resolve`, { outcome: 'not_posted' });
    expect(res.status).toBe(200);
    return (await res.json()) as OutreachPost;
  }

  it('a late success while the newer attempt is posting keeps both comments, audited as a double post, without an error', async () => {
    const ws = await newWorkspace('outreach-double-post');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const { leadId, jobId, write } = await secondAttempt(ws, agent, account);
    const second = await resolveNotPosted(ws, jobId);
    await startedAgo(jobId, 3);
    await dueNow(second.jobId);
    const retry = await pollKind(agent, 'write.comment');
    expect(retry.id).toBe(second.jobId);
    await start(agent, retry);

    expect((await result(agent, write, { status: 'succeeded', output: { commentUrl: 'https://www.facebook.com/c/first' } })).status).toBe(200);
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted', post_attempt: 2, post_job_id: jobId });
    // The second attempt already started: it is asked to stop and keeps its slot until it reports.
    expect(await jobRow(second.jobId)).toMatchObject({ state: 'started', cancel_requested: true });
    expect(await reservationState(second.jobId)).toBe('held');
    expect(await reservationState(jobId)).toBe('extra');
    expect(await audits(ws, 'outreach.double_post')).toEqual([]);

    // It posted before it heard the cancel: two comments on the page.
    expect((await result(agent, retry, { status: 'succeeded', output: { commentUrl: 'https://www.facebook.com/c/second' } })).status).toBe(200);
    expect(await reservationState(second.jobId)).toBe('used');
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted', post_attempt: 2, post_job_id: jobId });
    expect(await audits(ws, 'outreach.double_post')).toEqual([
      expect.objectContaining({ actor_type: 'system', target: leadId, metadata: expect.objectContaining({ jobId: second.jobId, otherJobIds: [jobId] }) }),
    ]);
  });

  it('a late check that found the first comment cancels the queued retry; the lead is verified and its attempt count stays', async () => {
    const ws = await newWorkspace('outreach-late-verify');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId } = await secondAttempt(ws, agent, account);
    // Another check is on the page when the first attempt is resolved as not posted.
    expect((await call(ws, 'POST', `/outreach/unknown/${jobId}/verify`)).status).toBe(202);
    const late = await pollKind(agent, 'verify.comment');
    await start(agent, late);
    const second = await resolveNotPosted(ws, jobId);
    expect(await jobRow(late.id)).toMatchObject({ state: 'started', cancel_requested: true });
    expect(await reservationState(jobId)).toBe('released');

    expect((await result(agent, late, { status: 'succeeded', output: { found: true, commentUrl: 'https://www.facebook.com/c/found' } })).status).toBe(200);
    expect(await leadRow(leadId)).toMatchObject({ status: 'verified', post_attempt: 2, post_job_id: jobId });
    expect(await jobRow(second.jobId)).toMatchObject({ state: 'cancelled', error: { code: 'INTERRUPTED' } });
    expect(await reservationState(second.jobId)).toBe('released');
    expect(await reservationState(jobId)).toBe('used');
    const { rows } = await su.query<{ job_id: string; verified: boolean }>('select job_id, verified_at is not null as verified from posted_comments where lead_id = $1', [
      leadId,
    ]);
    expect(rows).toEqual([{ job_id: jobId, verified: true }]);
  });

  it('a late success after the retry was cancelled and the lead drafted again: the lead is posted, its attempt count stays', async () => {
    const ws = await newWorkspace('outreach-late-after-cancel');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId, write } = await secondAttempt(ws, agent, account);
    const second = await resolveNotPosted(ws, jobId);
    // The retry waits past its deadline: the reaper cancels it and the lead is drafted again.
    await su.query(`update budget_reservations set slot_at = now() - interval '25 hours' where job_id = $1`, [second.jobId]);
    await hub.app.get(AgentReaper).reap();
    expect(await jobRow(second.jobId)).toMatchObject({ state: 'cancelled' });
    expect(await leadRow(leadId)).toMatchObject({ status: 'drafted', post_attempt: 2, post_job_id: second.jobId });

    expect((await result(agent, write, { status: 'succeeded', output: { commentUrl: 'https://www.facebook.com/c/first' } })).status).toBe(200);
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted', post_attempt: 2, post_job_id: jobId });
    expect(await reservationState(jobId)).toBe('used');
    const { lead } = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${leadId}`);
    expect(lead.post).toMatchObject({ jobId, attempt: 1, state: 'posted' });
  });

  it('a failed lead approved again gets a second attempt with its own key and a new slot', async () => {
    const ws = await newWorkspace('outreach-reapprove');
    await daytime(ws);
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const first = await approved(ws, account);
    await dueNow(first.jobId);
    const write = await pollKind(agent, 'write.comment');
    await start(agent, write);
    expect((await result(agent, write, { status: 'failed', error: { code: 'BAD_INPUT', message: 'no comment box', retryable: false } })).status).toBe(200);
    expect(await leadRow(first.leadId)).toMatchObject({ status: 'failed', post_attempt: 1 });
    expect(await reservationState(first.jobId)).toBe('released');

    const { rows } = await su.query<{ version: number }>('select version from leads where id = $1', [first.leadId]);
    const res = await approve(ws, { id: first.leadId, version: rows[0]!.version }, account);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Lead;
    expect(body.post).toMatchObject({ attempt: 2, state: 'scheduled' });
    const secondJobId = body.post!.jobId;
    expect(secondJobId).not.toBe(first.jobId);
    expect(await leadRow(first.leadId)).toMatchObject({ status: 'approved', post_attempt: 2, post_job_id: secondJobId });
    const [one, two] = [await jobRow(first.jobId), await jobRow(secondJobId)];
    expect(two.input.idempotencyKey).toBeDefined();
    expect(two.input.idempotencyKey).not.toBe(one.input.idempotencyKey);
    expect(await reservationState(secondJobId)).toBe('held');
    const { rows: slots } = await su.query<{ job_id: string; attempt: number }>('select job_id, attempt from budget_reservations where lead_id = $1 order by attempt', [
      first.leadId,
    ]);
    expect(slots).toEqual([
      { job_id: first.jobId, attempt: 1 },
      { job_id: secondJobId, attempt: 2 },
    ]);
  });
});

describe('dispatch timing', () => {
  it('writes held back while the agent was away are spread out again when it returns', async () => {
    const ws = await newWorkspace('outreach-burst');
    await daytime(ws);
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const writes: string[] = [];
    for (let i = 0; i < 5; i++) writes.push((await approved(ws, account)).jobId);
    // The agent was offline for hours: every slot is long past.
    await su.query(`update agent_jobs set not_before = now() - interval '3 hours' where id = any($1)`, [writes]);
    await su.query(`update budget_reservations set slot_at = now() - interval '3 hours' where job_id = any($1)`, [writes]);

    const firstWrite = await pollKind(agent, 'write.comment');
    await start(agent, firstWrite);
    expect((await result(agent, firstWrite, { status: 'succeeded', output: { commentUrl: 'https://www.facebook.com/c/1' } })).status).toBe(200);
    // The other four are not handed out in a burst: they wait, and the agent gets the check instead.
    await pollKind(agent, 'verify.comment');

    const { rows } = await su.query<{ id: string; state: string; not_before: Date; started_at: Date | null; slot_at: Date }>(
      `select j.id, j.state, j.not_before, j.started_at, r.slot_at from agent_jobs j join budget_reservations r on r.job_id = j.id
       where j.id = any($1) order by coalesce(j.started_at, j.not_before)`,
      [writes],
    );
    const waiting = rows.filter((r) => r.id !== firstWrite.id);
    expect(waiting).toHaveLength(4);
    const now = Date.now();
    for (const row of waiting) {
      expect(row.state).toBe('queued');
      expect(row.not_before.getTime()).toBeGreaterThan(now);
      expect(row.slot_at.getTime()).toBe(row.not_before.getTime());
    }
    const starts = [rows.find((r) => r.id === firstWrite.id)!.started_at!.getTime(), ...waiting.map((r) => r.not_before.getTime())].sort((a, b) => a - b);
    // Facebook: at least 15 minutes apart, at most 2 in any 60 minutes.
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(15 * MINUTE_MS);
    for (const from of starts) expect(starts.filter((t) => t >= from && t < from + HOUR_MS).length).toBeLessThanOrEqual(2);
    expect(await leadRow((await su.query<{ lead_id: string }>('select lead_id from budget_reservations where job_id = $1', [waiting[0]!.id])).rows[0]!.lead_id)).toMatchObject({
      status: 'approved',
    });
  });

  it('a queued write not started within 24 hours of its slot is cancelled by the reaper; its lead is drafted again', async () => {
    const ws = await newWorkspace('outreach-expired');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId } = await approved(ws, account);
    await su.query(`update budget_reservations set slot_at = now() - interval '23 hours' where job_id = $1`, [jobId]);
    await hub.app.get(AgentReaper).reap();
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued' });

    await su.query(`update budget_reservations set slot_at = now() - interval '25 hours' where job_id = $1`, [jobId]);
    await hub.app.get(AgentReaper).reap();
    expect(await jobRow(jobId)).toMatchObject({ state: 'cancelled', error: { code: 'INTERRUPTED' } });
    expect(await reservationState(jobId)).toBe('released');
    expect(await leadRow(leadId)).toMatchObject({ status: 'drafted', approved_by: null });
    const detail = await ws.owner.browser.getJson<{ events: { kind: string }[] }>(`/api/w/${ws.id}/leads/${leadId}`);
    expect(detail.events.map((e) => e.kind)).toContain('dispatch_cancelled');
  });
});

describe('approvals and the write budget', () => {
  it('without approval nothing is posted while auto-post is off; turning it on needs the ToS accepted', async () => {
    const ws = await newWorkspace('outreach-auto');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const lead = await seedLead(ws, { score: 0.95 });
    const autoPost = hub.app.get(AutoPoster);

    await autoPost.run();
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', post_job_id: null });
    expect(await writeJobs(ws)).toEqual([]);

    const settings = { activeHours: [0, 23], autoPost: { enabled: true, threshold: 0.9, accounts: [account] } };
    const refused = await call(ws, 'PUT', '/settings/outreach', settings);
    expect(refused.status).toBe(400);
    expect((await call(ws, 'PUT', '/settings/outreach', { ...settings, acceptTos: true })).status).toBe(200);
    // Saved again with auto-post on, the acceptance on record stands and is not asked for again.
    const again = await call(ws, 'PUT', '/settings/outreach', { ...settings, activeHours: [1, 23] });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ activeHours: [1, 23], autoPost: { enabled: true }, tosAcceptedBy: ws.owner.memberId });
    expect((await call(ws, 'PUT', '/settings/outreach', settings)).status).toBe(200);
    expect(await audits(ws, 'outreach.tos_accepted')).toEqual([expect.objectContaining({ actor_id: ws.owner.userId })]);

    await autoPost.run();
    expect(await leadRow(lead.id)).toMatchObject({ status: 'approved', post_attempt: 1, approved_by: null });
    expect(await audits(ws, 'lead.approved')).toEqual([expect.objectContaining({ actor_type: 'system', actor_id: 'auto', target: lead.id })]);
  });

  it('with the budget spent an approval is refused and no job is queued', async () => {
    const ws = await newWorkspace('outreach-exhausted');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    await setLimits(ws, account, { perHour: 1, perDay: 1, minGapMinutes: 1, jitterMinutes: 0 });
    // 09:00 in Ho Chi Minh City: one slot today, one tomorrow morning, none after within 24 h.
    clock = new Date('2026-11-26T02:00:00Z');
    await approved(ws, account);
    await approved(ws, account);
    const lead = await seedLead(ws);
    const res = await approve(ws, lead, account);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'BUDGET_EXHAUSTED' } });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', post_job_id: null });
    expect(await writeJobs(ws)).toHaveLength(2);
  });

  it('a Facebook comment with a line break is refused at approval: Enter would send it half typed', async () => {
    const ws = await newWorkspace('outreach-line-break');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const lead = await seedLead(ws, { draft: 'Chào bạn,\nbạn cần app gì?' });
    const refused = await approve(ws, lead, account);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: 'BAD_INPUT', message: expect.stringContaining('single paragraph') } });
    const edited = await call(ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account, text: 'Chào bạn,\r bạn cần app gì?' });
    expect(edited.status).toBe(400);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', post_job_id: null });
    expect(await writeJobs(ws)).toEqual([]);

    const fixed = await call(ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account, text: 'Chào bạn, bạn cần app gì?' });
    expect(fixed.status).toBe(200);
    expect(await writeJobs(ws)).toHaveLength(1);
  });

  it('auto-post skips a draft with a line break until the draft changes, and posts the others', async () => {
    const ws = await newWorkspace('outreach-auto-line-break');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const settings = { activeHours: [0, 23], autoPost: { enabled: true, threshold: 0.5, accounts: [account] }, acceptTos: true };
    expect((await call(ws, 'PUT', '/settings/outreach', settings)).status).toBe(200);
    const broken = await seedLead(ws, { score: 0.99, draft: 'Chào bạn,\nbạn cần app gì?' });
    const clean = await seedLead(ws, { score: 0.9 });

    expect(await hub.app.get(AutoPoster).run()).toEqual({ approved: 1, skipped: 1, failed: 0 });
    expect(await leadRow(broken.id)).toMatchObject({ status: 'drafted', post_job_id: null });
    expect(await leadRow(clean.id)).toMatchObject({ status: 'approved' });
    const { rows } = await su.query<{ reason: string }>('select reason from auto_post_skips where lead_id = $1', [broken.id]);
    expect(rows).toEqual([{ reason: expect.stringContaining('single paragraph') }]);
    // Not tried again on the next tick.
    expect(await hub.app.get(AutoPoster).run()).toEqual({ approved: 0, skipped: 0, failed: 0 });
  });

  it('ten approvals are spread out: every slot at least the minimum gap from the others', async () => {
    const ws = await newWorkspace('outreach-spread');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    await setLimits(ws, account, { perHour: 10, perDay: 50, minGapMinutes: 15, jitterMinutes: 10 });
    clock = new Date('2026-11-26T02:00:00Z');
    for (let i = 0; i < 10; i++) await approved(ws, account);

    const slots = (await writeJobs(ws)).map((j) => j.not_before.getTime());
    expect(slots).toHaveLength(10);
    expect(slots[0]).toBe(clock.getTime());
    for (let i = 1; i < slots.length; i++) expect(slots[i]! - slots[i - 1]!).toBeGreaterThanOrEqual(15 * MINUTE_MS);
    const budgets = await ws.owner.browser.getJson<OutreachBudgetList>(`/api/w/${ws.id}/outreach/budgets`);
    expect(budgets.items[0]).toMatchObject({ accountId: account, custom: true, usedToday: 10, rampUpUntil: null });
    const page = await ws.owner.browser.getJson<OutreachPage>(`/api/w/${ws.id}/outreach?state=scheduled&perPage=4`);
    expect(page).toMatchObject({ total: 10, page: 1, perPage: 4 });
    expect(page.items).toHaveLength(4);
    const rest = await Promise.all([2, 3].map((n) => ws.owner.browser.getJson<OutreachPage>(`/api/w/${ws.id}/outreach?state=scheduled&perPage=4&page=${n}`)));
    expect(new Set([...page.items, ...rest.flatMap((r) => r.items)].map((p) => p.jobId)).size).toBe(10);
  });

  it('pages the attempts with a total that counts only the rows it can show', async () => {
    const ws = await newWorkspace('outreach-pages');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    await setLimits(ws, account, { perHour: 10, perDay: 50, minGapMinutes: 15, jitterMinutes: 10 });
    clock = new Date('2026-11-26T02:00:00Z');
    for (let i = 0; i < 5; i++) await approved(ws, account);
    const list = (query: string) => ws.owner.browser.getJson<OutreachPage>(`/api/w/${ws.id}/outreach${query}`);

    const first = await list('?perPage=2');
    expect(first).toMatchObject({ total: 5, page: 1, perPage: 2 });
    const pages = [first, await list('?perPage=2&page=2'), await list('?perPage=2&page=3')];
    expect(new Set(pages.flatMap((p) => p.items.map((i) => i.jobId))).size).toBe(5);
    const bySlot = (await writeJobs(ws)).map((j) => j.id);
    expect((await list('?sort=notBefore.asc')).items.map((i) => i.jobId)).toEqual(bySlot);
    expect((await list('?sort=notBefore.desc')).items.map((i) => i.jobId)).toEqual(bySlot.toReversed());
    expect((await list('?state=scheduled,posted')).total).toBe(5);
    expect(await list('?state=failed')).toMatchObject({ items: [], total: 0 });
    expect((await list(`?accountId=${account}`)).total).toBe(5);

    // A job whose input the hub did not write is not shown, and not counted either.
    await su.query(`update agent_jobs set input = '{}'::jsonb where id = $1`, [bySlot[0]]);
    const shown = await list('');
    expect(shown.total).toBe(4);
    expect(shown.items.map((i) => i.jobId)).not.toContain(bySlot[0]);
    expect((await list('?perPage=2&page=2')).items).toHaveLength(2);
    expect(await list('?perPage=2&page=3')).toEqual({ items: [], total: 4, page: 3, perPage: 2 });

    for (const query of ['cursor=abc', 'limit=4', 'sort=handle.asc', 'state=bogus', 'perPage=101']) {
      expect((await call(ws, 'GET', `/outreach?${query}`)).status).toBe(400);
    }
  });

  it('approved at 23:30 the comment is scheduled for 08:00 the next morning, workspace time', async () => {
    const ws = await newWorkspace('outreach-night');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    // 23:30 on 26 November in Ho Chi Minh City (UTC+7).
    clock = new Date('2026-11-26T16:30:00Z');
    const { jobId } = await approved(ws, account);
    expect((await jobRow(jobId)).not_before.toISOString()).toBe('2026-11-27T01:00:00.000Z');
  });

  it('two leads on one post get one comment', async () => {
    const ws = await newWorkspace('outreach-same-post');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const url = `https://www.facebook.com/shop/posts/${randomUUID()}`;
    const first = await seedLead(ws, { url });
    const second = await seedLead(ws, { url });
    const results = await Promise.all([approve(ws, first, account), approve(ws, second, account)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const refused = results.find((r) => r.status === 409)!;
    expect(await refused.json()).toMatchObject({ error: { code: 'DUPLICATE' } });
    expect(await writeJobs(ws)).toHaveLength(1);
  });

  it('in ramp-up an account gets half its limits and is skipped by auto-post', async () => {
    const ws = await newWorkspace('outreach-ramp');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    // 08:00 local: facebook allows 2 an hour and 8 a day, halved to 1 and 4.
    clock = new Date('2026-11-26T01:00:00Z');
    for (let i = 0; i < 5; i++) await approved(ws, account);
    const slots = (await writeJobs(ws)).map((j) => j.not_before.getTime());
    const nextMorning = new Date('2026-11-27T01:00:00Z').getTime();
    expect(slots.filter((t) => t < nextMorning)).toHaveLength(4);
    for (let i = 1; i < 4; i++) expect(slots[i]! - slots[i - 1]!).toBeGreaterThanOrEqual(HOUR_MS);
    expect(slots[4]).toBe(nextMorning);

    const budgets = await ws.owner.browser.getJson<OutreachBudgetList>(`/api/w/${ws.id}/outreach/budgets`);
    expect(budgets.items[0]).toMatchObject({ limits: { perHour: 2, perDay: 8 }, rampUpUntil: expect.any(String), autoPostBlocked: 'ramp_up' });

    clock = null;
    expect(
      (await call(ws, 'PUT', '/settings/outreach', { activeHours: [0, 23], autoPost: { enabled: true, threshold: 0.5, accounts: [account] }, acceptTos: true }))
        .status,
    ).toBe(200);
    const lead = await seedLead(ws, { score: 0.99 });
    await hub.app.get(AutoPoster).run();
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', post_job_id: null });
  });

  it('keeps a revoked agent while a write of it is unresolved, and deletes it once someone resolved it', async () => {
    const ws = await newWorkspace('outreach-delete-unknown');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { jobId } = await unknownWrite(ws, agent, account);
    expect(await reservationState(jobId)).toBe('held');
    expect((await call(ws, 'POST', `/agents/${agent.agentId}/revoke`)).status).toBe(204);

    const refused = await call(ws, 'DELETE', `/agents/${agent.agentId}`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'CONFLICT', message: expect.stringContaining('unresolved') } });
    expect((await unknownPosts(ws)).items.map((item) => item.post.jobId)).toContain(jobId);

    expect((await call(ws, 'POST', `/outreach/unknown/${jobId}/resolve`, { outcome: 'posted', commentUrl: 'https://www.facebook.com/c/9' })).status).toBe(200);
    expect((await call(ws, 'DELETE', `/agents/${agent.agentId}`)).status).toBe(204);
    expect((await su.query('select 1 from agent_jobs where id = $1', [jobId])).rowCount).toBe(0);
  });
});

describe('a comment of the account already on the post', () => {
  const DUPLICATE = { code: 'DUPLICATE', message: 'the account already commented on this post', retryable: false } as const;

  it('the attempt fails with DUPLICATE and gives its slot back; the lead is posted and cannot be approved again', async () => {
    const ws = await newWorkspace('outreach-already-there');
    await daytime(ws);
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const text = `Chào bạn, mã ${randomUUID()}`;
    const { leadId, jobId } = await approved(ws, account, { draft: text, authorKey: 'facebook:lan' });
    await dueNow(jobId);
    const write = await pollKind(agent, 'write.comment');
    await start(agent, write);
    expect((await result(agent, write, { status: 'failed', error: DUPLICATE })).status).toBe(200);

    expect(await jobRow(jobId)).toMatchObject({ state: 'failed', error: { code: 'DUPLICATE' } });
    expect(await reservationState(jobId)).toBe('released');
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted', post_attempt: 1, post_job_id: jobId });
    const { rows } = await su.query('select job_id, comment_url, text, author_key from posted_comments where lead_id = $1', [leadId]);
    expect(rows).toEqual([{ job_id: jobId, comment_url: null, text, author_key: 'facebook:lan' }]);
    const detail = await ws.owner.browser.getJson<LeadDetail & { events: { kind: string }[] }>(`/api/w/${ws.id}/leads/${leadId}`);
    expect(detail.events.map((e) => e.kind)).toContain('posted');
    expect(detail.lead.post).toMatchObject({ jobId, state: 'failed', error: { code: 'DUPLICATE' } });
    expect(await audits(ws, 'outreach.double_post')).toEqual([]);

    // Approving it again is refused: a posted lead has nothing left to approve.
    const { rows: version } = await su.query<{ version: number }>('select version from leads where id = $1', [leadId]);
    const again = await approve(ws, { id: leadId, version: version[0]!.version }, account);
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    expect(await writeJobs(ws)).toHaveLength(1);
    // The author cooldown counts the comment that was already there.
    const sameAuthor = await approve(ws, await seedLead(ws, { authorKey: 'facebook:lan' }), account);
    expect(sameAuthor.status).toBe(409);
    expect(await sameAuthor.json()).toMatchObject({ error: { code: 'DUPLICATE' } });
  });

  it('a late DUPLICATE for an unknown write posts the lead as well', async () => {
    const ws = await newWorkspace('outreach-late-already-there');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId, write } = await unknownWrite(ws, agent, account);
    expect(await leadRow(leadId)).toMatchObject({ status: 'unknown' });
    expect((await result(agent, write, { status: 'failed', error: DUPLICATE })).status).toBe(200);
    expect(await leadRow(leadId)).toMatchObject({ status: 'posted', post_job_id: jobId });
    expect(await reservationState(jobId)).toBe('released');
    const { rows } = await su.query('select comment_url from posted_comments where lead_id = $1', [leadId]);
    expect(rows).toEqual([{ comment_url: null }]);
  });
});

describe('ramp-up switch', () => {
  it('with ramp-up off a new account posts at its full limits and auto-post uses it; the change is audited', async () => {
    const ws = await newWorkspace('outreach-ramp-off');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const res = await call(ws, 'PUT', `/outreach/budgets/${account}`, { limits: null, rampUp: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rampUp: false, rampUpUntil: null, custom: false, autoPostBlocked: null });
    expect(await audits(ws, 'outreach.write_limits_updated')).toEqual([
      expect.objectContaining({ target: account, metadata: expect.objectContaining({ rampUp: { before: true, after: false } }) }),
    ]);

    // 08:00 local: facebook's full 2 an hour, not the ramped 1.
    clock = new Date('2026-11-26T01:00:00Z');
    for (let i = 0; i < 3; i++) await approved(ws, account);
    const slots = (await writeJobs(ws)).map((j) => j.not_before.getTime());
    expect(slots[1]! - slots[0]!).toBeLessThan(HOUR_MS);

    clock = null;
    expect(
      (await call(ws, 'PUT', '/settings/outreach', { activeHours: [0, 23], autoPost: { enabled: true, threshold: 0.5, accounts: [account] }, acceptTos: true }))
        .status,
    ).toBe(200);
    const lead = await seedLead(ws, { score: 0.99 });
    await hub.app.get(AutoPoster).run();
    expect(await leadRow(lead.id)).toMatchObject({ status: 'approved', approved_by: null });
  });

  it('a PUT without rampUp keeps the switch; turning it back on with the defaults restores the ramp-up', async () => {
    const ws = await newWorkspace('outreach-ramp-keep');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const budget = async (body: unknown) => {
      const res = await call(ws, 'PUT', `/outreach/budgets/${account}`, body);
      expect(res.status).toBe(200);
      return (await res.json()) as OutreachBudgetList['items'][number];
    };
    expect(await budget({ limits: null })).toMatchObject({ rampUp: true, rampUpUntil: expect.any(String) });
    expect(await budget({ limits: null, rampUp: false })).toMatchObject({ rampUp: false, rampUpUntil: null });
    const limits = { perHour: 3, perDay: 9, minGapMinutes: 10, jitterMinutes: 0 };
    expect(await budget({ limits })).toMatchObject({ rampUp: false, custom: true, limits });
    expect(await budget({ limits: null })).toMatchObject({ rampUp: false, custom: false, rampUpUntil: null });
    expect(await budget({ limits: null, rampUp: true })).toMatchObject({ rampUp: true, custom: false, rampUpUntil: expect.any(String) });
    const { rows } = await su.query('select 1 from write_limits where account_id = $1', [account]);
    expect(rows).toEqual([]);
  });
});

describe('posting switch on the agent', () => {
  it('with posting off an approval is refused with WRITES_OFF and rolled back; an unassigned account is refused as offline first', async () => {
    const ws = await newWorkspace('outreach-writes-off-approve');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    expect(await poll(agent, false)).toBeNull();
    const lead = await seedLead(ws);

    let res = await approve(ws, lead, account);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'WRITES_OFF', message: expect.stringContaining('gomfeed writes on') } });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', post_attempt: 0, post_job_id: null, approved_by: null });
    expect(await writeJobs(ws)).toEqual([]);
    const { rows } = await su.query('select 1 from budget_reservations where workspace_id = $1', [ws.id]);
    expect(rows).toEqual([]);

    await su.query('update social_accounts set agent_id = null, profile = null where id = $1', [account]);
    res = await approve(ws, lead, account);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'AGENT_OFFLINE' } });
  });

  it('a write approved before posting was turned off waits queued with its slot, and is taken once it is back on', async () => {
    const ws = await newWorkspace('outreach-writes-off-claim');
    await daytime(ws);
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId } = await approved(ws, account);
    await dueNow(jobId);

    expect(await poll(agent, false)).toBeNull();
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued', error: null });
    expect(await reservationState(jobId)).toBe('held');
    expect(await leadRow(leadId)).toMatchObject({ status: 'approved' });

    expect((await pollKind(agent, 'write.comment')).id).toBe(jobId);
  });

  it('auto-post leaves the leads of an account whose agent has posting off for later, without skipping them', async () => {
    const ws = await newWorkspace('outreach-writes-off-auto');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    const settings = { activeHours: [0, 23], autoPost: { enabled: true, threshold: 0.5, accounts: [account] }, acceptTos: true };
    expect((await call(ws, 'PUT', '/settings/outreach', settings)).status).toBe(200);
    const lead = await seedLead(ws, { score: 0.9 });
    expect(await poll(agent, false)).toBeNull();

    expect(await hub.app.get(AutoPoster).run()).toEqual({ approved: 0, skipped: 0, failed: 1 });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', post_job_id: null });
    const { rows } = await su.query('select 1 from auto_post_skips where lead_id = $1', [lead.id]);
    expect(rows).toEqual([]);

    // Turned back on: the same lead is approved on the next tick.
    expect(await poll(agent)).toBeNull();
    expect(await hub.app.get(AutoPoster).run()).toEqual({ approved: 1, skipped: 0, failed: 0 });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'approved' });
  });
});

describe('circuit breaker', () => {
  async function checkpointOnRead(ws: Workspace, agent: TestAgent, account: string, beforeResult: () => Promise<void> = async () => {}) {
    const res = await call(ws, 'POST', `/accounts/${account}/test-read`, { feed: { source: 'facebook.feed' }, limit: 5 });
    expect(res.status).toBe(201);
    const read = await pollKind(agent, 'read.feed');
    await start(agent, read);
    await beforeResult();
    const failed = await result(agent, read, { status: 'failed', error: { code: 'CHECKPOINT', message: 'checkpoint', retryable: false } });
    expect(failed.status).toBe(200);
  }

  it('a checkpoint cancels the queued writes of the account, all eight slots go back and the leads are drafted again', async () => {
    const ws = await newWorkspace('outreach-breaker');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent, { aged: true });
    await setLimits(ws, account, { perHour: 10, perDay: 50, minGapMinutes: 1, jitterMinutes: 0 });
    const writes: { leadId: string; jobId: string }[] = [];
    const events = await openEvents(ws.owner.browser, ws.id);
    try {
      await checkpointOnRead(ws, agent, account, async () => {
        for (let i = 0; i < 8; i++) writes.push(await approved(ws, account));
      });
      let alert: { type: string; alert?: string; accountId?: string } | null = null;
      while (alert === null) {
        const event = await events.nextData<{ type: string; alert?: string; accountId?: string }>();
        if (event === null) break;
        if (event.type === 'account.alert') alert = event;
      }
      expect(alert).toMatchObject({ accountId: account, alert: 'locked' });
    } finally {
      await events.cancel();
    }

    for (const { leadId, jobId } of writes) {
      expect(await jobRow(jobId)).toMatchObject({ state: 'cancelled', error: { code: 'CHECKPOINT' } });
      expect(await reservationState(jobId)).toBe('released');
      expect(await leadRow(leadId)).toMatchObject({ status: 'drafted', approved_by: null });
    }
    const budgets = await ws.owner.browser.getJson<OutreachBudgetList>(`/api/w/${ws.id}/outreach/budgets`);
    expect(budgets.items[0]).toMatchObject({ usedToday: 0, lockedUntil: expect.any(String) });
    expect(await audits(ws, 'social_account.locked')).toEqual([
      expect.objectContaining({ actor_type: 'system', actor_id: 'circuit_breaker', target: account, metadata: expect.objectContaining({ cancelledWrites: 8, lockHours: 6 }) }),
    ]);
  });

  it('a checkpoint while reading locks the account for six hours and no write is dispatched meanwhile', async () => {
    const ws = await newWorkspace('outreach-read-checkpoint');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    await checkpointOnRead(ws, agent, account);

    const { rows } = await su.query<{ hours: number }>(
      'select extract(epoch from locked_until - locked_at) / 3600 as hours from account_health where social_account_id = $1',
      [account],
    );
    expect(Number(rows[0]!.hours)).toBeCloseTo(6, 3);
    const lead = await seedLead(ws);
    const refused = await approve(ws, lead, account);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'CHECKPOINT' } });

    // A write queued before the lock took effect waits for the lock to end: not handed out, not cancelled.
    await daytime(ws);
    await su.query(`update account_health set locked_until = null where social_account_id = $1`, [account]);
    const { leadId, jobId } = await approved(ws, account);
    await su.query(`update account_health set locked_until = now() + interval '6 hours' where social_account_id = $1`, [account]);
    await dueNow(jobId);
    expect(await poll(agent)).toBeNull();
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued' });
    expect(await reservationState(jobId)).toBe('held');
    expect(await leadRow(leadId)).toMatchObject({ status: 'approved' });

    await su.query(`update account_health set locked_until = now() - interval '1 second' where social_account_id = $1`, [account]);
    expect((await pollKind(agent, 'write.comment')).id).toBe(jobId);
  });

  it('a check of an unknown write waits while the account is locked, and runs once the lock ends', async () => {
    const ws = await newWorkspace('outreach-verify-locked');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { jobId } = await unknownWrite(ws, agent, account);
    await su.query(
      `insert into account_health (social_account_id, workspace_id, locked_until, locked_at) values ($1, $2, now() + interval '6 hours', now())
       on conflict (social_account_id) do update set locked_until = excluded.locked_until, locked_at = excluded.locked_at`,
      [account, ws.id],
    );
    expect(await poll(agent)).toBeNull();
    const { rows } = await su.query<{ id: string; state: string }>(`select id, state from agent_jobs where parent_job_id = $1`, [jobId]);
    expect(rows).toEqual([expect.objectContaining({ state: 'queued' })]);

    await su.query(`update account_health set locked_until = now() - interval '1 second' where social_account_id = $1`, [account]);
    expect((await pollKind(agent, 'verify.comment')).id).toBe(rows[0]!.id);
  });
});

describe('rest of a whole machine', () => {
  const feedOf = { facebook: 'facebook.feed', threads: 'threads.feed', instagram: 'instagram.explore' } as const;

  /** A read of the account, started on the agent and not reported yet. */
  async function startedRead(ws: Workspace, agent: TestAgent, account: string, platform: keyof typeof feedOf): Promise<Job> {
    const res = await call(ws, 'POST', `/accounts/${account}/test-read`, { feed: { source: feedOf[platform] }, limit: 5 });
    if (res.status !== 201) throw new Error(`test-read → ${res.status}: ${await res.text()}`);
    const job = await pollKind(agent, 'read.feed');
    await start(agent, job);
    return job;
  }

  async function checkpoint(agent: TestAgent, job: Job): Promise<void> {
    const res = await result(agent, job, { status: 'failed', error: { code: 'CHECKPOINT', message: 'checkpoint', retryable: false } });
    if (res.status !== 200) throw new Error(`result → ${res.status}: ${await res.text()}`);
  }

  /** A workspace whose agent holds a facebook, a threads and an instagram account. */
  async function machine(label: string) {
    const ws = await newWorkspace(label);
    await daytime(ws);
    const agent = await enrollAgent(ws);
    const facebook = await createAccount(ws, agent, { aged: true });
    const threads = await createAccount(ws, agent, { aged: true, platform: 'threads' });
    const instagram = await createAccount(ws, agent, { aged: true, platform: 'instagram' });
    return { ws, agent, facebook, threads, instagram };
  }

  async function restNow(m: Awaited<ReturnType<typeof machine>>): Promise<void> {
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.threads, 'threads'));
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.instagram, 'instagram'));
  }

  const restRow = async (agent: TestAgent) =>
    (
      await su.query<{ hours: number; accounts: number; cleared_at: Date | null; rest_until: Date }>(
        'select extract(epoch from rest_until - started_at)::float8 / 3600 as hours, accounts, cleared_at, rest_until from agent_rests where agent_id = $1',
        [agent.agentId],
      )
    ).rows[0];
  const endRestAt = (agent: TestAgent, interval: string) => su.query(`update agent_rests set rest_until = now() + $2::interval where agent_id = $1`, [agent.agentId, interval]);
  const agentOf = async (ws: Workspace, agent: TestAgent) =>
    (await ws.owner.browser.getJson<AgentList>(`/api/w/${ws.id}/agents`)).items.find((a) => a.id === agent.agentId)!;

  it.each([
    ['14 minutes', true],
    ['16 minutes', false],
  ])('a second account asked to verify itself %s after the first: rests %s', async (gap, rests) => {
    const m = await machine('rest-window');
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.threads, 'threads'));
    expect(await restRow(m.agent)).toBeUndefined();
    await su.query(`update account_health set locked_at = now() - $2::interval where social_account_id = $1`, [m.threads, gap]);
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.instagram, 'instagram'));
    if (rests) expect(await restRow(m.agent)).toMatchObject({ hours: 2, accounts: 2, cleared_at: null });
    else expect(await restRow(m.agent)).toBeUndefined();
  });

  it('one account asked twice does not make the machine rest, and a rate limit counts for nothing', async () => {
    const m = await machine('rest-same-account');
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.threads, 'threads'));
    expect((await call(m.ws, 'POST', `/accounts/${m.threads}/unlock`)).status).toBe(204);
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.threads, 'threads'));
    const limited = await startedRead(m.ws, m.agent, m.instagram, 'instagram');
    expect((await result(m.agent, limited, { status: 'failed', error: { code: 'RATE_LIMITED', message: 'slow down', retryable: false } })).status).toBe(200);
    expect(await restRow(m.agent)).toBeUndefined();
  });

  it('two checkpoints reported at the same moment start one rest, told once', async () => {
    for (let round = 0; round < 5; round++) {
      const m = await machine(`rest-race-${round}`);
      const jobs = [await startedRead(m.ws, m.agent, m.threads, 'threads'), await startedRead(m.ws, m.agent, m.instagram, 'instagram')];
      await Promise.all(jobs.map((job) => checkpoint(m.agent, job)));
      expect(await restRow(m.agent)).toMatchObject({ accounts: 2 });
      expect(await audits(m.ws, 'agent.rest_started')).toHaveLength(1);
    }
  });

  it('the checkpoint counts for the machine that ran the job, not for the one the account moved to', async () => {
    const m = await machine('rest-moved');
    const other = await enrollAgent(m.ws);
    const reading = await startedRead(m.ws, m.agent, m.threads, 'threads');
    expect((await call(m.ws, 'PATCH', `/accounts/${m.threads}`, { assignment: { agentId: other.agentId, profile: PROFILE } })).status).toBe(204);
    // The move asked the job to stop; had it, the failure would be run again on the new machine instead of recorded.
    await su.query('update agent_jobs set cancel_requested = false where id = $1', [reading.id]);
    await checkpoint(m.agent, reading);
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.instagram, 'instagram'));
    expect(await restRow(m.agent)).toMatchObject({ accounts: 2 });
    expect(await restRow(other)).toBeUndefined();
  });

  it('a resting machine takes no job, says so, and leaves other machines alone', async () => {
    const m = await machine('rest-quiet');
    const other = await enrollAgent(m.ws);
    const elsewhere = await createAccount(m.ws, other, { aged: true });
    const stranger = await machine('rest-stranger');
    const queued = (await (await call(m.ws, 'POST', `/accounts/${m.facebook}/test-read`, { feed: { source: 'facebook.feed' }, limit: 5 })).json()) as { jobId: string };
    await su.query(`update agent_jobs set not_before = now() + interval '1 hour' where id = $1`, [queued.jobId]);
    await restNow(m);
    await dueNow(queued.jobId);
    expect(await poll(m.agent)).toBeNull();
    expect(await jobRow(queued.jobId)).toMatchObject({ state: 'queued' });

    const refused = await call(m.ws, 'POST', `/accounts/${m.facebook}/test-read`, { feed: { source: 'facebook.feed' }, limit: 5 });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'AGENT_RESTING' } });
    const guard = await hub.app.get(AgentAccess).inTenant(m.ws.id, () => hub.app.get(SocialAccounts).readGuard(m.facebook));
    const until = (await restRow(m.agent))!.rest_until.getTime();
    expect(guard).toMatchObject({ ok: false, reason: 'resting', code: 'AGENT_RESTING' });
    const retryAt = (guard as { retryAt: Date }).retryAt.getTime();
    expect(retryAt).toBeGreaterThanOrEqual(until);
    expect(retryAt).toBeLessThanOrEqual(until + 20 * MINUTE_MS);

    expect((await agentOf(m.ws, m.agent)).rest).toEqual({ until: new Date(until).toISOString(), accounts: 2 });
    expect((await agentOf(m.ws, other)).rest).toBeNull();
    const accounts = await m.ws.owner.browser.getJson<SocialAccountList>(`/api/w/${m.ws.id}/accounts`);
    expect(accounts.items.find((a) => a.id === m.facebook)?.assignment?.restsUntil).toBe(new Date(retryAt).toISOString());
    expect(accounts.items.find((a) => a.id === elsewhere)?.assignment?.restsUntil).toBeNull();
    // The account that was never asked to verify is not locked: only its machine rests.
    expect(accounts.items.find((a) => a.id === m.facebook)?.health).toMatchObject({ lockedUntil: null, strikes: 0 });

    await startedRead(m.ws, other, elsewhere, 'facebook');
    await startedRead(stranger.ws, stranger.agent, stranger.facebook, 'facebook');
  });

  it('a lead approved during the rest gets a slot after it', async () => {
    const m = await machine('rest-approve');
    await restNow(m);
    const { jobId } = await approved(m.ws, m.facebook);
    const until = (await restRow(m.agent))!.rest_until.getTime();
    expect((await jobRow(jobId)).not_before.getTime()).toBeGreaterThanOrEqual(until);
    const budgets = await m.ws.owner.browser.getJson<OutreachBudgetList>(`/api/w/${m.ws.id}/outreach/budgets`);
    const budget = budgets.items.find((b) => b.accountId === m.facebook)!;
    expect(budget.lockedUntil).toBeNull();
    expect(Date.parse(budget.nextSlotAt!)).toBeGreaterThanOrEqual(until);
  });

  it('a comment waiting on a healthy account keeps its slot through the rest and is posted after it, even when it is a day late by then', async () => {
    const m = await machine('rest-late-write');
    const { leadId, jobId } = await approved(m.ws, m.facebook);
    const second = await approved(m.ws, m.facebook);
    // Neither is due before the rest starts.
    await su.query(`update agent_jobs set not_before = now() + interval '1 hour' where id = any($1)`, [[jobId, second.jobId]]);
    await su.query(`update budget_reservations set slot_at = now() - interval '23 hours' where job_id = any($1)`, [[jobId, second.jobId]]);
    await restNow(m);
    await dueNow(jobId);
    await dueNow(second.jobId);
    // An hour into the rest the slot is a day old.
    await su.query(`update budget_reservations set slot_at = now() - interval '24 hours 30 minutes' where job_id = any($1)`, [[jobId, second.jobId]]);
    await hub.app.get(AgentReaper).reap();
    expect(await poll(m.agent)).toBeNull();
    expect(await reservationState(jobId)).toBe('held');
    expect(await leadRow(leadId)).toMatchObject({ status: 'approved' });

    // The rest just ended: the account starts a few minutes later, at a time of its own.
    await endRestAt(m.agent, '-1 second');
    await hub.app.get(AgentReaper).reap();
    const first = await poll(m.agent);
    if (first === null) {
      expect((await jobRow(jobId)).not_before.getTime()).toBeLessThanOrEqual(Date.now() + 20 * MINUTE_MS);
      await endRestAt(m.agent, '-21 minutes');
      await dueNow(jobId);
      expect((await pollKind(m.agent, 'write.comment')).id).toBe(jobId);
    } else expect(first.id).toBe(jobId);
    // The other one keeps its distance from the first instead of following at once.
    const posting = { id: jobId, leaseToken: await leaseTokenOf(jobId) } as Job;
    await start(m.agent, posting);
    expect((await result(m.agent, posting, { status: 'succeeded', output: { commentUrl: null } })).status).toBe(200);
    await su.query(`update agent_jobs set not_before = now() + interval '1 hour' where parent_job_id = $1`, [jobId]);
    await dueNow(second.jobId);
    expect(await poll(m.agent)).toBeNull();
    expect(await jobRow(second.jobId)).toMatchObject({ state: 'queued' });
    expect((await jobRow(second.jobId)).not_before.getTime()).toBeGreaterThan(Date.now() + MINUTE_MS);
  });

  it('a check of an unknown write waits for the rest, and the list says until when', async () => {
    const m = await machine('rest-verify');
    const { jobId } = await unknownWrite(m.ws, m.agent, m.facebook);
    await su.query(`update agent_jobs set not_before = now() + interval '1 hour' where parent_job_id = $1`, [jobId]);
    expect((await unknownPosts(m.ws)).items[0]).toMatchObject({ checkWaitsUntil: null });
    await restNow(m);
    await su.query(`update agent_jobs set not_before = now() where parent_job_id = $1`, [jobId]);
    expect(await poll(m.agent)).toBeNull();
    const [waiting] = (await unknownPosts(m.ws)).items;
    expect(Date.parse(waiting!.checkWaitsUntil!)).toBeGreaterThanOrEqual((await restRow(m.agent))!.rest_until.getTime());
  });

  it('an admin ends the rest: the machine works at once; unlocking an account does not end it', async () => {
    const m = await machine('rest-cleared');
    expect((await call(m.ws, 'POST', `/agents/${m.agent.agentId}/end-rest`)).status).toBe(409);
    await restNow(m);
    expect((await call(m.ws, 'POST', `/accounts/${m.threads}/unlock`)).status).toBe(204);
    expect((await agentOf(m.ws, m.agent)).rest).not.toBeNull();
    expect((await call(m.ws, 'POST', `/agents/${m.agent.agentId}/end-rest`)).status).toBe(204);
    expect((await agentOf(m.ws, m.agent)).rest).toBeNull();
    expect(await audits(m.ws, 'agent.rest_cleared')).toEqual([expect.objectContaining({ actor_type: 'user', actor_id: m.ws.owner.userId, target: m.agent.agentId })]);
    await startedRead(m.ws, m.agent, m.facebook, 'facebook');
  });

  it('starting a rest never waits for the agent row, which a revoke holds while it waits for the job', async () => {
    const m = await machine('rest-lock-order');
    await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.threads, 'threads'));
    const reading = await startedRead(m.ws, m.agent, m.instagram, 'instagram');
    const revoking = await su.connect();
    try {
      await revoking.query('begin');
      await revoking.query('select 1 from agents where id = $1 for update', [m.agent.agentId]);
      await checkpoint(m.agent, reading);
      expect(await restRow(m.agent)).toMatchObject({ accounts: 2 });
    } finally {
      await revoking.query('rollback');
      revoking.release();
    }
  }, 15_000);

  it('a checkpoint reported while its machine is revoked or its accounts are moved aborts no transaction', async () => {
    for (let round = 0; round < 16; round++) {
      const m = await machine(`rest-deadlock-${round}`);
      const other = await enrollAgent(m.ws);
      await checkpoint(m.agent, await startedRead(m.ws, m.agent, m.threads, 'threads'));
      // Queued comments of the same account: the breaker cancels them while the change stops or moves
      // them. Stored before or after the read, so neither side can count on the order rows lie in.
      const queueComments = async () => {
        for (let i = 0; i < 3; i++) await approved(m.ws, m.facebook);
      };
      if (round % 4 >= 2) {
        await queueComments();
        await su.query(`update agent_jobs set not_before = now() + interval '1 hour' where social_account_id = $1 and state = 'queued'`, [m.facebook]);
      }
      const reading = await startedRead(m.ws, m.agent, m.facebook, 'facebook');
      if (round % 4 < 2) await queueComments();
      const change =
        round % 2 === 0
          ? call(m.ws, 'POST', `/agents/${m.agent.agentId}/revoke`)
          : call(m.ws, 'POST', '/accounts/assignments', { accountIds: [m.facebook, m.threads, m.instagram], agentId: other.agentId });
      const [reported, changed] = await Promise.all([
        result(m.agent, reading, { status: 'failed', error: { code: 'CHECKPOINT', message: 'checkpoint', retryable: false } }),
        change,
      ]);
      // A revoke that wins the race refuses the agent (401); neither side ever fails with a 500.
      expect([200, 401]).toContain(reported.status);
      expect(changed.status).toBeLessThan(300);
    }
  });
});

describe('writes waiting on an account', () => {
  it('deleting the account cancels its queued write and gives the slot back', async () => {
    const ws = await newWorkspace('outreach-account-deleted');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    const { leadId, jobId } = await approved(ws, account);
    expect((await call(ws, 'DELETE', `/accounts/${account}`)).status).toBe(204);
    expect(await jobRow(jobId)).toMatchObject({ state: 'cancelled' });
    expect(await reservationState(jobId)).toBe('released');
    expect(await leadRow(leadId)).toMatchObject({ status: 'drafted', approved_by: null });
  });

  it('an agent offline for 30 minutes with a write waiting raises one alert, audited', async () => {
    const ws = await newWorkspace('outreach-agent-offline');
    const agent = await enrollAgent(ws);
    const account = await createAccount(ws, agent);
    await approved(ws, account);
    await su.query(`update agents set last_seen_at = now() - interval '31 minutes' where id = $1`, [agent.agentId]);
    const reaper = hub.app.get(AgentReaper);
    await reaper.reap();
    await reaper.reap();
    expect(await audits(ws, 'agent.offline_alerted')).toEqual([
      expect.objectContaining({ actor_type: 'system', actor_id: 'reaper', target: agent.agentId, metadata: expect.objectContaining({ accountIds: [account] }) }),
    ]);
  });
});

describe('write budget list', () => {
  it('lists every account in the old shape without page, and pages, sorts and filters with page', async () => {
    const ws = await newWorkspace('budget-pages');
    const account = async (platform: string, handle: string) => {
      const res = await call(ws, 'POST', '/accounts', { platform, handle });
      if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
      return ((await res.json()) as { id: string }).id;
    };
    const fbB = await account('facebook', 'b-page');
    const fbA = await account('facebook', 'a-page');
    const reddit = await account('reddit', 'c-user');
    const get = (query: string) => ws.owner.browser.getJson<Record<string, unknown>>(`/api/w/${ws.id}/outreach/budgets${query}`);

    expect(Object.keys(await get('')).sort()).toEqual(['items']);
    expect(OutreachBudgetList.parse(await get('')).items.map((b) => b.accountId)).toEqual([fbA, fbB, reddit]);
    expect(OutreachBudgetList.parse(await get('?platform=reddit')).items.map((b) => b.accountId)).toEqual([reddit]);

    const page = OutreachBudgetPage.parse(await get('?page=1&perPage=2&sort=handle.desc'));
    expect(page).toMatchObject({ total: 3, page: 1, perPage: 2 });
    expect(page.items.map((b) => b.accountId)).toEqual([reddit, fbB]);
    expect(OutreachBudgetPage.parse(await get('?page=2&perPage=2&sort=handle.desc')).items.map((b) => b.accountId)).toEqual([fbA]);
    expect(OutreachBudgetPage.parse(await get('?page=1&platform=facebook'))).toMatchObject({ total: 2 });

    for (const bad of ['?sort=platform.asc', '?page=-1', '?platform=myspace', '?cursor=x']) {
      expect((await call(ws, 'GET', `/outreach/budgets${bad}`)).status, bad).toBe(400);
    }
  });
});
