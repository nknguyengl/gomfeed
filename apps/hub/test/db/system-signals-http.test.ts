import { randomBytes, randomUUID } from 'node:crypto';
import { GROUP_HUB_CAP } from '../../src/modules/discovery/system.ts';
import { HUB_SIGNALS_CHANNEL, SIGNAL_SERIES_DAYS, SignalInput, SignalSnapshot } from '@gomfeed/contracts';
import pg from 'pg';
import type { z } from 'zod';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { NotifyHub } from '../../src/platform/nest/notify-hub.ts';
import { signal } from '../../src/platform/signals.ts';
import { Browser, createWorkspace, signUp, SseReader, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let hub: TestHub;
let admin: SignedUp;
let user: SignedUp;
let adminBrowser: Browser;
let appPool: pg.Pool;
let systemPool: pg.Pool;
let tenant: TenantDb;
let ws: string;
const workspaceName = `Signal room ${randomUUID().slice(0, 6)}`;

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  tenant = createTenantDb(appPool);
  const secret = randomBytes(32).toString('hex');
  // Sign the admin up first: the admin list names a user id, so the hub that serves the back office boots after.
  const signupHub = await startTestHub({ env: { BETTER_AUTH_SECRET: secret } });
  admin = await signUp(signupHub, 'signals-admin');
  user = await signUp(signupHub, 'signals-user');
  ws = await createWorkspace(admin.browser, workspaceName);
  await signupHub.close();
  hub = await startTestHub({ env: { BETTER_AUTH_SECRET: secret, HUB_SYSTEM_ADMINS: admin.userId } });
  adminBrowser = on(hub, admin);
});

afterAll(async () => {
  await hub?.close();
  await Promise.all([appPool?.end(), systemPool?.end()]);
});

/** The same signed-in browser, pointed at another hub. */
function on(target: TestHub, from: SignedUp): Browser {
  const browser = new Browser(target);
  (browser as unknown as { cookies: Map<string, string> }).cookies = (from.browser as unknown as { cookies: Map<string, string> }).cookies;
  return browser;
}

async function snapshot(): Promise<SignalSnapshot> {
  const res = await adminBrowser.request('/api/system/signals');
  expect(res.status).toBe(200);
  return SignalSnapshot.parse(await res.json());
}

async function emit(...inputs: z.input<typeof SignalInput>[]): Promise<void> {
  await tenant.withTenant(ws, async (tx) => {
    for (const input of inputs) await signal(tx, input);
  });
}

async function openSignals(browser: Browser): Promise<SseReader> {
  const res = await browser.request('/api/system/signals/events', { headers: { accept: 'text/event-stream' } });
  if (res.status !== 200) throw new Error(`signal events → ${res.status}: ${await res.text()}`);
  return new SseReader(res);
}

