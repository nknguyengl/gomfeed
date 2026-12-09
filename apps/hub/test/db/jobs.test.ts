import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { workspaceSettings } from '../../src/modules/identity/schema.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { createJobs, defineJob, type Jobs } from '../../src/platform/jobs.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { seedWorkspace } from './helpers.ts';

const A = randomUUID();
const B = randomUUID();

/** Sets the target workspace's timezone; the target is re-read under the payload's workspace. */
const touchSettings = defineJob({
  name: 'test.touch-settings',
  ids: { targetWorkspaceId: z.uuid() },
  queue: { retryLimit: 0 },
  async load(tx, payload) {
    const rows = await tx
      .select()
      .from(workspaceSettings)
      .where(eq(workspaceSettings.workspaceId, payload.targetWorkspaceId));
    return rows[0] ?? null;
  },
  async handle(tx, target) {
    await tx
      .update(workspaceSettings)
      .set({ timezone: 'Europe/Berlin' })
      .where(eq(workspaceSettings.workspaceId, target.workspaceId));
  },
});

/** Ids of jobs that ran, in the order their load saw them, plus whether load got the wrapped tx. */
const ran: { id: string; sameTx: boolean }[] = [];
let wrappedTx: unknown;

const noop = defineJob({
  name: 'test.noop',
  ids: { markerId: z.uuid() },
  async load(tx, payload) {
    ran.push({ id: payload.markerId, sameTx: tx === wrappedTx });
    return {};
  },
  async handle() {},
});

/** Fails when the marker is FAIL_MARKER, so one bad job sits in a batch of good ones. */
const FAIL_MARKER = '00000000-0000-4000-8000-0000000000ff';
const sometimesFails = defineJob({
  name: 'test.sometimes-fails',
  ids: { markerId: z.uuid() },
  queue: { retryLimit: 0 },
  async load(_tx, payload) {
    if (payload.markerId === FAIL_MARKER) throw new Error('marker says fail');
    return {};
  },
  async handle() {},
});

const wrapCalls: string[] = [];

let appPool: pg.Pool;
let systemPool: pg.Pool;
let tenant: TenantDb;
let jobs: Jobs;

async function waitForJob(id: string): Promise<{ state: string; output: unknown }> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    // pgboss tables belong to hub_app (no RLS there; they hold ids only).
    const { rows } = await appPool.query<{ state: string; output: unknown }>(
      'select state::text, output from pgboss.job where id = $1',
      [id],
    );
    const row = rows[0];
    if (row && ['completed', 'failed'].includes(row.state)) return row;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`job ${id} did not finish in time`);
}

async function timezoneOf(workspaceId: string): Promise<string | undefined> {
  const { rows } = await systemPool.query('select timezone from workspace_settings where workspace_id = $1', [
    workspaceId,
  ]);
  return rows[0]?.timezone;
}

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 3 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  tenant = createTenantDb(appPool);
  await seedWorkspace(systemPool, A, 'JobsA');
  await seedWorkspace(systemPool, B, 'JobsB');
  const sink = new Writable({ write: (_chunk, _encoding, callback) => callback() });
  jobs = createJobs({
    connectionString: inject('appUrl'),
    tenantDb: tenant,
    logger: createLogger({ destination: sink }),
    definitions: [touchSettings, noop, sometimesFails],
    async wrap(workspaceId, tx, fn) {
      wrapCalls.push(workspaceId);
      wrappedTx = tx;
      try {
        return await fn();
      } finally {
        wrappedTx = undefined;
      }
    },
  });
  await jobs.start();
});

afterAll(async () => {
  await jobs?.stop();
  await Promise.all([appPool?.end(), systemPool?.end()]);
});

