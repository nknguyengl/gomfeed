import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  AgentList,
  AgentPage,
  ARTIFACT_MAX_BYTES,
  EnrollResponse,
  PollResponse,
  SocialAccountList,
  SocialAccountPage,
  type EnrollmentCreated,
  type Job,
  type LeaseResponse,
  type PresignResponse,
} from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AgentAccess } from '../../src/modules/agents/app/agent-access.ts';
import { AgentJobsService, type EnqueueJob } from '../../src/modules/agents/app/agent-jobs.ts';
import { AgentReaper } from '../../src/modules/agents/app/agent-reaper.ts';
import { APP_POOL } from '../../src/platform/nest/db-tokens.ts';
import { NotifyHub } from '../../src/platform/nest/notify-hub.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { createWorkspace, HUB_ORIGIN, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

const MIN_VERSION = '0.2.0';
const PROFILE = 'Default';

let hub: TestHub;
let systemPool: pg.Pool;

interface TestAgent {
  workspaceId: string;
  agentId: string;
  secret: string;
  hub: TestHub;
}

interface Workspace {
  owner: SignedUp;
  id: string;
}

const bearer = (agent: TestAgent, secret = agent.secret) => `Bearer ${agent.agentId}:${secret}`;

/** A request as the agent CLI sends it: bearer token, JSON body, no cookie and no Origin. */
async function agentCall(agent: TestAgent, pathname: string, json: unknown = {}, secret?: string): Promise<Response> {
  return fetch(new URL(pathname, agent.hub.url), {
    method: 'POST',
    headers: { authorization: bearer(agent, secret), 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
}

async function agentJson<T>(agent: TestAgent, pathname: string, json: unknown = {}): Promise<T> {
  const res = await agentCall(agent, pathname, json);
  if (res.status !== 200) throw new Error(`POST ${pathname} → ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function poll(agent: TestAgent, waitMs = 200, version = MIN_VERSION, writes = true): Promise<PollResponse> {
  return PollResponse.parse(await agentJson(agent, '/agent/v1/poll', { version, waitMs, writes }));
}

async function newWorkspace(label: string, target: TestHub = hub): Promise<Workspace> {
  const owner = await signUp(target, label);
  return { owner, id: await createWorkspace(owner.browser, label) };
}

async function addMember(ws: Workspace, label: string, role: string): Promise<SignedUp> {
  const member = await signUp(hub, label);
  expect((await ws.owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role, organizationId: ws.id })).status).toBe(200);
  const { rows } = await systemPool.query<{ id: string }>(`select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`, [ws.id, member.email]);
  expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: rows[0]!.id })).status).toBe(200);
  return member;
}

async function createEnrollment(ws: Workspace, ownerUserId?: string): Promise<EnrollmentCreated> {
  const res = await ws.owner.browser.post(`/api/w/${ws.id}/agents/enrollments`, ownerUserId ? { ownerUserId } : {});
  if (res.status !== 201) throw new Error(`enrollment → ${res.status}: ${await res.text()}`);
  return (await res.json()) as EnrollmentCreated;
}

async function enrollWith(target: TestHub, token: string, profiles = [PROFILE]): Promise<Response> {
  return fetch(new URL('/agent/v1/enroll', target.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, hostname: 'laptop-1', os: 'linux', version: MIN_VERSION, profiles }),
  });
}

async function enrollAgent(ws: Workspace, options: { ownerUserId?: string; profiles?: string[]; target?: TestHub } = {}): Promise<TestAgent> {
  const target = options.target ?? hub;
  const { token } = await createEnrollment(ws, options.ownerUserId);
  const res = await enrollWith(target, token, options.profiles);
  if (res.status !== 200) throw new Error(`enroll → ${res.status}: ${await res.text()}`);
  const body = EnrollResponse.parse(await res.json());
  return { workspaceId: body.workspaceId, agentId: body.agentId, secret: body.deviceSecret, hub: target };
}

async function createAccount(ws: Workspace, agent: TestAgent | null, platform = 'facebook', profile = PROFILE): Promise<string> {
  const res = await ws.owner.browser.post(`/api/w/${ws.id}/accounts`, {
    platform,
    handle: `handle-${randomUUID().slice(0, 8)}`,
    ...(agent ? { assignment: { agentId: agent.agentId, profile } } : {}),
  });
  if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

async function testRead(ws: Workspace, accountId: string): Promise<string> {
  const res = await ws.owner.browser.post(`/api/w/${ws.id}/accounts/${accountId}/test-read`, { feed: { source: 'facebook.feed' }, limit: 5 });
  if (res.status !== 201) throw new Error(`test-read → ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { jobId: string }).jobId;
}

/** Jobs the HTTP API cannot create yet (writes) go through the service, as later modules will. */
async function enqueue(agent: TestAgent, job: Omit<EnqueueJob, 'agentId' | 'profile'> & { profile?: string }): Promise<string> {
  const app = agent.hub.app;
  return app.get(AgentAccess).inTenant(agent.workspaceId, () =>
    app.get(AgentJobsService).enqueue({ profile: PROFILE, ...job, agentId: agent.agentId }),
  );
}

const writeComment = (agent: TestAgent) =>
  enqueue(agent, {
    kind: 'write.comment',
    input: { platform: 'facebook', url: 'https://www.facebook.com/groups/1/posts/2', text: 'Hello', idempotencyKey: randomUUID(), account: 'tester' },
  });

async function jobRow(id: string) {
  const { rows } = await systemPool.query<{
    state: string;
    attempt: number;
    lease_token: string | null;
    agent_id: string;
    profile: string;
    not_before_future: boolean;
    cancel_requested: boolean;
    error: { code: string } | null;
  }>(
    `select state, attempt, lease_token, agent_id, profile, not_before > now() as not_before_future, cancel_requested, error
     from agent_jobs where id = $1`,
    [id],
  );
  return rows[0]!;
}

/** Pretends the lease ran out without waiting LEASE_SECONDS. */
const expireLease = (jobId: string) => systemPool.query(`update agent_jobs set lease_until = now() - interval '1 second' where id = $1`, [jobId]);
const makeDue = (jobId: string) => systemPool.query(`update agent_jobs set not_before = now() where id = $1`, [jobId]);
const reap = () => hub.app.get(AgentReaper).reap();

/** Agent status signals of `agentId` written after `afterId`, oldest first. */
async function agentSignals(afterId: number, agentId: string): Promise<unknown[]> {
  return (await signalsAfter(systemPool, afterId, 'agent')).filter((s) => s.payload.agentId === agentId).map((s) => [s.severity, s.payload]);
}

async function auditActions(workspaceId: string): Promise<string[]> {
  const { rows } = await systemPool.query<{ action: string }>('select action from audit_log where workspace_id = $1 order by at', [workspaceId]);
  return rows.map((row) => row.action);
}

async function eventually(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const readOutput = { rows: [{ text: 'a post' }], warnings: [] };

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub({ env: { HUB_MIN_AGENT_VERSION: MIN_VERSION } });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('enrollment', () => {
  it('redeems a token once, shows it with a command, and audits both steps', async () => {
    const ws = await newWorkspace('enroll');
    const created = await createEnrollment(ws);
    expect(created.command).toBe(`gomfeed login --url '${HUB_ORIGIN}' --token`);
    expect(created.command).not.toContain(created.token);
    const first = await enrollWith(hub, created.token);
    expect(first.status).toBe(200);
    const enrolled = EnrollResponse.parse(await first.json());
    expect(enrolled.workspaceId).toBe(ws.id);

    const again = await enrollWith(hub, created.token);
    expect(again.status).toBe(401);
    expect(await auditActions(ws.id)).toEqual(expect.arrayContaining(['agent.enrollment_created', 'agent.enrolled']));
    const { rows } = await systemPool.query<{ hash: string }>('select hash from enrollment_tokens where workspace_id = $1', [ws.id]);
    expect(rows[0]!.hash).not.toContain(created.token);
  });

  it('refuses an expired token', async () => {
    const ws = await newWorkspace('expired');
    const created = await createEnrollment(ws);
    await systemPool.query(`update enrollment_tokens set expires_at = now() - interval '1 second' where id = $1`, [created.id]);
    expect((await enrollWith(hub, created.token)).status).toBe(401);
  });

  it('lists the agent online after a poll, with its profiles', async () => {
    const ws = await newWorkspace('listed');
    const agent = await enrollAgent(ws, { profiles: ['Work', 'Home'] });
    await poll(agent, 50);
    const list = await ws.owner.browser.getJson<{ items: { id: string; status: string; profiles: string[] }[]; minVersion: string }>(
      `/api/w/${ws.id}/agents`,
    );
    expect(list.minVersion).toBe(MIN_VERSION);
    expect(list.items).toEqual([expect.objectContaining({ id: agent.agentId, status: 'online', profiles: ['Home', 'Work'] })]);
  });
});

describe('agent authentication', () => {
  it('accepts only the bearer on /agent/v1 and only the session on /api/w', async () => {
    const ws = await newWorkspace('auth');
    const agent = await enrollAgent(ws);
    const cookieOnly = await ws.owner.browser.post('/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 });
    expect(cookieOnly.status).toBe(401);
    const bearerOnly = await fetch(new URL(`/api/w/${ws.id}/agents`, hub.url), { headers: { authorization: bearer(agent) } });
    expect(bearerOnly.status).toBe(401);
    expect((await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 }, `dev_${'x'.repeat(43)}`)).status).toBe(401);
    const unknownAgent = { ...agent, agentId: randomUUID() };
    expect((await agentCall(unknownAgent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 })).status).toBe(401);
  });

  it('answers whoami without leasing a job or touching presence, and 401 in the ErrorBody shape', async () => {
    const ws = await newWorkspace('whoami');
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    const whoami = (secret = agent.secret) =>
      fetch(new URL('/agent/v1/whoami', hub.url), { headers: { authorization: bearer(agent, secret) } });
    const res = await whoami();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ agentId: agent.agentId, workspaceId: ws.id, minVersion: MIN_VERSION });
    expect((await jobRow(jobId)).state).toBe('queued');
    const { rows } = await systemPool.query<{ last_seen_at: Date | null }>('select last_seen_at from agents where id = $1', [agent.agentId]);
    expect(rows[0]!.last_seen_at).toBeNull();
    const cookieOnly = await ws.owner.browser.request('/agent/v1/whoami');
    expect(cookieOnly.status).toBe(401);
    const refused = await whoami(`dev_${'x'.repeat(43)}`);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: { code: 'NEED_LOGIN', message: expect.any(String) } });
  });

  it('switches to a rotated secret on its first use and then refuses the old one', async () => {
    const ws = await newWorkspace('rotate');
    const agent = await enrollAgent(ws);
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${agent.agentId}/rotate`)).status).toBe(204);
    expect((await poll(agent, 50)).rotate).toBe(true);
    const { deviceSecret } = await agentJson<{ deviceSecret: string }>(agent, '/agent/v1/rotate');
    // Until the new secret is used, the old one still works (the response may have been lost).
    expect((await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 })).status).toBe(200);
    const rotated = { ...agent, secret: deviceSecret };
    expect((await poll(rotated, 50)).rotate).toBe(false);
    expect((await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 })).status).toBe(401);
    expect(await auditActions(ws.id)).toEqual(expect.arrayContaining(['agent.rotation_requested', 'agent.secret_issued', 'agent.secret_rotated']));
  });
});

describe('claiming and leases', () => {
  it('hands each job to exactly one poll', async () => {
    const ws = await newWorkspace('claims');
    const agent = await enrollAgent(ws);
    const ids = await Promise.all(Array.from({ length: 5 }, () => writeComment(agent)));
    const answers = await Promise.all(Array.from({ length: 10 }, () => poll(agent, 300)));
    const claimed = answers.flatMap((answer) => (answer.job ? [answer.job.id] : []));
    expect(claimed.sort()).toEqual([...ids].sort());
  });

  it('fences start, heartbeat and result by agent and lease token', async () => {
    const ws = await newWorkspace('fence');
    const agent = await enrollAgent(ws);
    const other = await enrollAgent(ws);
    await writeComment(agent);
    const job = (await poll(agent)).job!;
    expect(job.kind).toBe('write.comment');
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: randomUUID() })).status).toBe(409);
    expect((await agentCall(other, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken })).status).toBe(409);
    // A write cannot succeed before it started.
    const early = await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { leaseToken: job.leaseToken, status: 'succeeded', output: { commentUrl: null } });
    expect(early.status).toBe(409);

    const started = await agentJson<LeaseResponse>(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken });
    expect(started.cancel).toBe(false);
    expect(Date.parse(started.leaseUntil)).toBeGreaterThan(Date.now());
    const beat = await agentJson<LeaseResponse>(agent, `/agent/v1/jobs/${job.id}/heartbeat`, { leaseToken: job.leaseToken });
    expect(beat.cancel).toBe(false);
    expect((await agentCall(other, `/agent/v1/jobs/${job.id}/heartbeat`, { leaseToken: job.leaseToken })).status).toBe(409);
    expect((await jobRow(job.id)).state).toBe('started');
  });

  it('accepts a failure for a job that was leased but never started, still fenced', async () => {
    const ws = await newWorkspace('refuse');
    const agent = await enrollAgent(ws);
    const other = await enrollAgent(ws);
    await writeComment(agent);
    const job = (await poll(agent)).job!;
    const refusal = { status: 'failed', error: { code: 'BAD_INPUT', message: 'not supported by this agent', retryable: false } };
    expect((await agentCall(other, `/agent/v1/jobs/${job.id}/result`, { ...refusal, leaseToken: job.leaseToken })).status).toBe(409);
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { ...refusal, leaseToken: randomUUID() })).status).toBe(409);
    await expireLease(job.id);
    const late = await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { ...refusal, leaseToken: job.leaseToken });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: { code: 'LEASE_EXPIRED', message: expect.any(String) } });
    await systemPool.query(`update agent_jobs set lease_until = now() + interval '1 minute' where id = $1`, [job.id]);
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { ...refusal, leaseToken: job.leaseToken })).status).toBe(200);
    expect(await jobRow(job.id)).toMatchObject({ state: 'failed', error: expect.objectContaining({ code: 'BAD_INPUT' }) });
  });

  it('validates the output shape with 422 and accepts a resent result', async () => {
    const ws = await newWorkspace('result');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    const job = (await poll(agent)).job!;
    expect(job.id).toBe(jobId);
    const bad = await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, { leaseToken: job.leaseToken, status: 'succeeded', output: { foo: 1 } });
    expect(bad.status).toBe(422);
    const result = { leaseToken: job.leaseToken, status: 'succeeded', output: readOutput };
    expect((await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, result)).status).toBe(200);
    expect((await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, result)).status).toBe(200);
    expect((await jobRow(jobId)).state).toBe('succeeded');
    const { rows } = await systemPool.query<{ runs_today: number }>('select runs_today from account_health where social_account_id = $1', [accountId]);
    expect(rows[0]!.runs_today).toBe(1);
    const jobs = await ws.owner.browser.getJson<{ items: { id: string; state: string; rowCount: number | null }[] }>(`/api/w/${ws.id}/agent-jobs`);
    expect(jobs.items).toContainEqual(expect.objectContaining({ id: jobId, state: 'succeeded', rowCount: 1 }));
  });

  it('locks the account after a checkpoint and refuses a test read until unlocked', async () => {
    const ws = await newWorkspace('checkpoint');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    await testRead(ws, accountId);
    const job = (await poll(agent)).job!;
    const failed = { leaseToken: job.leaseToken, status: 'failed', error: { code: 'CHECKPOINT', message: 'checkpoint', retryable: false } };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, failed)).status).toBe(200);
    const blocked = await ws.owner.browser.post(`/api/w/${ws.id}/accounts/${accountId}/test-read`, { feed: { source: 'facebook.feed' } });
    expect(blocked.status).toBe(409);
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/accounts/${accountId}/unlock`)).status).toBe(204);
    await testRead(ws, accountId);
  });

  it('requeues a read whose lease expired, with backoff and a new token', async () => {
    const ws = await newWorkspace('requeue');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    const first = (await poll(agent)).job!;
    await expireLease(jobId);
    await reap();
    const row = await jobRow(jobId);
    expect(row).toMatchObject({ state: 'queued', attempt: 1, lease_token: null, not_before_future: true });
    // Not due yet: the backoff holds it back.
    expect((await poll(agent, 50)).job).toBeNull();
    await makeDue(jobId);
    const second = (await poll(agent)).job!;
    expect(second).toMatchObject({ id: jobId, attempt: 2 });
    expect(second.leaseToken).not.toBe(first.leaseToken);
    const stale = await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, { leaseToken: first.leaseToken, status: 'succeeded', output: readOutput });
    expect(stale.status).toBe(409);
  });

  it('requeues a leased write but turns a started one into unknown plus a verify, never retrying it', async () => {
    const ws = await newWorkspace('writes');
    const agent = await enrollAgent(ws);
    const leasedId = await writeComment(agent);
    const leased = (await poll(agent)).job!;
    expect(leased.id).toBe(leasedId);
    await expireLease(leasedId);
    await reap();
    expect(await jobRow(leasedId)).toMatchObject({ state: 'queued', lease_token: null });
    await makeDue(leasedId);

    const job = (await poll(agent)).job!;
    expect(job.id).toBe(leasedId);
    await agentJson(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken });
    await expireLease(job.id);
    await reap();
    expect(await jobRow(job.id)).toMatchObject({ state: 'unknown', error: expect.objectContaining({ code: 'WRITE_UNKNOWN' }) });
    const { rows } = await systemPool.query<{ id: string; kind: string }>('select id, kind from agent_jobs where parent_job_id = $1', [job.id]);
    expect(rows).toEqual([{ id: expect.any(String), kind: 'verify.comment' }]);

    await reap();
    const next = (await poll(agent)).job!;
    expect(next).toMatchObject({ id: rows[0]!.id, kind: 'verify.comment' });
    expect((await poll(agent, 50)).job).toBeNull();
    expect((await jobRow(job.id)).state).toBe('unknown');
  });

  it('delivers a job committed between the empty claim and the wait', async () => {
    const ws = await newWorkspace('gap');
    const agent = await enrollAgent(ws);
    const service = hub.app.get(AgentJobsService);
    const original = service.claim.bind(service);
    let emptyClaim!: () => void;
    const claimedEmpty = new Promise<void>((resolve) => (emptyClaim = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const spy = vi.spyOn(service, 'claim').mockImplementationOnce(async (agentId: string) => {
      const job = await original(agentId);
      emptyClaim();
      await released;
      return job;
    });
    try {
      const started = Date.now();
      const answer = poll(agent, 15_000);
      await claimedEmpty;
      const jobId = await writeComment(agent);
      release();
      expect((await answer).job?.id).toBe(jobId);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      spy.mockRestore();
    }
  });

  it('gives an outdated agent no job, then serves it once it reports the minimum version', async () => {
    const ws = await newWorkspace('outdated');
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    const started = Date.now();
    const old = await poll(agent, 300, '0.1.9');
    expect(old).toEqual({ job: null, minVersion: MIN_VERSION, rotate: false });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    const list = await ws.owner.browser.getJson<{ items: { outdated: boolean }[] }>(`/api/w/${ws.id}/agents`);
    expect(list.items[0]!.outdated).toBe(true);
    expect((await poll(agent)).job?.id).toBe(jobId);
  });

  it('audits a rolled-back update once, even when the agent reports it again', async () => {
    const ws = await newWorkspace('rolled-back');
    const agent = await enrollAgent(ws);
    const updateFailure = { version: '0.3.0', reason: 'crashed 3 times at startup (last exit 1)', at: '2026-11-27T01:02:03.000Z' };
    const res = await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50, writes: true, updateFailure });
    expect(res.status).toBe(200);
    // The response was lost: the agent repeats the same report, then polls without it.
    const again = await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50, writes: true, updateFailure });
    expect(again.status).toBe(200);
    await poll(agent, 50);
    const { rows } = await systemPool.query<{ actor_type: string; actor_id: string; target: string; metadata: unknown }>(
      `select actor_type, actor_id, target, metadata from audit_log where workspace_id = $1 and action = 'agent.update_rolled_back'`,
      [ws.id],
    );
    expect(rows).toEqual([
      {
        actor_type: 'agent',
        actor_id: agent.agentId,
        target: agent.agentId,
        metadata: { failedVersion: '0.3.0', reason: updateFailure.reason, at: updateFailure.at },
      },
    ]);
    // A later failure of the same version is a new report.
    const later = { ...updateFailure, at: '2026-11-27T05:00:00.000Z' };
    expect((await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50, writes: true, updateFailure: later })).status).toBe(200);
    const count = await systemPool.query<{ n: number }>(
      `select count(*)::int as n from audit_log where workspace_id = $1 and action = 'agent.update_rolled_back'`,
      [ws.id],
    );
    expect(count.rows[0]!.n).toBe(2);
    const malformed = await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50, updateFailure: { ...updateFailure, reason: '' } });
    expect(malformed.status).toBe(400);
  });

  it('leases no comment to an agent with posting off: the write stays queued, reads still run', async () => {
    const ws = await newWorkspace('writes-off');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const writeId = await writeComment(agent);
    const readId = await testRead(ws, accountId);
    const agentsList = () => ws.owner.browser.getJson<{ items: { writes: boolean }[] }>(`/api/w/${ws.id}/agents`);

    expect((await poll(agent, 50, MIN_VERSION, false)).job?.id).toBe(readId);
    expect((await poll(agent, 50, MIN_VERSION, false)).job).toBeNull();
    expect(await jobRow(writeId)).toMatchObject({ state: 'queued', attempt: 0, error: null });
    expect((await agentsList()).items[0]!.writes).toBe(false);

    // Turned on: the next poll takes the waiting comment.
    expect((await poll(agent, 50)).job?.id).toBe(writeId);
    expect((await agentsList()).items[0]!.writes).toBe(true);
  });

  it('marks a silent agent offline once', async () => {
    const ws = await newWorkspace('offline');
    const agent = await enrollAgent(ws);
    await poll(agent, 50);
    const before = await lastSignalId(systemPool);
    await systemPool.query(`update agents set last_seen_at = now() - interval '3 minutes' where id = $1`, [agent.agentId]);
    expect((await reap()).offline).toBeGreaterThanOrEqual(1);
    const list = await ws.owner.browser.getJson<{ items: { status: string }[] }>(`/api/w/${ws.id}/agents`);
    expect(list.items[0]!.status).toBe('offline');
    expect((await reap()).offline).toBe(0);
    // Back on its next poll; a poll while online changes nothing.
    await poll(agent, 50);
    await poll(agent, 50);
    const status = { workspaceId: ws.id, agentId: agent.agentId };
    expect(await agentSignals(before, agent.agentId)).toEqual([
      ['bad', { ...status, status: 'offline' }],
      ['info', { ...status, status: 'online' }],
    ]);
  });
});