async function seedIndustry(): Promise<string> {
  const name = `Signals ${randomUUID().slice(0, 8)}`;
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
     values ($1, $1, 'Buyers.', '{"realClient":"a","budgetOrDeadline":"b","serviceMatch":"c","detail":"d"}', '{}', '{"services":[],"tone":"","notes":""}', 'approved')
     returning id`,
    [name],
  );
  return rows[0]!.id;
}

describe('signal room access', () => {
  it('answers 404 to a user outside the admin list and to a signed-out visitor, on both routes', async () => {
    for (const route of ['/api/system/signals', '/api/system/signals/events']) {
      expect((await on(hub, user).request(route)).status, route).toBe(404);
      expect((await new Browser(hub).request(route)).status, route).toBe(404);
    }
  });
});

describe('signal room snapshot', () => {
  it('counts the window up to its newest signal, names workspaces and keeps to the contract', async () => {
    const industry = await seedIndustry();
    const before = await snapshot();
    const facebook = before.channels.find((c) => c.channel === 'facebook') ?? { reads: 0, failed: 0 };
    await emit(
      { kind: 'read', scope: 'workspace', workspaceId: ws, channel: 'facebook', ok: true, new: 3 },
      { kind: 'read', scope: 'workspace', workspaceId: ws, channel: 'facebook', ok: false, new: 0, errorCode: 'TIMEOUT' },
      { kind: 'classify', scope: 'workspace', workspaceId: ws, posts: 3, matched: 2, llmCalls: 2, llmErrors: 1 },
      { kind: 'detect', workspaceId: ws, industryId: industry, posts: 2, leads: 1000, llmCalls: 2, llmErrors: 0 },
      { kind: 'lead', workspaceId: ws, score: 0.9 },
      { kind: 'lead', workspaceId: ws, score: 0.5 },
      { kind: 'llm', task: 'score', calls: 2, errors: 1, workspaceId: ws },
      { kind: 'notice', workspaceId: ws, via: 'telegram' },
      { kind: 'ops', text: 'collector restarted' },
    );
    const after = await snapshot();

    expect(after.lastEventId).toBeGreaterThan(before.lastEventId);
    expect(after.channels.find((c) => c.channel === 'facebook')).toMatchObject({ reads: facebook.reads + 2, failed: facebook.failed + 1 });
    expect(after.steps.reads - before.steps.reads).toBe(2);
    expect(after.steps.newPosts - before.steps.newPosts).toBe(3);
    expect(after.steps.classified - before.steps.classified).toBe(3);
    expect(after.steps.considered - before.steps.considered).toBe(2);
    expect(after.outs.leads - before.outs.leads).toBe(1000);
    expect(after.outs.hotLeads - before.outs.hotLeads).toBe(1);
    expect(after.outs.notified - before.outs.notified).toBe(1);
    expect(after.llm.classify.calls - before.llm.classify.calls).toBe(2);
    expect(after.llm.classify.errors - before.llm.classify.errors).toBe(1);
    expect(after.llm.score).toEqual({ calls: before.llm.score.calls + 2, errors: before.llm.score.errors + 1 });

    // Newest first, ops included, each with its workspace's name.
    expect(after.recent[0]).toMatchObject({ kind: 'ops', text: 'collector restarted' });
    expect(after.recent[1]).toMatchObject({ kind: 'notice', via: 'telegram', workspaceName });
    expect(after.recent[0]!.id).toBe(after.lastEventId);
    expect(after.opsNotices[0]).toMatchObject({ id: after.lastEventId, text: 'collector restarted' });

    expect(after.leadsByIndustry.top[0]).toMatchObject({ industryId: industry, leads: 1000 });
    expect(after.groups.capacity).toBe(GROUP_HUB_CAP);
    expect(after.groups.series).toHaveLength(SIGNAL_SERIES_DAYS);
    expect(after.workspaces.series).toHaveLength(SIGNAL_SERIES_DAYS);
    expect(after.workspaces.signupsToday).toBeGreaterThanOrEqual(1);
    expect(after.workspaces.series.at(-1)).toBe(after.workspaces.signupsToday);
  });

  it('lists a failing workspace source with its workspace and the error of its last run', async () => {
    const source = await systemPool.query<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes, next_run_at, enabled, fail_count)
       values ($1, 'facebook', 'group', '{"id":"signal-room-fails"}', 'public', 60, now() + interval '1 day', true, 999) returning id`,
      [ws],
    );
    await systemPool.query(`insert into runs (source_id, workspace_id, started_at, finished_at, error_code) values ($1, $2, now(), now(), 'NEED_SETUP')`, [
      source.rows[0]!.id,
      ws,
    ]);
    const { failingSources } = await snapshot();
    expect(failingSources[0]).toEqual({ scope: 'workspace', channel: 'facebook', workspaceName, failCount: 999, lastErrorCode: 'NEED_SETUP' });
  });
});

describe('signal room stream', () => {
  it('streams committed signals with their workspace name, never rolled-back ones', async () => {
    const stream = await openSignals(adminBrowser);
    try {
      await expect(
        tenant.withTenant(ws, async (tx) => {
          await signal(tx, { kind: 'notice', workspaceId: ws, via: 'discord' });
          throw new Error('job failed');
        }),
      ).rejects.toThrow('job failed');
      await emit({ kind: 'lead', workspaceId: ws, score: 0.8 });
      expect(await stream.nextData()).toMatchObject({ kind: 'lead', score: 0.8, severity: 'ok', workspaceName });
      await emit({ kind: 'ops', text: 'no workspace here' });
      const ops = await stream.nextData<Record<string, unknown>>();
      expect(ops).toMatchObject({ kind: 'ops', text: 'no workspace here' });
      expect(ops).not.toHaveProperty('workspaceName');
    } finally {
      await stream.cancel();
    }
  });

  it('sends resync after losing LISTEN, skips malformed payloads and keeps streaming', async () => {
    const stream = await openSignals(adminBrowser);
    try {
      await systemPool.query('select pg_notify($1, $2)', [HUB_SIGNALS_CHANNEL, '{not json']);
      await systemPool.query('select pg_notify($1, $2)', [HUB_SIGNALS_CHANNEL, JSON.stringify({ kind: 'nope' })]);
      hub.app.get(NotifyHub).simulateConnectionLoss();
      expect(await stream.nextData()).toEqual({ kind: 'resync' });
      await emit({ kind: 'notice', workspaceId: ws, via: 'telegram' });
      expect(await stream.nextData()).toMatchObject({ kind: 'notice', via: 'telegram', workspaceName });
    } finally {
      await stream.cancel();
    }
  });
});