describe('pg-boss jobs', () => {
  it('runs a job whose target belongs to the payload workspace', async () => {
    const id = await tenant.withTenant(A, (tx) => jobs.send(tx, touchSettings, { workspaceId: A, targetWorkspaceId: A }));
    expect(id).toBeTruthy();
    const job = await waitForJob(id!);
    expect(job).toMatchObject({ state: 'completed', output: { outcome: 'done' } });
    expect(await timezoneOf(A)).toBe('Europe/Berlin');
  });

  it('drops a job whose workspaceId does not match the target, without writing', async () => {
    const id = await tenant.withTenant(B, (tx) => jobs.send(tx, touchSettings, { workspaceId: B, targetWorkspaceId: A }));
    await systemPool.query(`update workspace_settings set timezone = 'Asia/Ho_Chi_Minh' where workspace_id = $1`, [A]);
    const job = await waitForJob(id!);
    expect(job).toMatchObject({ state: 'completed', output: { outcome: 'dropped' } });
    expect(await timezoneOf(A)).toBe('Asia/Ho_Chi_Minh');
  });

  it('a send inside a rolled-back transaction leaves no job', async () => {
    let sentId: string | null = null;
    await expect(
      tenant.withTenant(A, async (tx) => {
        sentId = await jobs.send(tx, touchSettings, { workspaceId: A, targetWorkspaceId: A });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(sentId).toBeTruthy();
    const { rows } = await appPool.query('select count(*)::int as n from pgboss.job where id = $1', [sentId]);
    expect(rows[0]?.n).toBe(0);
  });

  it('rejects payloads with fields other than ids', async () => {
    await expect(
      tenant.withTenant(A, (tx) =>
        jobs.send(tx, touchSettings, { workspaceId: A, targetWorkspaceId: A, note: 'x' } as never),
      ),
    ).rejects.toThrow();
  });

  it('purges every job of a workspace', async () => {
    await tenant.withTenant(B, (tx) =>
      jobs.send(tx, touchSettings, { workspaceId: B, targetWorkspaceId: B }, { startAfter: 3600 }),
    );
    expect(await jobs.purgeWorkspace(B)).toBeGreaterThanOrEqual(1);
    const { rows } = await appPool.query(`select count(*)::int as n from pgboss.job where data->>'workspaceId' = $1`, [B]);
    expect(rows[0]?.n).toBe(0);
  });

  it('runs load and handle inside wrap, with the transaction wrap received', async () => {
    const marker = randomUUID();
    const id = await tenant.withTenant(A, (tx) => jobs.send(tx, noop, { workspaceId: A, markerId: marker }));
    await waitForJob(id!);
    expect(ran.find((entry) => entry.id === marker)).toEqual({ id: marker, sameTx: true });
    expect(wrapCalls).toContain(A);
  });

  it('drops a job whose workspace was deleted after it was queued, without running it', async () => {
    const C = randomUUID();
    await seedWorkspace(systemPool, C, 'JobsDeleted');
    const marker = randomUUID();
    await systemPool.query('update organization set deleted_at = now() where id = $1', [C]);
    const id = await tenant.withTenant(C, (tx) => jobs.send(tx, noop, { workspaceId: C, markerId: marker }));
    const job = await waitForJob(id!);
    expect(job).toEqual({ state: 'completed', output: { outcome: 'dropped' } });
    expect(ran.some((entry) => entry.id === marker)).toBe(false);
  });

  it('fails only the job that threw, not the rest of its batch', async () => {
    const ids = await tenant.withTenant(A, async (tx) => {
      const sent: (string | null)[] = [];
      for (const markerId of [randomUUID(), FAIL_MARKER, randomUUID()]) {
        sent.push(await jobs.send(tx, sometimesFails, { workspaceId: A, markerId }));
      }
      return sent;
    });
    const states = await Promise.all(ids.map((id) => waitForJob(id!).then((job) => job.state)));
    expect(states).toEqual(['completed', 'failed', 'completed']);
  });

  it('works through at least 20 jobs a second on one queue', async () => {
    const count = 200;
    const markers = Array.from({ length: count }, () => randomUUID());
    const ids = await tenant.withTenant(A, async (tx) => {
      const sent: string[] = [];
      for (const markerId of markers) sent.push((await jobs.send(tx, noop, { workspaceId: A, markerId }))!);
      return sent;
    });
    const started = Date.now();
    const deadline = started + 30_000;
    let done = 0;
    while (Date.now() < deadline) {
      const { rows } = await appPool.query<{ n: number }>(
        `select count(*)::int as n from pgboss.job where id = any($1::uuid[]) and state = 'completed'`,
        [ids],
      );
      done = rows[0]?.n ?? 0;
      if (done === count) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const perSecond = count / ((Date.now() - started) / 1000);
    expect(done).toBe(count);
    expect(perSecond).toBeGreaterThanOrEqual(20);
  });
});