describe('workspace isolation', () => {
  it('keeps agents, jobs and artifacts inside their workspace', async () => {
    const a = await newWorkspace('iso-a');
    const b = await newWorkspace('iso-b');
    const agentA = await enrollAgent(a);
    const agentB = await enrollAgent(b);
    const jobB = await writeComment(agentB);
    expect((await poll(agentA, 50)).job).toBeNull();
    const leasedB = (await poll(agentB)).job!;
    expect(leasedB.id).toBe(jobB);
    expect((await agentCall(agentA, `/agent/v1/jobs/${jobB}/start`, { leaseToken: leasedB.leaseToken })).status).toBe(409);
    const listB = await b.owner.browser.getJson<{ items: { id: string }[] }>(`/api/w/${b.id}/agents`);
    expect(listB.items.map((item) => item.id)).toEqual([agentB.agentId]);
    expect((await b.owner.browser.request(`/api/w/${a.id}/agents`)).status).toBe(403);
    expect((await b.owner.browser.post(`/api/w/${b.id}/agents/${agentA.agentId}/revoke`)).status).toBe(404);
  });
});

describe('agent self-service', () => {
  const agentFetch = (agent: TestAgent, pathname: string, init: RequestInit = {}) =>
    fetch(new URL(pathname, agent.hub.url), {
      ...init,
      headers: { authorization: bearer(agent), 'content-type': 'application/json', ...init.headers },
    });
  const putProfiles = (agent: TestAgent, profiles: unknown) => agentFetch(agent, '/agent/v1/profiles', { method: 'PUT', body: JSON.stringify({ profiles }) });
  const profileRows = async (agentId: string) =>
    (await systemPool.query<{ name: string }>('select name from agent_profiles where agent_id = $1 order by name', [agentId])).rows.map((r) => r.name);

  it('names the workspace and the owner of the agent', async () => {
    const ws = await newWorkspace('identity');
    const agent = await enrollAgent(ws);
    const res = await agentFetch(agent, '/agent/v1/identity');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ agentId: agent.agentId, workspaceId: ws.id, workspaceName: 'identity', ownerName: 'identity' });
    const { rows } = await systemPool.query<{ online: boolean }>('select online from agents where id = $1', [agent.agentId]);
    expect(rows[0]!.online).toBe(false);
  });

  it('adds a profile to the same agent', async () => {
    const ws = await newWorkspace('profiles-add');
    const agent = await enrollAgent(ws);
    const res = await putProfiles(agent, [PROFILE, 'Sales']);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ profiles: [PROFILE, 'Sales'] });
    expect(await profileRows(agent.agentId)).toEqual([PROFILE, 'Sales']);
    const list = AgentList.parse(await ws.owner.browser.getJson(`/api/w/${ws.id}/agents`));
    expect(list.items.map((a) => [a.id, a.profiles])).toEqual([[agent.agentId, [PROFILE, 'Sales']]]);
    expect(await auditActions(ws.id)).toContain('agent.profiles_changed');
    // A second identical call changes nothing and writes no audit entry.
    const audits = (await auditActions(ws.id)).length;
    expect((await putProfiles(agent, [PROFILE, 'Sales'])).status).toBe(200);
    expect((await auditActions(ws.id)).length).toBe(audits);
  });

  it('drops a profile: its accounts are unassigned and its open jobs cancelled, the others stay', async () => {
    const ws = await newWorkspace('profiles-drop');
    const agent = await enrollAgent(ws, { profiles: [PROFILE, 'Sales'] });
    const salesAccount = await createAccount(ws, agent, 'facebook', 'Sales');
    const defaultAccount = await createAccount(ws, agent, 'reddit', PROFILE);
    const salesJob = await testRead(ws, salesAccount);
    const defaultJob = await enqueue(agent, { kind: 'read.feed', input: { feed: { source: 'reddit.feed' }, limit: 5 } });
    expect((await putProfiles(agent, [PROFILE])).status).toBe(200);
    expect(await profileRows(agent.agentId)).toEqual([PROFILE]);
    const { rows } = await systemPool.query<{ id: string; agent_id: string | null; profile: string | null }>(
      'select id, agent_id, profile from social_accounts where id = any($1) order by profile nulls first',
      [[salesAccount, defaultAccount]],
    );
    expect(rows).toEqual([
      { id: salesAccount, agent_id: null, profile: null },
      { id: defaultAccount, agent_id: agent.agentId, profile: PROFILE },
    ]);
    expect(await jobRow(salesJob)).toMatchObject({ state: 'cancelled', error: { code: 'NOT_FOUND' } });
    expect((await jobRow(defaultJob)).state).toBe('queued');
    const { rows: audit } = await systemPool.query<{ metadata: unknown; actor_type: string }>(
      `select metadata, actor_type from audit_log where workspace_id = $1 and action = 'agent.profiles_changed'`,
      [ws.id],
    );
    expect(audit).toEqual([{ metadata: { added: [], removed: ['Sales'] }, actor_type: 'agent' }]);
  });

  it('refuses an empty list and names that differ only by case', async () => {
    const ws = await newWorkspace('profiles-bad');
    const agent = await enrollAgent(ws);
    for (const profiles of [[], ['Sales', 'sales'], ['../x']]) {
      const res = await putProfiles(agent, profiles);
      expect(res.status, JSON.stringify(profiles)).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    }
    expect(await profileRows(agent.agentId)).toEqual([PROFILE]);
  });

  it('leaves: revoked, accounts unassigned, then 401', async () => {
    const ws = await newWorkspace('leave');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const res = await agentCall(agent, '/agent/v1/leave');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    const { rows } = await systemPool.query<{ revoked: boolean }>('select revoked_at is not null as revoked from agents where id = $1', [agent.agentId]);
    expect(rows[0]!.revoked).toBe(true);
    const account = await systemPool.query<{ agent_id: string | null }>('select agent_id from social_accounts where id = $1', [accountId]);
    expect(account.rows[0]!.agent_id).toBeNull();
    const { rows: audit } = await systemPool.query<{ actor_type: string }>(`select actor_type from audit_log where workspace_id = $1 and action = 'agent.revoked'`, [ws.id]);
    expect(audit).toEqual([{ actor_type: 'agent' }]);
    expect((await agentCall(agent, '/agent/v1/leave')).status).toBe(401);
    expect((await agentFetch(agent, '/agent/v1/identity')).status).toBe(401);
    expect((await putProfiles(agent, [PROFILE])).status).toBe(401);
  });

  it('touches only the calling agent', async () => {
    const a = await newWorkspace('self-a');
    const b = await newWorkspace('self-b');
    const agentA = await enrollAgent(a);
    const agentB = await enrollAgent(b);
    expect((await putProfiles(agentA, ['Other'])).status).toBe(200);
    expect(await profileRows(agentB.agentId)).toEqual([PROFILE]);
    expect((await agentCall(agentA, '/agent/v1/leave')).status).toBe(200);
    const { rows } = await systemPool.query<{ revoked: boolean }>('select revoked_at is not null as revoked from agents where id = $1', [agentB.agentId]);
    expect(rows[0]!.revoked).toBe(false);
  });
});

