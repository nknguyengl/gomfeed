import { SIGNAL_LABEL_MAX, type SignalAlertLevel } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { assertConnectionRole, createPool } from '../../platform/db/pool.ts';
import { createSystemDb } from '../../platform/db/with-system.ts';
import type { Tx } from '../../platform/db/with-tenant.ts';
import type { Logger } from '../../platform/logger.ts';
import { signal } from '../../platform/signals.ts';
import {
  LLM_ALERT_WINDOW_MIN,
  READ_ALERT_WINDOW_MIN,
  alertsOf,
  type AlertInputs,
  type OpenAlert,
} from './app/signal-alert-rules.ts';

/** Actor of the alert tick in the audit trail (written only when an alert opens, changes or clears). */
export const SIGNAL_ALERT_ACTOR = 'schedule:signals.alert-tick';

export interface AlertTickResult {
  opened: string[];
  changed: string[];
  cleared: string[];
}

const int = (value: unknown): number => Number(value ?? 0);

/** What the rules read: counts of the rule windows, silent agents, the last read and the sources to read. */
async function readInputs(tx: Tx, poolWithoutClassify: boolean): Promise<AlertInputs> {
  const head = await tx.execute<{ now: Date; last_read: Date | null }>(
    sql`select now() as now, (select max(at) from signal_events where kind = 'read') as last_read`,
  );
  const reads = await tx.execute<{ channel: string; reads: string; failed: string }>(sql`
    select channel, count(*) as reads, count(*) filter (where not (payload->>'ok')::boolean) as failed
    from signal_events
    where kind = 'read' and at > now() - make_interval(mins => ${READ_ALERT_WINDOW_MIN})
    group by channel`);
  const llm = await tx.execute<{ task: string; calls: string | null; errors: string | null }>(sql`
    select case when kind = 'llm' then payload->>'task' else kind end as task,
      sum(coalesce((payload->>'llmCalls')::int, (payload->>'calls')::int)) as calls,
      sum(coalesce((payload->>'llmErrors')::int, (payload->>'errors')::int)) as errors
    from signal_events
    where kind in ('classify', 'detect', 'llm') and at > now() - make_interval(mins => ${LLM_ALERT_WINDOW_MIN})
    group by 1`);
  const agents = await tx.execute<{ id: string; hostname: string; workspace_id: string; last_seen_at: Date | null }>(sql`
    select a.id, a.hostname, a.workspace_id, a.last_seen_at
    from agents a join organization o on o.id = a.workspace_id
    where a.revoked_at is null and not a.online and o.deleted_at is null`);
  const sources = await tx.execute<{ n: string }>(sql`
    select (select count(*) from industry_sources where enabled)
      + (select count(*) from sources s join organization o on o.id = s.workspace_id where s.enabled and o.deleted_at is null) as n`);
  const empty = await tx.execute<{ id: string; name_vi: string; workspaces: string; retired: boolean }>(sql`
    select i.id, i.name_vi, count(*) as workspaces, i.status = 'retired' as retired
    from industries i
    join lead_settings ls on ls.industry_id = i.id
    join organization o on o.id = ls.workspace_id and o.deleted_at is null
    where i.status = 'retired'
      or (i.status = 'approved' and not exists (select 1 from industry_sources s where s.industry_id = i.id and s.enabled))
    group by i.id, i.name_vi, i.status`);
  const tiktok = await tx.execute<{ reached_at: Date | null; reached_ok: boolean | null; last_ok: Date | null; feeds: string; oldest_feed: Date | null }>(sql`
    with reached as (
      select at, (payload->>'ok')::boolean as ok from signal_events
      where kind = 'read' and channel = 'tiktok' and ((payload->>'ok')::boolean or payload->>'errorCode' = 'NEED_SETUP')
      order by at desc limit 1),
    live as (
      -- The TikTok feeds the pool reads: listed by an enabled source of an approved industry that is
      -- a priority one or has a live workspace (the rule of lookup.pool_catalog, which this role cannot call).
      select f.created_at from pool_feeds f
      where f.channel = 'tiktok' and exists (
        select 1 from industry_sources s join industries i on i.id = s.industry_id and i.status = 'approved'
        where s.enabled and s.channel = f.channel and s.action = f.action and s.params = f.params
          and (i.priority or exists (
            select 1 from lead_settings ls join organization o on o.id = ls.workspace_id and o.deleted_at is null
            where ls.industry_id = i.id))))
    select (select at from reached) as reached_at, (select ok from reached) as reached_ok,
      (select max(at) from signal_events where kind = 'read' and channel = 'tiktok' and (payload->>'ok')::boolean) as last_ok,
      (select count(*) from live) as feeds, (select min(created_at) from live) as oldest_feed`);
  const tt = tiktok.rows[0];
  return {
    now: new Date(head.rows[0]!.now),
    lastReadAt: head.rows[0]!.last_read ? new Date(head.rows[0]!.last_read) : null,
    reads: reads.rows.map((r) => ({ channel: r.channel, reads: int(r.reads), failed: int(r.failed) })),
    llm: llm.rows.map((r) => ({ task: r.task, calls: int(r.calls), errors: int(r.errors) })),
    offlineAgents: agents.rows.map((r) => ({
      agentId: r.id,
      hostname: r.hostname,
      workspaceId: r.workspace_id,
      lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at) : null,
    })),
    activeSources: int(sources.rows[0]?.n),
    poolWithoutClassify,
    emptyCatalogs: empty.rows.map((r) => ({ industryId: r.id, industry: r.name_vi.slice(0, SIGNAL_LABEL_MAX), workspaces: int(r.workspaces), retired: r.retired })),
    tiktok: {
      lastReached: tt?.reached_at ? { ok: tt.reached_ok === true, at: new Date(tt.reached_at) } : null,
      lastOkAt: tt?.last_ok ? new Date(tt.last_ok) : null,
      liveFeeds: int(tt?.feeds),
      oldestFeedAt: tt?.oldest_feed ? new Date(tt.oldest_feed) : null,
    },
  };
}

