import { type AgentId, dayIn, HEALTH_FAILING_SOURCES, SIGNAL_HOT_SCORE, type SystemWorkspaceHealth } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../platform/db/with-tenant.ts';

/** Days the health's counts of posts and leads cover. */
const HEALTH_DAYS = 7;

/** Raw `execute` hands timestamps back as Postgres text; the contract wants ISO. */
const iso = (at: Date | string | null): string | null => (at === null ? null : new Date(at).toISOString());

/**
 * How one workspace runs, for the back office's workspace page: its own sources, its pool
 * subscription, agents, social accounts and the posts and leads of the last 7 days. Runs inside the caller's system transaction
 * (BYPASSRLS), so every query names `workspace_id` itself; none relies on RLS to keep to it.
 * `timezone` is the workspace's: an account's reads count only when they were counted today there.
 * Today is computed with Intl, not Postgres: the stored zone may be a legacy alias (`Asia/Saigon`)
 * that Intl accepts and a Postgres without legacy tzdata rejects.
 */
export async function readWorkspaceHealth(tx: Tx, workspaceId: string, timezone: string, now: Date): Promise<SystemWorkspaceHealth> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const today = dayIn(timezone, now);

  const summary = await tx.execute<{ total: number; enabled: number; failing: number; last_read_at: string | null }>(sql`
    select count(*)::int as total,
           count(*) filter (where s.enabled)::int as enabled,
           count(*) filter (where s.enabled and s.fail_count > 0)::int as failing,
           max(r.started_at) as last_read_at
    from sources s
    left join lateral (
      select r.started_at from runs r where r.source_id = s.id and r.workspace_id = s.workspace_id
      order by r.started_at desc limit 1) r on true
    where s.workspace_id = ${workspaceId}`);

  const failing = await tx.execute<{
    id: string;
    channel: string;
    action: string;
    params: Record<string, string>;
    label: string | null;
    fail_count: number;
    empty_count: number;
    next_run_at: string | null;
    last_error_code: string | null;
  }>(sql`
    select s.id, s.channel, s.action, s.params, s.label, s.fail_count, s.empty_count, s.next_run_at,
      (select r.error_code from runs r
        where r.source_id = s.id and r.workspace_id = s.workspace_id and r.finished_at is not null
        order by r.started_at desc limit 1) as last_error_code
    from sources s
    where s.workspace_id = ${workspaceId} and s.enabled and s.fail_count > 0
    order by s.fail_count desc, s.id
    limit ${HEALTH_FAILING_SOURCES}`);

  const pool = await tx.execute<{ subscribed: boolean; last_delivered_at: string | null; opt_outs: number }>(sql`
    select exists (select 1 from pool_subscriptions p where p.workspace_id = ${workspaceId}) as subscribed,
      (select p.last_delivered_at from pool_subscriptions p where p.workspace_id = ${workspaceId}) as last_delivered_at,
      (select count(*)::int from pool_feed_optouts o where o.workspace_id = ${workspaceId}) as opt_outs`);

  const agents = await tx.execute<{
    id: AgentId;
    hostname: string;
    os: string;
    version: string;
    online: boolean;
    last_seen_at: string | null;
    writes: boolean;
    running_jobs: number;
  }>(sql`
    select a.id, a.hostname, a.os, a.version, a.online, a.last_seen_at, a.writes,
      (select count(*)::int from agent_jobs j
        where j.agent_id = a.id and j.workspace_id = a.workspace_id and j.state in ('leased', 'started')) as running_jobs
    from agents a
    where a.workspace_id = ${workspaceId} and a.revoked_at is null
    order by a.online, a.last_seen_at desc nulls last, a.id`);

  const accounts = await tx.execute<{
    id: string;
    platform: string;
    handle: string;
    label: string | null;
    agent_hostname: string | null;
    locked_until: string | null;
    strikes: number;
    last_error_code: string | null;
    last_error_at: string | null;
    runs_today: number;
    daily_run_cap: number;
  }>(sql`
    select sa.id, sa.platform, sa.handle, sa.label, ag.hostname as agent_hostname,
      case when h.locked_until > ${at} then h.locked_until end as locked_until,
      coalesce(h.strikes, 0) as strikes, h.last_error_code, h.last_error_at,
      case when h.runs_day = ${today}::date then h.runs_today else 0 end as runs_today,
      sa.daily_run_cap
    from social_accounts sa
    left join account_health h on h.social_account_id = sa.id and h.workspace_id = sa.workspace_id
    left join agents ag on ag.id = sa.agent_id and ag.workspace_id = sa.workspace_id
    where sa.workspace_id = ${workspaceId}
    order by sa.platform, lower(sa.handle), sa.id`);

  const since = sql`${at} - make_interval(days => ${HEALTH_DAYS})`;
  const counts = await tx.execute<{ new_items: number; leads: number; hot_leads: number; last_item_at: string | null; last_lead_at: string | null }>(sql`
    select
      (select count(*)::int from items i where i.workspace_id = ${workspaceId} and i.first_seen_at >= ${since}) as new_items,
      (select count(*)::int from leads l where l.workspace_id = ${workspaceId} and l.detected_at >= ${since}) as leads,
      (select count(*)::int from leads l where l.workspace_id = ${workspaceId} and l.detected_at >= ${since} and l.score >= ${SIGNAL_HOT_SCORE}) as hot_leads,
      (select max(i.first_seen_at) from items i where i.workspace_id = ${workspaceId}) as last_item_at,
      (select max(l.detected_at) from leads l where l.workspace_id = ${workspaceId}) as last_lead_at`);

  const s = summary.rows[0]!;
  const c = counts.rows[0]!;
  return {
    sources: {
      total: s.total,
      enabled: s.enabled,
      failing: s.failing,
      lastReadAt: iso(s.last_read_at),
      failingList: failing.rows.map((r) => ({
        id: r.id,
        channel: r.channel,
        action: r.action,
        params: r.params,
        label: r.label,
        failCount: r.fail_count,
        emptyCount: r.empty_count,
        nextRunAt: iso(r.next_run_at),
        lastErrorCode: r.last_error_code,
      })),
    },
    pool: { subscribed: pool.rows[0]!.subscribed, lastDeliveredAt: iso(pool.rows[0]!.last_delivered_at), optOuts: pool.rows[0]!.opt_outs },
    agents: agents.rows.map((r) => ({
      id: r.id,
      hostname: r.hostname,
      os: r.os,
      version: r.version,
      online: r.online,
      lastSeenAt: iso(r.last_seen_at),
      writes: r.writes,
      runningJobs: r.running_jobs,
    })),
    accounts: accounts.rows.map((r) => ({
      id: r.id,
      platform: r.platform,
      handle: r.handle,
      label: r.label,
      agentHostname: r.agent_hostname,
      lockedUntil: iso(r.locked_until),
      strikes: r.strikes,
      lastErrorCode: r.last_error_code,
      lastErrorAt: iso(r.last_error_at),
      runsToday: r.runs_today,
      dailyRunCap: r.daily_run_cap,
    })),
    last7Days: {
      newItems: c.new_items,
      leads: c.leads,
      hotLeads: c.hot_leads,
      lastItemAt: iso(c.last_item_at),
      lastLeadAt: iso(c.last_lead_at),
    },
  };
}