describe('job list', () => {
  type JobPage = { items: { id: string; state: string; kind: string; agentId: string }[]; total: number; page: number; perPage: number };

  it('pages the whole history with a total, filters, and sorts by finish time', async () => {
    const ws = await newWorkspace('job-list');
    const agent = await enrollAgent(ws);
    const other = await enrollAgent(ws);
    const mine: string[] = [];
    for (let i = 0; i < 4; i++) mine.push(await writeComment(agent));
    const theirs = await writeComment(other);
    await systemPool.query(
      `update agent_jobs set state = 'failed', finished_at = now() - interval '1 hour', error = '{"code":"BAD_INPUT","message":"no","retryable":false}' where id = $1`,
      [mine[0]],
    );
    await systemPool.query(`update agent_jobs set state = 'cancelled', finished_at = now() - interval '2 hours' where id = $1`, [mine[1]]);
    const list = (query: string) => ws.owner.browser.getJson<JobPage>(`/api/w/${ws.id}/agent-jobs${query}`);
    const ids = async (query: string) => (await list(query)).items.map((j) => j.id);

    const newestFirst = [theirs, ...mine.toReversed()];
    expect(await list('?perPage=2')).toMatchObject({ total: 5, page: 1, perPage: 2 });
    expect([...(await ids('?perPage=2')), ...(await ids('?perPage=2&page=2')), ...(await ids('?perPage=2&page=3'))]).toEqual(newestFirst);
    expect(await list('?perPage=2&page=4')).toEqual({ items: [], total: 5, page: 4, perPage: 2 });
    expect(await ids('?sort=createdAt.asc')).toEqual(newestFirst.toReversed());
    expect((await ids('?sort=finishedAt.asc')).slice(0, 2)).toEqual([mine[1], mine[0]]);
    expect((await ids('?sort=finishedAt.desc')).slice(3)).toEqual([mine[0], mine[1]]);

    expect((await list('?state=failed,cancelled')).total).toBe(2);
    expect((await list('?state=queued')).total).toBe(3);
    expect((await list('?kind=write.comment')).total).toBe(5);
    expect(await list('?kind=read.feed,read.replies')).toMatchObject({ items: [], total: 0 });
    expect(await ids(`?agentId=${other.agentId}`)).toEqual([theirs]);
    expect((await list(`?agentId=${agent.agentId}&state=queued`)).total).toBe(2);

    const stranger = await newWorkspace('job-list-other');
    expect(await stranger.owner.browser.getJson<JobPage>(`/api/w/${stranger.id}/agent-jobs?page=2`)).toEqual({ items: [], total: 0, page: 2, perPage: 50 });
    for (const query of ['limit=10', 'sort=state.asc', 'state=bogus', 'kind=read.everything', 'perPage=101', 'page=0']) {
      expect((await ws.owner.browser.request(`/api/w/${ws.id}/agent-jobs?${query}`)).status).toBe(400);
    }
  });

  it("shows a failed job's message to members who act on jobs, and only its code to viewers", async () => {
    const ws = await newWorkspace('job-errors');
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    await systemPool.query(
      `update agent_jobs set state = 'failed', finished_at = now(), error = '{"code":"BAD_INPUT","message":"page /private/x refused","retryable":false}' where id = $1`,
      [jobId],
    );
    const viewer = await signUp(hub, 'job-viewer');
    expect((await ws.owner.browser.post('/api/auth/organization/invite-member', { email: viewer.email, role: 'viewer', organizationId: ws.id })).status).toBe(200);
    const { rows: invitations } = await systemPool.query<{ id: string }>(
      `select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`,
      [ws.id, viewer.email],
    );
    expect((await viewer.browser.post('/api/auth/organization/accept-invitation', { invitationId: invitations[0]!.id })).status).toBe(200);

    type ErrorPage = { items: { id: string; error: { code: string; message: string } | null }[] };
    const errorOf = async (browser: typeof viewer.browser) =>
      (await browser.getJson<ErrorPage>(`/api/w/${ws.id}/agent-jobs?page=1`)).items.find((job) => job.id === jobId)?.error;
    expect(await errorOf(ws.owner.browser)).toEqual({ code: 'BAD_INPUT', message: 'page /private/x refused' });
    expect(await errorOf(viewer.browser)).toEqual({ code: 'BAD_INPUT', message: '' });
  });
});