/**
 * One alert tick: computes the alerts the rules call for and brings `signal_alerts` in line, in one
 * transaction with the `alert` signals it sends. A new alert, or one whose level changed, is
 * written and sent as `opened`; one no longer called for is deleted and sent as `cleared`; an
 * unchanged one is left alone (its facts stay those of its opening). Alerts send no Telegram.
 */
export async function tickSignalAlerts(systemPool: pg.Pool, logger?: Logger, options: { poolWithoutClassify?: boolean } = {}): Promise<AlertTickResult> {
  return createSystemDb(systemPool).withSystem(
    'signal alert tick',
    async (tx) => {
      // One tick at a time. An advisory lock, not `for update`: a row lock would make every tick a
      // write, and withSystem would record an audit row each minute an alert stays open.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('signals.alert-tick'))`);
      const wanted = alertsOf(await readInputs(tx, options.poolWithoutClassify ?? false));
      const stored = await tx.execute<{ key: string; severity: SignalAlertLevel; facts: OpenAlert['facts'] }>(
        sql`select key, severity, facts from signal_alerts`,
      );
      const current = new Map(stored.rows.map((r) => [r.key, r]));
      const result: AlertTickResult = { opened: [], changed: [], cleared: [] };
      for (const alert of wanted) {
        const was = current.get(alert.key);
        current.delete(alert.key);
        if (was?.severity === alert.level) continue;
        const facts = JSON.stringify(alert.facts);
        if (was) {
          await tx.execute(sql`update signal_alerts set severity = ${alert.level}, facts = ${facts}::jsonb, updated_at = now() where key = ${alert.key}`);
          result.changed.push(alert.key);
        } else {
          const inserted = await tx.execute(
            sql`insert into signal_alerts (key, severity, facts) values (${alert.key}, ${alert.level}, ${facts}::jsonb) on conflict (key) do nothing`,
          );
          // Another tick wrote it first: it sent the signal too.
          if (inserted.rowCount === 0) continue;
          result.opened.push(alert.key);
        }
        await signal(tx, { kind: 'alert', key: alert.key, state: 'opened', level: alert.level, facts: alert.facts }, logger);
      }
      for (const gone of current.values()) {
        await tx.execute(sql`delete from signal_alerts where key = ${gone.key}`);
        result.cleared.push(gone.key);
        await signal(tx, { kind: 'alert', key: gone.key, state: 'cleared', level: gone.severity, facts: gone.facts }, logger);
      }
      return result;
    },
    { actor: SIGNAL_ALERT_ACTOR },
  );
}

/** The scheduled alert tick, as hub_system on a pool opened for the run only. */
export async function runSignalAlertTick(options: { systemDatabaseUrl: string; logger: Logger; poolWithoutClassify: boolean }): Promise<AlertTickResult> {
  const pool = createPool({ connectionString: options.systemDatabaseUrl, max: 1, applicationName: 'hub-signal-alerts' }, options.logger);
  try {
    await assertConnectionRole(pool, { bypassRls: true });
    const result = await tickSignalAlerts(pool, options.logger, { poolWithoutClassify: options.poolWithoutClassify });
    if (result.opened.length + result.changed.length + result.cleared.length > 0) options.logger.info(result, 'signal alerts changed');
    return result;
  } finally {
    await pool.end();
  }
}
