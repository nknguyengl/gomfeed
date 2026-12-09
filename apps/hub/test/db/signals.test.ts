import { randomUUID } from 'node:crypto';
import { HUB_SIGNALS_CHANNEL, SignalEvent, SignalInput } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { createPoolDb, type PoolDb } from '../../src/platform/db/with-pool.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { signal } from '../../src/platform/signals.ts';
import { pruneSignalLog } from '../../src/modules/identity/system-signal-reads.ts';
import { expectSqlState, lastSignalId, seedWorkspace, signalsAfter } from './helpers.ts';

const A = randomUUID();
const AGENT = randomUUID();
const INDUSTRY = randomUUID();

let appPool: pg.Pool;
let systemPool: pg.Pool;
let listener: pg.Client;
let tenant: TenantDb;
let poolDb: PoolDb;
const heard: string[] = [];
const quiet = createLogger({ name: 'test', level: 'fatal' });

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  listener = new pg.Client({ connectionString: inject('systemUrl') });
  await listener.connect();
  listener.on('notification', (msg) => {
    if (msg.channel === HUB_SIGNALS_CHANNEL && msg.payload) heard.push(msg.payload);
  });
  await listener.query(`listen ${HUB_SIGNALS_CHANNEL}`);
  tenant = createTenantDb(appPool);
  poolDb = createPoolDb(appPool);
  await seedWorkspace(systemPool, A, 'Signals');
});

afterAll(async () => {
  await Promise.all([appPool?.end(), systemPool?.end(), listener?.end()]);
});