describe('agent list', () => {
  it('lists every agent in the old shape without page, and pages, sorts and filters with page', async () => {
    const ws = await newWorkspace('agent-pages');
    const first = await enrollAgent(ws);
    const second = await enrollAgent(ws);
    const third = await enrollAgent(ws);
    const set = (agent: TestAgent, column: string, value: unknown) =>
      systemPool.query(`update agents set ${column} = $2 where id = $1`, [agent.agentId, value]);
    await set(first, 'hostname', 'Bình');
    await set(second, 'hostname', 'an');
    await set(third, 'hostname', 'cường');
    await set(first, 'last_seen_at', new Date(Date.now() - 60 * 60_000));
    await set(second, 'last_seen_at', null);
    await set(third, 'last_seen_at', new Date(Date.now() - 2 * 60 * 60_000));
    await set(third, 'writes', true);
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${second.agentId}/revoke`)).status).toBe(204);
    const get = (query: string) => ws.owner.browser.getJson<Record<string, unknown>>(`/api/w/${ws.id}/agents${query}`);
    const ids = (list: { items: { id: string }[] }) => list.items.map((a) => a.id);

    expect(Object.keys(await get('')).sort()).toEqual(['items', 'minVersion']);
    expect(ids(AgentList.parse(await get('')))).toEqual([third.agentId, second.agentId, first.agentId]);
    expect(ids(AgentList.parse(await get('?status=revoked')))).toEqual([second.agentId]);

    const page = AgentPage.parse(await get('?page=1&perPage=2&sort=hostname.asc'));
    expect(page).toMatchObject({ total: 3, page: 1, perPage: 2, minVersion: MIN_VERSION });
    expect(ids(page)).toEqual([second.agentId, first.agentId]);
    expect(ids(AgentPage.parse(await get('?page=1&sort=lastSeenAt.desc')))).toEqual([first.agentId, third.agentId, second.agentId]);
    expect(ids(AgentPage.parse(await get('?page=1&sort=lastSeenAt.asc')))).toEqual([third.agentId, first.agentId, second.agentId]);
    expect(AgentPage.parse(await get('?page=1&writes=true'))).toMatchObject({ total: 1, items: [expect.objectContaining({ id: third.agentId })] });
    expect(AgentPage.parse(await get('?page=1&status=online,offline'))).toMatchObject({ total: 2 });

    for (const bad of ['?sort=os.asc', '?page=abc', '?status=lost', '?writes=1', '?perPage=0']) {
      expect((await ws.owner.browser.request(`/api/w/${ws.id}/agents${bad}`)).status, bad).toBe(400);
    }
  });
});

describe('artifacts', () => {
  async function leasedJob(label: string) {
    const ws = await newWorkspace(label);
    const agent = await enrollAgent(ws);
    await writeComment(agent);
    return { ws, agent, job: (await poll(agent)).job! };
  }

  const put = (agent: TestAgent, target: PresignResponse, body: Buffer, headers: Record<string, string> = {}) =>
    fetch(new URL(target.url, agent.hub.url), {
      method: 'PUT',
      headers: { authorization: bearer(agent), ...target.headers, ...headers },
      body: new Uint8Array(body),
    });

  it('uploads for the lease holder only and serves the bytes to the same workspace', async () => {
    const { ws, agent, job } = await leasedJob('artifact');
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const target = await agentJson<PresignResponse>(agent, '/agent/v1/artifacts/presign', {
      jobId: job.id,
      leaseToken: job.leaseToken,
      contentType: 'image/png',
      size: bytes.length,
    });
    expect(target.method).toBe('PUT');
    expect(target.url.startsWith('/')).toBe(true);
    expect((await put(agent, target, bytes, { 'x-lease-token': randomUUID() })).status).toBe(409);
    expect((await put(agent, target, bytes, { 'content-type': 'image/jpeg' })).status).toBe(415);
    // The request is well-formed (truthful content-length) but not the size that was presigned.
    expect((await put(agent, target, Buffer.concat([bytes, bytes]), { 'content-length': String(bytes.length * 2) })).status).toBe(400);
    expect((await put(agent, target, bytes)).status).toBe(204);

    const download = await ws.owner.browser.request(`/api/w/${ws.id}/artifacts/${target.artifactId}`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toBe('attachment');
    expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
    const { rows } = await systemPool.query<{ key: string }>('select key from artifacts where id = $1', [target.artifactId]);
    expect(rows[0]!.key).toBe(`${ws.id}/${job.id}/${target.artifactId}`);

    const other = await newWorkspace('artifact-other');
    expect((await other.owner.browser.request(`/api/w/${other.id}/artifacts/${target.artifactId}`)).status).toBe(404);
  });

  it('refuses oversize artifacts, traversal in the name, and presigning without the lease', async () => {
    const { agent, job } = await leasedJob('artifact-bad');
    const presign = (body: Record<string, unknown>) =>
      agentCall(agent, '/agent/v1/artifacts/presign', { jobId: job.id, leaseToken: job.leaseToken, contentType: 'image/png', size: 4, ...body });
    expect((await presign({ size: ARTIFACT_MAX_BYTES + 1 })).status).toBe(400);
    expect((await presign({ contentType: 'text/html' })).status).toBe(400);
    expect((await presign({ leaseToken: randomUUID() })).status).toBe(409);
    const traversal = await fetch(new URL('/agent/v1/artifacts/..%2F..%2Fetc%2Fpasswd', hub.url), {
      method: 'PUT',
      headers: { authorization: bearer(agent), 'content-type': 'image/png', 'x-lease-token': job.leaseToken },
      body: Buffer.from('x'),
    });
    expect(traversal.status).toBe(400);
    const tooLarge = await fetch(new URL(`/agent/v1/artifacts/${randomUUID()}`, hub.url), {
      method: 'PUT',
      headers: { authorization: bearer(agent), 'content-type': 'image/png', 'x-lease-token': job.leaseToken },
      body: new Uint8Array(ARTIFACT_MAX_BYTES + 1),
    });
    expect(tooLarge.status).toBe(413);
  });
});

describe('revocation', () => {
  it('revokes an agent: 401, its jobs cancelled, its accounts unassigned, its poll woken', async () => {
    const ws = await newWorkspace('revoke');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const leased = await writeComment(agent);
    expect((await poll(agent)).job?.id).toBe(leased);
    const queued = await testRead(ws, accountId);
    // Held back so the next poll has nothing to claim and waits.
    await systemPool.query(`update agent_jobs set not_before = now() + interval '1 hour' where id = $1`, [queued]);
    const sleeper = poll(agent, 15_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    const before = await lastSignalId(systemPool);
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${agent.agentId}/revoke`)).status).toBe(204);
    expect((await sleeper).job).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);

    const anyToken = { leaseToken: randomUUID() };
    for (const [pathname, body] of [
      ['/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 }],
      [`/agent/v1/jobs/${leased}/start`, anyToken],
      [`/agent/v1/jobs/${leased}/heartbeat`, anyToken],
      [`/agent/v1/jobs/${leased}/result`, { ...anyToken, status: 'failed', error: { code: 'BAD_INPUT', message: 'x', retryable: false } }],
      ['/agent/v1/rotate', {}],
      ['/agent/v1/artifacts/presign', { jobId: leased, ...anyToken, contentType: 'image/png', size: 1 }],
    ] as const) {
      const res = await agentCall(agent, pathname, body);
      expect(res.status, pathname).toBe(401);
      expect(await res.json()).toEqual({ error: { code: 'NEED_LOGIN', message: expect.any(String) } });
    }
    expect((await fetch(new URL('/agent/v1/whoami', hub.url), { headers: { authorization: bearer(agent) } })).status).toBe(401);
    const upload = await fetch(new URL(`/agent/v1/artifacts/${randomUUID()}`, hub.url), {
      method: 'PUT',
      headers: { authorization: bearer(agent), 'content-type': 'image/png', 'x-lease-token': randomUUID() },
      body: Buffer.from('x'),
    });
    expect(upload.status).toBe(401);
    expect((await jobRow(leased)).state).toBe('cancelled');
    expect((await jobRow(queued)).state).toBe('cancelled');
    const { rows } = await systemPool.query<{ agent_id: string | null }>('select agent_id from social_accounts where id = $1', [accountId]);
    expect(rows[0]!.agent_id).toBeNull();
    expect(await auditActions(ws.id)).toContain('agent.revoked');
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${agent.agentId}/revoke`)).status).toBe(404);
    expect(await agentSignals(before, agent.agentId)).toEqual([['info', { workspaceId: ws.id, agentId: agent.agentId, status: 'revoked' }]]);
  });

  it('deletes a revoked agent with its profiles and jobs, refuses a live one, and audits it', async () => {
    const ws = await newWorkspace('delete-agent');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    const remove = (who: SignedUp, id = agent.agentId, wsId = ws.id) => who.browser.request(`/api/w/${wsId}/agents/${id}`, { method: 'DELETE' });

    const live = await remove(ws.owner);
    expect(live.status).toBe(409);
    expect(await live.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    const operator = await addMember(ws, 'delete-agent-operator', 'operator');
    expect((await remove(operator)).status).toBe(403);
    const other = await newWorkspace('delete-agent-other');
    expect((await remove(other.owner, agent.agentId, other.id)).status).toBe(404);
    expect((await remove(ws.owner, randomUUID())).status).toBe(404);

    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${agent.agentId}/revoke`)).status).toBe(204);
    expect((await remove(operator)).status).toBe(403);
    expect((await remove(ws.owner)).status).toBe(204);
    for (const [table, column] of [
      ['agents', 'id'],
      ['agent_profiles', 'agent_id'],
      ['agent_jobs', 'agent_id'],
    ] as const) {
      expect((await systemPool.query(`select 1 from ${table} where ${column} = $1`, [agent.agentId])).rowCount, table).toBe(0);
    }
    expect((await systemPool.query('select 1 from agent_jobs where id = $1', [jobId])).rowCount).toBe(0);
    const { rows } = await systemPool.query<{ agent_id: string | null }>('select agent_id from social_accounts where id = $1', [accountId]);
    expect(rows).toEqual([{ agent_id: null }]);
    const audit = await systemPool.query<{ metadata: { hostname: string } }>(
      `select metadata from audit_log where workspace_id = $1 and action = 'agent.deleted' and target = $2`,
      [ws.id, agent.agentId],
    );
    expect(audit.rows).toEqual([{ metadata: expect.objectContaining({ hostname: 'laptop-1' }) }]);
    const list = await ws.owner.browser.getJson<{ items: { id: string }[] }>(`/api/w/${ws.id}/agents`);
    expect(list.items.map((a) => a.id)).not.toContain(agent.agentId);
    expect((await remove(ws.owner)).status).toBe(404);
  });

  it('keeps a revoked agent while a job of it still runs, then deletes it with its artifact files', async () => {
    const ws = await newWorkspace('delete-agent-running');
    const agent = await enrollAgent(ws);
    await writeComment(agent);
    const job = (await poll(agent)).job!;
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken })).status).toBe(200);
    const bytes = Buffer.from([1, 2, 3, 4]);
    const target = await agentJson<PresignResponse>(agent, '/agent/v1/artifacts/presign', {
      jobId: job.id,
      leaseToken: job.leaseToken,
      contentType: 'image/png',
      size: bytes.length,
    });
    const upload = await fetch(new URL(target.url, hub.url), {
      method: 'PUT',
      headers: { authorization: bearer(agent), ...target.headers },
      body: new Uint8Array(bytes),
    });
    expect(upload.status).toBe(204);
    const store = hub.config.ARTIFACT_STORE;
    if (store.kind !== 'disk') throw new Error('the test hub stores artifacts on disk');
    const file = path.join(store.dir, ws.id, job.id, target.artifactId);
    expect(existsSync(file)).toBe(true);
    const remove = () => ws.owner.browser.request(`/api/w/${ws.id}/agents/${agent.agentId}`, { method: 'DELETE' });

    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${agent.agentId}/revoke`)).status).toBe(204);
    // Revoking asks the started write to stop; it runs until the agent answers or the reaper gives up on it.
    expect((await jobRow(job.id)).state).toBe('started');
    const busy = await remove();
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(existsSync(file)).toBe(true);

    await systemPool.query(`update agent_jobs set state = 'unknown', finished_at = now() where id = $1`, [job.id]);
    expect((await remove()).status).toBe(204);
    await eventually(async () => !existsSync(file));
    expect((await systemPool.query('select 1 from artifacts where id = $1', [target.artifactId])).rowCount).toBe(0);
  });

  it('refuses the agents of a removed member at once and cancels their jobs', async () => {
    const ws = await newWorkspace('removed');
    const member = await signUp(hub, 'leaver');
    const invited = await ws.owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role: 'viewer', organizationId: ws.id });
    expect(invited.status).toBe(200);
    const { rows: invitations } = await systemPool.query<{ id: string }>(
      `select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`,
      [ws.id, member.email],
    );
    expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: invitations[0]!.id })).status).toBe(200);
    const agent = await enrollAgent(ws, { ownerUserId: member.userId });
    const jobId = await writeComment(agent);
    const { rows: members } = await systemPool.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [
      ws.id,
      member.userId,
    ]);
    expect((await ws.owner.browser.post('/api/auth/organization/remove-member', { memberIdOrEmail: members[0]!.id, organizationId: ws.id })).status).toBe(200);
    expect((await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 })).status).toBe(401);
    expect((await fetch(new URL('/agent/v1/whoami', hub.url), { headers: { authorization: bearer(agent) } })).status).toBe(401);
    await eventually(async () => (await jobRow(jobId)).state === 'cancelled');
    const { rows } = await systemPool.query<{ revoked: boolean }>('select revoked_at is not null as revoked from agents where id = $1', [agent.agentId]);
    expect(rows[0]!.revoked).toBe(true);
  });

  it('refuses the agents of a member who left on their own, and audits the leave', async () => {
    const ws = await newWorkspace('self-leave');
    const member = await signUp(hub, 'self-leaver');
    const invited = await ws.owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role: 'operator', organizationId: ws.id });
    expect(invited.status).toBe(200);
    const { rows: invitations } = await systemPool.query<{ id: string }>(
      `select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`,
      [ws.id, member.email],
    );
    expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: invitations[0]!.id })).status).toBe(200);
    const agent = await enrollAgent(ws, { ownerUserId: member.userId });
    const jobId = await writeComment(agent);
    expect((await member.browser.post('/api/auth/organization/leave', { organizationId: ws.id })).status).toBe(200);
    expect((await agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 50 })).status).toBe(401);
    await eventually(async () => (await jobRow(jobId)).state === 'cancelled');
    const { rows } = await systemPool.query<{ revoked: boolean }>('select revoked_at is not null as revoked from agents where id = $1', [agent.agentId]);
    expect(rows[0]!.revoked).toBe(true);
    expect(await auditActions(ws.id)).toContain('member.removed');
  });

  it('asks a started job to stop through start and heartbeat', async () => {
    const ws = await newWorkspace('cancel');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    await testRead(ws, accountId);
    const job = (await poll(agent)).job!;
    await agentJson(agent, `/agent/v1/jobs/${job.id}/start`, { leaseToken: job.leaseToken });
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}`, { method: 'DELETE' })).status).toBe(204);
    expect((await jobRow(job.id)).cancel_requested).toBe(true);
    const beat = await agentJson<LeaseResponse>(agent, `/agent/v1/jobs/${job.id}/heartbeat`, { leaseToken: job.leaseToken });
    expect(beat.cancel).toBe(true);
  });
});

