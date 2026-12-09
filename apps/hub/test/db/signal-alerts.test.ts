import { randomUUID } from 'node:crypto';
import { SIGNAL_OPS_TEXT_MAX } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { tickSignalAlerts } from '../../src/modules/identity/system-signal-alerts.ts';
import { createSystemSignals } from '../../src/modules/identity/system-signal-reads.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { createOpsNotifier, recordingOpsNotifier } from '../../src/platform/ops-notifier.ts';
import { signal } from '../../src/platform/signals.ts';
import { expectSqlState, lastSignalId, seedWorkspace, signalsAfter } from './helpers.ts';

// Instagram is read by no other DB test, so its counts here are this file's own.
const CHANNEL = 'instagram';
const KEY = `reads:${CHANNEL}`;
const A = randomUUID();
const quiet = createLogger({ name: 'test', level: 'fatal' });

let appPool: pg.Pool;
let systemPool: pg.Pool;
let superPool: pg.Pool;
let tenant: TenantDb;

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  superPool = new pg.Pool({ connectionString: inject('superUrl'), max: 1 });
  tenant = createTenantDb(appPool);
  await seedWorkspace(systemPool, A, 'Alerts');
});

afterAll(async () => {
  await Promise.all([appPool?.end(), systemPool?.end(), superPool?.end()]);
});

async function reads(ok: number, failed: number): Promise<void> {
  await tenant.withTenant(A, async (tx) => {
    for (let i = 0; i < ok + failed; i++) {
      const fine = i < ok;
      await signal(tx, { kind: 'read', scope: 'workspace', workspaceId: A, channel: CHANNEL, ok: fine, new: 0, ...(fine ? {} : { errorCode: 'NEED_SETUP' as const }) });
    }
  });
}

async function alertSignalsAfter(id: number) {
  return (await signalsAfter(systemPool, id, 'alert')).filter((r) => r.payload.key === KEY);
}

async function storedAlert() {
  const { rows } = await systemPool.query<{ severity: string; facts: object }>('select severity, facts from signal_alerts where key = $1', [KEY]);
  return rows[0];
}

async function tickAudits(): Promise<number> {
  const { rows } = await superPool.query<{ n: number }>(
    `select count(*)::int as n from audit_log where action = 'system.write' and metadata->>'reason' = 'signal alert tick'`,
  );
  return rows[0]!.n;
}

describe('threshold alerts', () => {
  it('opens, raises and clears an alert once each, sending one signal per change', async () => {
    await tickSignalAlerts(systemPool, quiet);

    let before = await lastSignalId(systemPool);
    await reads(7, 3);
    expect((await tickSignalAlerts(systemPool, quiet)).opened).toContain(KEY);
    expect(await storedAlert()).toEqual({ severity: 'warn', facts: { channel: CHANNEL, reads: 10, failed: 3, rate: 0.3 } });
    expect((await alertSignalsAfter(before)).map((r) => [r.severity, r.payload.state, r.payload.level])).toEqual([['warn', 'opened', 'warn']]);

    before = await lastSignalId(systemPool);
    await reads(0, 8);
    expect((await tickSignalAlerts(systemPool, quiet)).changed).toContain(KEY);
    expect(await storedAlert()).toMatchObject({ severity: 'bad', facts: { reads: 18, failed: 11 } });
    expect((await alertSignalsAfter(before)).map((r) => [r.payload.state, r.payload.level])).toEqual([['opened', 'bad']]);

    // Nothing changed: nothing written, nothing sent, no audit row.
    before = await lastSignalId(systemPool);
    const audited = await tickAudits();
    const again = await tickSignalAlerts(systemPool, quiet);
    expect(again).toEqual({ opened: [], changed: [], cleared: [] });
    expect(await alertSignalsAfter(before)).toEqual([]);
    expect(await tickAudits()).toBe(audited);

    // The failed reads leave the window.
    await superPool.query(`update signal_events set at = now() - interval '2 hours' where kind = 'read' and channel = $1`, [CHANNEL]);
    before = await lastSignalId(systemPool);
    expect((await tickSignalAlerts(systemPool, quiet)).cleared).toContain(KEY);
    expect(await storedAlert()).toBeUndefined();
    expect((await alertSignalsAfter(before)).map((r) => [r.severity, r.payload.state])).toEqual([['ok', 'cleared']]);
  });

  it('the snapshot lists open alerts, bad first', async () => {
    await superPool.query(`insert into signal_alerts (key, severity, facts, opened_at) values
      ('test:warn-new', 'warn', '{"n":1}', now()), ('test:bad-old', 'bad', '{"n":2}', now() - interval '1 hour')`);
    try {
      const keys = (await createSystemSignals(systemPool).snapshot()).alerts.map((a) => a.key).filter((k) => k.startsWith('test:'));
      expect(keys).toEqual(['test:bad-old', 'test:warn-new']);
    } finally {
      await superPool.query(`delete from signal_alerts where key like 'test:%'`);
    }
  });

  it('hub_app can neither read nor write the alerts', async () => {
    await expectSqlState(appPool.query('select * from signal_alerts'), '42501');
    await expectSqlState(appPool.query(`insert into signal_alerts (key, severity) values ('x', 'bad')`), '42501');
    await expectSqlState(appPool.query('delete from signal_alerts'), '42501');
  });
});

describe('operator notice history', () => {
  async function opsAfter(id: number, count: number) {
    for (let i = 0; i < 50; i++) {
      const rows = await signalsAfter(systemPool, id, 'ops');
      if (rows.length >= count) return rows;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return signalsAfter(systemPool, id, 'ops');
  }

  it('sends the notice and records it as an ops signal, cut to the text limit', async () => {
    const telegram = vi.fn<typeof fetch>(async () => new Response('{"ok":true}', { status: 200 }));
    const ops = recordingOpsNotifier(createOpsNotifier({ apiRoot: 'https://tg.test', token: '1:fake', chatId: '1', fetch: telegram }, quiet), appPool, quiet);
    const before = await lastSignalId(systemPool);
    ops.notify('x'.repeat(3000));
    const rows = await opsAfter(before, 1);
    expect(telegram).toHaveBeenCalledOnce();
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.payload.text)).toHaveLength(SIGNAL_OPS_TEXT_MAX);
  });

  it('still records the notice when Telegram fails, and when none is configured', async () => {
    const down = vi.fn<typeof fetch>(async () => new Response('{"ok":false}', { status: 500 }));
    const failing = recordingOpsNotifier(createOpsNotifier({ apiRoot: 'https://tg.test', token: '1:fake', chatId: '1', fetch: down }, quiet), appPool, quiet);
    const unconfigured = recordingOpsNotifier(createOpsNotifier(null, quiet), appPool, quiet);
    const before = await lastSignalId(systemPool);
    failing.notify('Telegram is down');
    unconfigured.notify('No Telegram here');
    const texts = (await opsAfter(before, 2)).map((r) => r.payload.text).sort();
    expect(down).toHaveBeenCalledOnce();
    expect(texts).toEqual(['No Telegram here', 'Telegram is down']);
  });
});