async function heardAfter(count: number): Promise<SignalEvent[]> {
  for (let i = 0; i < 50 && heard.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return heard.splice(0).map((raw) => SignalEvent.parse(JSON.parse(raw)));
}

describe('signal log', () => {
  it('a committed signal is one row and one NOTIFY with the same id', async () => {
    heard.length = 0;
    const before = await lastSignalId(systemPool);
    await tenant.withTenant(A, (tx) => signal(tx, { kind: 'agent', workspaceId: A, agentId: AGENT, status: 'offline' }));
    const rows = await signalsAfter(systemPool, before);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'agent', severity: 'bad', workspace_id: A, payload: { workspaceId: A, agentId: AGENT, status: 'offline' } });
    const [event] = await heardAfter(1);
    expect(event).toMatchObject({ id: rows[0]?.id, kind: 'agent', severity: 'bad', agentId: AGENT, status: 'offline' });
  });

  it('works in the pool frame and fills the indexed columns', async () => {
    heard.length = 0;
    const before = await lastSignalId(systemPool);
    await poolDb.withPool((tx) => signal(tx, { kind: 'read', scope: 'pool', channel: 'facebook', ok: false, new: 0, errorCode: 'RATE_LIMITED', label: 'group 123' }));
    await poolDb.withPool((tx) =>
      signal(tx, { kind: 'classify', scope: 'pool', industryId: INDUSTRY, posts: 4, matched: 2, llmCalls: 4, llmErrors: 1 }),
    );
    const rows = await signalsAfter(systemPool, before);
    expect(rows.map((r) => [r.kind, r.severity, r.channel, r.industry_id])).toEqual([
      ['read', 'warn', 'facebook', null],
      ['classify', 'info', null, INDUSTRY],
    ]);
    expect(await heardAfter(2)).toHaveLength(2);
  });

  it('a rolled-back transaction leaves no row and sends nothing', async () => {
    heard.length = 0;
    const before = await lastSignalId(systemPool);
    await expect(
      tenant.withTenant(A, async (tx) => {
        await signal(tx, { kind: 'notice', workspaceId: A, via: 'telegram' });
        throw new Error('job failed');
      }),
    ).rejects.toThrow('job failed');
    expect(await signalsAfter(systemPool, before)).toEqual([]);
    expect(await heardAfter(1)).toEqual([]);
  });

  it('input outside the contract is dropped without failing the caller', async () => {
    const before = await lastSignalId(systemPool);
    const bad = { kind: 'read', scope: 'workspace', channel: 'facebook', ok: true, new: 1, workspaceId: A, text: 'a post' } as unknown as SignalInput;
    await tenant.withTenant(A, async (tx) => {
      await signal(tx, bad, quiet);
      await signal(tx, { kind: 'ops', text: 'x'.repeat(5000) } as SignalInput, quiet);
    });
    expect(await signalsAfter(systemPool, before)).toEqual([]);
  });

  it('a signal the log refuses does not abort the caller transaction', async () => {
    const before = await lastSignalId(systemPool);
    // An alert with many facts passes the contract but not the payload cap.
    const facts = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`fact${i}`, 'y'.repeat(100)]));
    const written = await tenant.withTenant(A, async (tx) => {
      await signal(tx, { kind: 'alert', key: 'reads:facebook', state: 'opened', level: 'bad', facts }, quiet);
      await signal(tx, { kind: 'notice', workspaceId: A, via: 'discord' });
      return true;
    });
    expect(written).toBe(true);
    expect((await signalsAfter(systemPool, before)).map((r) => r.kind)).toEqual(['notice']);
  });

  it('hub_app can neither read nor change the log, nor write it directly', async () => {
    await expectSqlState(appPool.query('select * from signal_events'), '42501');
    await expectSqlState(appPool.query('update signal_events set severity = $1', ['ok']), '42501');
    await expectSqlState(appPool.query('delete from signal_events'), '42501');
    await expectSqlState(appPool.query(`insert into signal_events (kind, severity) values ('ops', 'info')`), '42501');
  });

  it('hub_system reads and prunes but cannot write rows itself', async () => {
    await expectSqlState(systemPool.query(`insert into signal_events (kind, severity) values ('ops', 'info')`), '42501');
    await expectSqlState(systemPool.query('update signal_events set severity = $1', ['ok']), '42501');
    await systemPool.query(`delete from signal_events where at < now() - interval '30 days'`);
  });

  it('pruning removes signals past the retention window and keeps the rest', async () => {
    const superPool = new pg.Pool({ connectionString: inject('superUrl'), max: 1 });
    try {
      const before = await lastSignalId(systemPool);
      await tenant.withTenant(A, (tx) => signal(tx, { kind: 'notice', workspaceId: A, via: 'telegram' }));
      await superPool.query(`insert into signal_events (at, kind, severity, workspace_id, payload)
        values (now() - interval '8 days', 'notice', 'info', $1::uuid, jsonb_build_object('workspaceId', $1::text, 'via', 'telegram'))`, [A]);
      expect(await pruneSignalLog(systemPool)).toBeGreaterThanOrEqual(1);
      const { rows } = await systemPool.query<{ n: string }>(`select count(*) as n from signal_events where at < now() - interval '7 days'`);
      expect(rows[0]?.n).toBe('0');
      expect((await signalsAfter(systemPool, before)).map((r) => r.kind)).toEqual(['notice']);
    } finally {
      await superPool.end();
    }
  });

  it('signals carry counts, codes and ids only: no post text, author or email', async () => {
    // Every key any kind may carry. A new key fails here until it is checked for personal data.
    const allowed = new Set([
      'kind', 'scope', 'channel', 'ok', 'new', 'errorCode', 'label', 'workspaceId', 'industryId', 'posts', 'matched',
      'llmCalls', 'llmErrors', 'leads', 'score', 'via', 'agentId', 'status', 'task', 'calls', 'errors', 'text', 'key',
      'state', 'level', 'facts',
    ]);
    const keys = SignalInput.options.flatMap((kind) => Object.keys(kind.shape));
    expect(keys.filter((k) => !allowed.has(k))).toEqual([]);
    // Every stored row, whoever wrote it, still reads back as an event of the contract.
    const { rows } = await systemPool.query<{ id: string; at: Date; kind: string; severity: string; payload: object }>(
      'select id, at, kind, severity, payload from signal_events',
    );
    for (const row of rows) {
      const event = { ...row.payload, id: Number(row.id), at: row.at.toISOString(), kind: row.kind, severity: row.severity };
      expect(SignalEvent.safeParse(event).success, JSON.stringify(event)).toBe(true);
    }
  });

  it('PUBLIC cannot execute signals.emit', async () => {
    const { rows } = await systemPool.query<{ ok: boolean }>(
      `select has_function_privilege('public', 'signals.emit(text, text, uuid, uuid, text, jsonb)', 'execute') as ok`,
    );
    expect(rows[0]?.ok).toBe(false);
  });
});