describe('social accounts', () => {
  it('lists every account in the old shape without page, and pages, sorts and filters with page', async () => {
    const ws = await newWorkspace('account-pages');
    const agent = await enrollAgent(ws);
    const create = async (platform: string, handle: string, assigned = false) => {
      const res = await ws.owner.browser.post(`/api/w/${ws.id}/accounts`, {
        platform,
        handle,
        ...(assigned ? { assignment: { agentId: agent.agentId, profile: PROFILE } } : {}),
      });
      if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
      return ((await res.json()) as { id: string }).id;
    };
    const duc = await create('facebook', 'Đức');
    const an = await create('facebook', 'an');
    const binh = await create('reddit', 'binh', true);
    const lock = (id: string, until: Date) =>
      systemPool.query('insert into account_health (social_account_id, workspace_id, locked_until) values ($1, $2, $3)', [id, ws.id, until]);
    await lock(duc, new Date(Date.now() + 60 * 60_000));
    await lock(an, new Date(Date.now() - 60 * 60_000));
    const get = (query: string) => ws.owner.browser.getJson<Record<string, unknown>>(`/api/w/${ws.id}/accounts${query}`);
    const ids = (list: { items: { id: string }[] }) => list.items.map((a) => a.id);

    expect(Object.keys(await get('')).sort()).toEqual(['items']);
    expect(ids(SocialAccountList.parse(await get('')))).toEqual([an, duc, binh]);
    expect(ids(SocialAccountList.parse(await get('?health=locked')))).toEqual([duc]);

    const page = SocialAccountPage.parse(await get('?page=1&perPage=2&sort=handle.desc'));
    expect(page).toMatchObject({ total: 3, page: 1, perPage: 2 });
    expect(ids(page)).toEqual([duc, binh]);
    expect(ids(SocialAccountPage.parse(await get('?page=1&health=ready&sort=handle.asc')))).toEqual([an, binh]);
    expect(ids(SocialAccountPage.parse(await get('?page=1&assigned=true')))).toEqual([binh]);
    expect(SocialAccountPage.parse(await get('?page=1&assigned=false&platform=facebook'))).toMatchObject({ total: 2 });
    expect(ids(SocialAccountPage.parse(await get('?page=1&q=duc')))).toEqual([duc]);

    for (const bad of ['?sort=label.asc', '?health=sick', '?platform=myspace', '?assigned=no', '?page=1.5']) {
      expect((await ws.owner.browser.request(`/api/w/${ws.id}/accounts${bad}`)).status, bad).toBe(400);
    }
  });

  it('lists accounts for a workspace whose zone is a legacy alias Postgres does not know', async () => {
    const ws = await newWorkspace('legacy-zone');
    // macOS browsers report Asia/Saigon; Intl accepts it, postgres:18 without legacy tzdata does not.
    await systemPool.query(`update workspace_settings set timezone = 'Asia/Saigon' where workspace_id = $1`, [ws.id]);
    await createAccount(ws, null);
    const res = await ws.owner.browser.request(`/api/w/${ws.id}/accounts`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ items: [expect.objectContaining({ health: expect.objectContaining({ runsToday: 0 }) })] });
  });

  it('validates assignments, moves queued jobs with the account, and audits changes', async () => {
    const ws = await newWorkspace('assign');
    const first = await enrollAgent(ws);
    const second = await enrollAgent(ws, { profiles: ['Other'] });
    const accountId = await createAccount(ws, first);
    const jobId = await testRead(ws, accountId);
    const patch = (json: unknown) => ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}`, { method: 'PATCH', json });
    expect((await patch({ assignment: { agentId: second.agentId, profile: PROFILE } })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect((await patch({ label: 'Main', assignment: { agentId: second.agentId, profile: 'Other' } })).status).toBe(204);
    expect((await jobRow(jobId)).agent_id).toBe(second.agentId);
    expect((await poll(second)).job?.id).toBe(jobId);
    const duplicate = await ws.owner.browser.post(`/api/w/${ws.id}/accounts`, {
      platform: 'facebook',
      handle: 'another',
      assignment: { agentId: second.agentId, profile: 'Other' },
    });
    expect(duplicate.status).toBe(409);
    expect(await auditActions(ws.id)).toEqual(expect.arrayContaining(['social_account.created', 'social_account.updated', 'social_account.test_read']));
  });

  it('assigns many accounts at once on free profiles, moves their jobs, and says which it skipped', async () => {
    const ws = await newWorkspace('bulk-assign');
    const target = await enrollAgent(ws, { profiles: ['B', 'A'] });
    const old = await enrollAgent(ws);
    const moving = await createAccount(ws, old);
    const queued = await testRead(ws, moving);
    const facebook = [moving, await createAccount(ws, null), await createAccount(ws, null)];
    const reddit = await createAccount(ws, null, 'reddit');
    const already = await createAccount(ws, target, 'x', 'B');
    const other = await newWorkspace('bulk-assign-other');
    const foreign = await createAccount(other, null);
    const assign = (json: unknown, as = ws.owner) => as.browser.post(`/api/w/${ws.id}/accounts/assignments`, json);

    const res = await assign({ accountIds: [...facebook, reddit, already, foreign], agentId: target.agentId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { assigned: { accountId: string; profile: string }[]; skipped: { accountId: string; reason: string }[] };
    // Facebook accounts take the free profiles by name, in id order; the last one finds none left.
    const [fb1, fb2, fb3] = [...facebook].sort();
    expect(body.assigned).toEqual(
      [
        { accountId: fb1, profile: 'A' },
        { accountId: fb2, profile: 'B' },
        { accountId: reddit, profile: 'A' },
      ].sort((a, b) => (a.accountId < b.accountId ? -1 : 1)),
    );
    expect(body.skipped).toEqual(
      [
        { accountId: fb3, reason: 'no_free_profile' },
        { accountId: already, reason: 'already_assigned' },
        { accountId: foreign, reason: 'not_found' },
      ].sort((a, b) => (a.accountId < b.accountId ? -1 : 1)),
    );
    const { rows } = await systemPool.query<{ id: string; agent_id: string | null; profile: string | null }>(
      'select id, agent_id, profile from social_accounts where id = any($1)',
      [[...facebook, reddit, already]],
    );
    const at = Object.fromEntries(rows.map((row) => [row.id, row.agent_id && `${row.agent_id === target.agentId ? 'target' : 'old'}/${row.profile}`]));
    expect(at[already]).toBe('target/B');
    expect(at[reddit]).toBe('target/A');
    expect(at[fb3]).toBe(fb3 === moving ? 'old/Default' : null);
    // The account that moved took its queued read along, unless it was the one left where it was.
    expect((await jobRow(queued)).agent_id).toBe(fb3 === moving ? old.agentId : target.agentId);
    const updates = await systemPool.query(`select 1 from audit_log where workspace_id = $1 and action = 'social_account.updated'`, [ws.id]);
    expect(updates.rowCount).toBe(3);

    const operator = await addMember(ws, 'bulk-operator', 'operator');
    expect((await assign({ accountIds: [reddit], agentId: target.agentId }, operator)).status).toBe(403);
    expect((await assign({ accountIds: [reddit, reddit], agentId: target.agentId })).status).toBe(400);
    // The same id in another case is the same account.
    expect((await assign({ accountIds: [reddit, reddit.toUpperCase()], agentId: target.agentId })).status).toBe(400);
    expect(await (await assign({ accountIds: [already.toUpperCase()], agentId: target.agentId })).json()).toEqual({
      assigned: [],
      skipped: [{ accountId: already, reason: 'already_assigned' }],
    });
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${old.agentId}/revoke`)).status).toBe(204);
    const revoked = await assign({ accountIds: [reddit], agentId: old.agentId });
    expect(revoked.status).toBe(400);
    expect(await revoked.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    expect((await assign({ accountIds: [reddit], agentId: randomUUID() })).status).toBe(400);
  });

  it('stores, returns and audits the read limits of an account', async () => {
    const ws = await newWorkspace('read-limits');
    const accounts = () => ws.owner.browser.getJson<{ items: { id: string; readLimits: unknown }[] }>(`/api/w/${ws.id}/accounts`);
    const created = await ws.owner.browser.post(`/api/w/${ws.id}/accounts`, {
      platform: 'x',
      handle: 'night-owl',
      readLimits: { dailyRunCap: 12, activeHours: [22, 6] },
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const defaulted = await createAccount(ws, null);
    expect((await accounts()).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id, readLimits: { dailyRunCap: 12, activeHours: [22, 6] } }),
        expect.objectContaining({ id: defaulted, readLimits: { dailyRunCap: 30, activeHours: null } }),
      ]),
    );

    const patch = (json: unknown) => ws.owner.browser.request(`/api/w/${ws.id}/accounts/${id}`, { method: 'PATCH', json });
    expect((await patch({ readLimits: { dailyRunCap: 0, activeHours: null } })).status).toBe(400);
    expect((await patch({ readLimits: { dailyRunCap: 40, activeHours: [9, 9] } })).status).toBe(400);
    expect((await patch({ readLimits: { dailyRunCap: 40, activeHours: null } })).status).toBe(204);
    expect((await patch({ label: 'Night' })).status).toBe(204);
    expect((await accounts()).items.find((a) => a.id === id)?.readLimits).toEqual({ dailyRunCap: 40, activeHours: null });

    const { rows } = await systemPool.query<{ action: string; metadata: Record<string, unknown> }>(
      `select action, metadata from audit_log where workspace_id = $1 and target = $2 order by at, id`,
      [ws.id, id],
    );
    expect(rows.map((r) => r.action)).toEqual(['social_account.created', 'social_account.updated', 'social_account.updated']);
    expect(rows[0]!.metadata).toMatchObject({ readLimits: { dailyRunCap: 12, activeHours: [22, 6] } });
    expect(rows[1]!.metadata).toMatchObject({
      before: { readLimits: { dailyRunCap: 12, activeHours: [22, 6] } },
      after: { readLimits: { dailyRunCap: 40, activeHours: null } },
    });
    expect(rows[2]!.metadata).toMatchObject({ after: { label: 'Night', readLimits: { dailyRunCap: 40, activeHours: null } } });
  });

  it('grants and revokes access for members of the workspace only', async () => {
    const ws = await newWorkspace('grants');
    const accountId = await createAccount(ws, null);
    const { rows } = await systemPool.query<{ id: string }>('select id from member where organization_id = $1', [ws.id]);
    const memberId = rows[0]!.id;
    const grantPath = `/api/w/${ws.id}/accounts/${accountId}/grants/${memberId}`;
    expect((await ws.owner.browser.request(grantPath, { method: 'PUT' })).status).toBe(204);
    const list = await ws.owner.browser.getJson<{ items: { grants: string[] }[] }>(`/api/w/${ws.id}/accounts`);
    expect(list.items[0]!.grants).toEqual([memberId]);
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}/grants/${randomUUID()}`, { method: 'PUT' })).status).toBe(404);
    expect((await ws.owner.browser.request(grantPath, { method: 'DELETE' })).status).toBe(204);
    expect(await auditActions(ws.id)).toEqual(expect.arrayContaining(['social_account.granted', 'social_account.grant_revoked']));
  });

  it('refuses a test read on an unassigned account or a feed of another platform', async () => {
    const ws = await newWorkspace('test-read');
    const agent = await enrollAgent(ws);
    const unassigned = await createAccount(ws, null, 'x');
    const assigned = await createAccount(ws, agent);
    const read = (id: string, source: string) => ws.owner.browser.post(`/api/w/${ws.id}/accounts/${id}/test-read`, { feed: { source } });
    expect((await read(unassigned, 'x.feed')).status).toBe(409);
    expect((await read(assigned, 'reddit.feed')).status).toBe(400);
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A claim straight through the service, as the poll does it, for an agent that cannot authenticate. */
const claimFor = (agent: TestAgent) =>
  hub.app.get(AgentAccess).inTenant(agent.workspaceId, () => hub.app.get(AgentJobsService).claim(agent.agentId));

describe('jobs whose context changed', () => {
  it('moves a leased job to the new assignment once its lease runs out, and asks the old run to stop', async () => {
    const ws = await newWorkspace('reassign-lease');
    const first = await enrollAgent(ws);
    const second = await enrollAgent(ws, { profiles: ['Other'] });
    const accountId = await createAccount(ws, first);
    const jobId = await testRead(ws, accountId);
    const job = (await poll(first)).job!;
    await agentJson(first, `/agent/v1/jobs/${jobId}/start`, { leaseToken: job.leaseToken });
    const patch = await ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}`, {
      method: 'PATCH',
      json: { assignment: { agentId: second.agentId, profile: 'Other' } },
    });
    expect(patch.status).toBe(204);
    const beat = await agentJson<LeaseResponse>(first, `/agent/v1/jobs/${jobId}/heartbeat`, { leaseToken: job.leaseToken });
    expect(beat.cancel).toBe(true);

    await expireLease(jobId);
    await reap();
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued', agent_id: second.agentId, profile: 'Other', cancel_requested: false });
    await makeDue(jobId);
    expect((await poll(first, 50)).job).toBeNull();
    expect((await poll(second)).job).toMatchObject({ id: jobId, profile: 'Other' });
  });

  it('hands a job released by the old agent to the new assignment at once', async () => {
    const ws = await newWorkspace('reassign-release');
    const first = await enrollAgent(ws);
    const second = await enrollAgent(ws, { profiles: ['Other'] });
    const accountId = await createAccount(ws, first);
    const jobId = await testRead(ws, accountId);
    const job = (await poll(first)).job!;
    await ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}`, {
      method: 'PATCH',
      json: { assignment: { agentId: second.agentId, profile: 'Other' } },
    });
    const stopped = { leaseToken: job.leaseToken, status: 'failed', error: { code: 'INTERRUPTED', message: 'cancelled', retryable: false } };
    expect((await agentCall(first, `/agent/v1/jobs/${jobId}/result`, stopped)).status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued', agent_id: second.agentId, not_before_future: false });
    expect((await poll(second)).job?.id).toBe(jobId);
  });

  it('cancels the expired job of an account that was unassigned', async () => {
    const ws = await newWorkspace('unassign-lease');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    await poll(agent);
    const patch = await ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}`, { method: 'PATCH', json: { assignment: null } });
    expect(patch.status).toBe(204);
    expect((await jobRow(jobId)).cancel_requested).toBe(true);
    await expireLease(jobId);
    await reap();
    expect(await jobRow(jobId)).toMatchObject({ state: 'cancelled', error: expect.objectContaining({ code: 'AGENT_OFFLINE' }) });
  });

  it('cancels instead of requeueing the expired jobs of a revoked agent', async () => {
    const ws = await newWorkspace('revoked-lease');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const readId = await testRead(ws, accountId);
    const read = (await poll(agent)).job!;
    await agentJson(agent, `/agent/v1/jobs/${readId}/start`, { leaseToken: read.leaseToken });
    const writeId = await writeComment(agent);
    expect((await poll(agent)).job?.id).toBe(writeId);
    // Revoked behind the hub's back: the account keeps pointing at the agent.
    await systemPool.query('update agents set revoked_at = now() where id = $1', [agent.agentId]);
    await expireLease(readId);
    await expireLease(writeId);
    const summary = await reap();
    expect(summary.cancelled).toBeGreaterThanOrEqual(2);
    expect(await jobRow(readId)).toMatchObject({ state: 'cancelled', error: expect.objectContaining({ code: 'AGENT_OFFLINE' }) });
    expect(await jobRow(writeId)).toMatchObject({ state: 'cancelled', error: expect.objectContaining({ code: 'AGENT_OFFLINE' }) });
  });

  it('cancels a started read of an agent revoked through the API once its lease runs out', async () => {
    const ws = await newWorkspace('revoked-api-lease');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    const job = (await poll(agent)).job!;
    await agentJson(agent, `/agent/v1/jobs/${jobId}/start`, { leaseToken: job.leaseToken });
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/agents/${agent.agentId}/revoke`)).status).toBe(204);
    expect(await jobRow(jobId)).toMatchObject({ state: 'started', cancel_requested: true });
    await expireLease(jobId);
    await reap();
    expect((await jobRow(jobId)).state).toBe('cancelled');
  });

  it('cancels the expired job of a deleted account', async () => {
    const ws = await newWorkspace('deleted-lease');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    const job = (await poll(agent)).job!;
    await agentJson(agent, `/agent/v1/jobs/${jobId}/start`, { leaseToken: job.leaseToken });
    expect((await ws.owner.browser.request(`/api/w/${ws.id}/accounts/${accountId}`, { method: 'DELETE' })).status).toBe(204);
    await expireLease(jobId);
    await reap();
    expect(await jobRow(jobId)).toMatchObject({ state: 'cancelled', error: expect.objectContaining({ code: 'NOT_FOUND' }) });
  });

  it('never hands out a queued job of a revoked agent', async () => {
    const ws = await newWorkspace('revoked-claim');
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    // Posting on, as a poll would say: only the revocation keeps the comment back.
    await systemPool.query('update agents set revoked_at = now(), writes = true where id = $1', [agent.agentId]);
    expect(await claimFor(agent)).toBeNull();
    expect((await jobRow(jobId)).state).toBe('queued');
    await systemPool.query('update agents set revoked_at = null where id = $1', [agent.agentId]);
    expect((await claimFor(agent))?.id).toBe(jobId);
  });
});

describe('results', () => {
  async function unknownWrite(label: string) {
    const ws = await newWorkspace(label);
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    const job = (await poll(agent)).job!;
    await agentJson(agent, `/agent/v1/jobs/${jobId}/start`, { leaseToken: job.leaseToken });
    await expireLease(jobId);
    await reap();
    const { rows } = await systemPool.query<{ id: string }>('select id from agent_jobs where parent_job_id = $1', [jobId]);
    expect((await jobRow(jobId)).state).toBe('unknown');
    return { ws, agent, job, verifyId: rows[0]!.id };
  }

  it('records the late outcome of an unknown write from its lessee and cancels the queued verification', async () => {
    const { agent, job, verifyId } = await unknownWrite('late-result');
    const url = 'https://www.facebook.com/groups/1/posts/2';
    const late = { leaseToken: job.leaseToken, status: 'succeeded', output: { commentUrl: null }, observedUrl: url };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, late)).status).toBe(200);
    const { rows } = await systemPool.query<{ state: string; output: unknown; observed_url: string | null; error: unknown }>(
      'select state, output, observed_url, error from agent_jobs where id = $1',
      [job.id],
    );
    expect(rows[0]).toEqual({ state: 'succeeded', output: { commentUrl: null }, observed_url: url, error: null });
    expect(await jobRow(verifyId)).toMatchObject({ state: 'cancelled' });
    expect((await poll(agent, 50)).job).toBeNull();
    // Settled: a further result is acknowledged and changes nothing.
    const again = { leaseToken: job.leaseToken, status: 'failed', error: { code: 'BAD_INPUT', message: 'x', retryable: false } };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, again)).status).toBe(200);
    expect((await jobRow(job.id)).state).toBe('succeeded');
  });

  it('asks a leased verification to stop when the write reports late', async () => {
    const { agent, job, verifyId } = await unknownWrite('late-result-leased');
    expect((await poll(agent)).job?.id).toBe(verifyId);
    const late = { leaseToken: job.leaseToken, status: 'failed', error: { code: 'UPSTREAM_BROKEN', message: 'refused', retryable: false } };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, late)).status).toBe(200);
    expect(await jobRow(job.id)).toMatchObject({ state: 'failed', error: expect.objectContaining({ code: 'UPSTREAM_BROKEN' }) });
    expect(await jobRow(verifyId)).toMatchObject({ state: 'leased', cancel_requested: true });
  });

  it('keeps an unknown write unknown for any other late result', async () => {
    const { ws, agent, job, verifyId } = await unknownWrite('late-result-other');
    const other = await enrollAgent(ws);
    const succeeded = { status: 'succeeded', output: { commentUrl: null } };
    expect((await agentCall(other, `/agent/v1/jobs/${job.id}/result`, { ...succeeded, leaseToken: job.leaseToken })).status).toBe(409);
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, { ...succeeded, leaseToken: randomUUID() })).status).toBe(409);
    const stillUnknown = { leaseToken: job.leaseToken, status: 'unknown', error: { code: 'WRITE_UNKNOWN', message: 'x', retryable: false } };
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, stillUnknown)).status).toBe(200);
    expect((await jobRow(job.id)).state).toBe('unknown');
    expect((await jobRow(verifyId)).state).toBe('queued');
  });

  it('retries a retryable read failure with backoff, and fails it on the last attempt or when not retryable', async () => {
    const ws = await newWorkspace('retryable');
    const agent = await enrollAgent(ws);
    const accountId = await createAccount(ws, agent);
    const jobId = await testRead(ws, accountId);
    const transient = { status: 'failed', error: { code: 'TIMEOUT', message: 'timeout', retryable: true } };
    const first = (await poll(agent)).job!;
    expect((await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, { ...transient, leaseToken: first.leaseToken })).status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued', attempt: 1, lease_token: null, not_before_future: true });
    expect((await poll(agent, 50)).job).toBeNull();

    await makeDue(jobId);
    const second = (await poll(agent)).job!;
    expect(second).toMatchObject({ id: jobId, attempt: 2 });
    await systemPool.query('update agent_jobs set attempt = 5 where id = $1', [jobId]);
    expect((await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, { ...transient, leaseToken: second.leaseToken })).status).toBe(200);
    expect(await jobRow(jobId)).toMatchObject({ state: 'failed', error: expect.objectContaining({ code: 'TIMEOUT' }) });

    const otherId = await testRead(ws, accountId);
    const third = (await poll(agent)).job!;
    const permanent = { ...transient, error: { ...transient.error, retryable: false }, leaseToken: third.leaseToken };
    expect((await agentCall(agent, `/agent/v1/jobs/${otherId}/result`, permanent)).status).toBe(200);
    expect((await jobRow(otherId)).state).toBe('failed');
  });

  it('never retries a write after it started, even when the failure is retryable', async () => {
    const ws = await newWorkspace('retryable-write');
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    const job = (await poll(agent)).job!;
    await agentJson(agent, `/agent/v1/jobs/${jobId}/start`, { leaseToken: job.leaseToken });
    const transient = { leaseToken: job.leaseToken, status: 'failed', error: { code: 'TIMEOUT', message: 'timeout', retryable: true } };
    expect((await agentCall(agent, `/agent/v1/jobs/${jobId}/result`, transient)).status).toBe(200);
    expect((await jobRow(jobId)).state).toBe('failed');
  });

  it('refuses artifacts that were not uploaded or belong to another job', async () => {
    const ws = await newWorkspace('result-artifacts');
    const agent = await enrollAgent(ws);
    await writeComment(agent);
    const job = (await poll(agent)).job!;
    const bytes = Buffer.from([1, 2, 3, 4]);
    const target = await agentJson<PresignResponse>(agent, '/agent/v1/artifacts/presign', {
      jobId: job.id,
      leaseToken: job.leaseToken,
      contentType: 'image/png',
      size: bytes.length,
    });
    const failed = (artifacts: string[]) => ({
      leaseToken: job.leaseToken,
      status: 'failed',
      error: { code: 'UPSTREAM_BROKEN', message: 'refused', retryable: false },
      artifacts,
    });
    const pending = await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, failed([target.artifactId]));
    expect(pending.status).toBe(422);
    expect(await pending.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, failed([randomUUID()]))).status).toBe(422);

    const put = await fetch(new URL(target.url, hub.url), {
      method: 'PUT',
      headers: { authorization: bearer(agent), ...target.headers },
      body: new Uint8Array(bytes),
    });
    expect(put.status).toBe(204);
    expect((await agentCall(agent, `/agent/v1/jobs/${job.id}/result`, failed([target.artifactId]))).status).toBe(200);
  });

  it('removes the stored file when the upload transaction fails', async () => {
    const ws = await newWorkspace('upload-rollback');
    const agent = await enrollAgent(ws);
    await writeComment(agent);
    const job = (await poll(agent)).job!;
    const bytes = Buffer.from([1, 2, 3, 4]);
    const target = await agentJson<PresignResponse>(agent, '/agent/v1/artifacts/presign', {
      jobId: job.id,
      leaseToken: job.leaseToken,
      contentType: 'image/png',
      size: bytes.length,
    });
    const access = hub.app.get(AgentAccess);
    const original = access.inTenant.bind(access);
    // The file is written inside the transaction; this makes the transaction fail right after.
    const spy = vi.spyOn(access, 'inTenant').mockImplementationOnce((workspaceId, fn) =>
      original(workspaceId, async () => {
        await fn();
        throw new Error('commit failed');
      }),
    );
    const upload = () =>
      fetch(new URL(target.url, hub.url), { method: 'PUT', headers: { authorization: bearer(agent), ...target.headers }, body: new Uint8Array(bytes) });
    try {
      expect((await upload()).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    const store = hub.config.ARTIFACT_STORE;
    if (store.kind !== 'disk') throw new Error('the test hub stores artifacts on disk');
    const file = path.join(store.dir, ws.id, job.id, target.artifactId);
    expect(existsSync(file)).toBe(false);
    const { rows } = await systemPool.query<{ uploaded: boolean }>('select uploaded_at is not null as uploaded from artifacts where id = $1', [
      target.artifactId,
    ]);
    expect(rows[0]!.uploaded).toBe(false);
    expect((await upload()).status).toBe(204);
    expect(existsSync(file)).toBe(true);
  });
});

describe('long-poll edges', () => {
  it('claims nothing for a poll whose client went away', async () => {
    const ws = await newWorkspace('poll-abort');
    const agent = await enrollAgent(ws);
    const gone = new AbortController();
    const pending = fetch(new URL('/agent/v1/poll', hub.url), {
      method: 'POST',
      headers: { authorization: bearer(agent), 'content-type': 'application/json' },
      body: JSON.stringify({ version: MIN_VERSION, waitMs: 15_000 }),
      signal: gone.signal,
    }).catch(() => null);
    await sleep(300);
    gone.abort();
    expect(await pending).toBeNull();
    await sleep(200);
    const jobId = await writeComment(agent);
    await sleep(500);
    expect(await jobRow(jobId)).toMatchObject({ state: 'queued', lease_token: null });
    expect((await poll(agent)).job?.id).toBe(jobId);
  });

  it('claims again after losing the one-running-per-account race', async () => {
    const ws = await newWorkspace('claim-race');
    const agent = await enrollAgent(ws);
    const jobId = await writeComment(agent);
    const service = hub.app.get(AgentJobsService);
    const duplicate = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
    const spy = vi.spyOn(service, 'claim').mockRejectedValueOnce(duplicate);
    try {
      expect((await poll(agent)).job?.id).toBe(jobId);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('enrollment hardening', () => {
  it('caps the enrollment body at 16 kB', async () => {
    const res = await fetch(new URL('/agent/v1/enroll', hub.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'x', hostname: 'h'.repeat(20_000), os: 'linux', version: MIN_VERSION, profiles: [PROFILE] }),
    });
    expect(res.status).toBe(413);
  });

  it('marks both responses that carry a secret as not cacheable', async () => {
    const ws = await newWorkspace('no-store');
    const created = await ws.owner.browser.post(`/api/w/${ws.id}/agents/enrollments`, {});
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const { token } = (await created.json()) as EnrollmentCreated;
    const enrolled = await enrollWith(hub, token);
    expect(enrolled.status).toBe(200);
    expect(enrolled.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 429 RATE_LIMITED to an address that enrolls or fails authentication too often', async () => {
    const local = await startTestHub({ env: { HUB_MIN_AGENT_VERSION: MIN_VERSION, HUB_AGENT_AUTH_LIMIT_PER_MINUTE: '3' } });
    try {
      const ws = await newWorkspace('rate-limit', local);
      const { token } = await createEnrollment(ws);
      const enrolled = await enrollWith(local, token);
      expect(enrolled.status).toBe(200);
      const body = EnrollResponse.parse(await enrolled.json());
      const agent: TestAgent = { workspaceId: body.workspaceId, agentId: body.agentId, secret: body.deviceSecret, hub: local };
      // A redeemed token: well-formed, refused, and it spends from the same budget.
      expect((await enrollWith(local, token)).status).toBe(401);
      expect((await enrollWith(local, token)).status).toBe(401);
      const blocked = await enrollWith(local, token);
      expect(blocked.status).toBe(429);
      expect(await blocked.json()).toEqual({ error: { code: 'RATE_LIMITED', message: expect.any(String) } });

      const whoami = (secret = agent.secret) =>
        fetch(new URL('/agent/v1/whoami', local.url), { headers: { authorization: bearer(agent, secret) } });
      // Successes spend nothing (and are served from the verified-secret cache after the first).
      for (let i = 0; i < 5; i++) expect((await whoami()).status).toBe(200);
      for (let i = 0; i < 3; i++) expect((await whoami('wrong-secret')).status).toBe(401);
      const limited = await whoami('wrong-secret');
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: { code: 'RATE_LIMITED', message: expect.any(String) } });
      expect((await whoami()).status).toBe(429);
    } finally {
      await local.close();
    }
  });
});

describe('long-polls under load', () => {
  it('holds no connection while 30 polls wait, keeps other requests fast, and ends them on shutdown', { timeout: 60_000 }, async () => {
    const local = await startTestHub({ env: { HUB_MIN_AGENT_VERSION: MIN_VERSION } });
    try {
      const ws = await newWorkspace('load', local);
      const agent = await enrollAgent(ws, { target: local });
      const accountId = await createAccount(ws, agent);
      await testRead(ws, accountId);
      const leased = (await poll(agent)).job! satisfies Job;

      const polls = Array.from({ length: 30 }, () => agentCall(agent, '/agent/v1/poll', { version: MIN_VERSION, waitMs: 20_000 }));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const pool = local.app.get<pg.Pool>(APP_POOL);
      expect(pool.totalCount - pool.idleCount).toBe(0);

      let started = Date.now();
      expect((await ws.owner.browser.request(`/api/w/${ws.id}/agents`)).status).toBe(200);
      const beat = await agentCall(agent, `/agent/v1/jobs/${leased.id}/heartbeat`, { leaseToken: leased.leaseToken });
      expect(beat.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(1000);

      started = Date.now();
      local.app.get(NotifyHub).beforeApplicationShutdown();
      const answers = await Promise.all(polls);
      expect(Date.now() - started).toBeLessThan(1000);
      expect(answers.map((res) => res.status)).toEqual(Array.from({ length: 30 }, () => 503));
    } finally {
      await local.close();
    }
  });
});
