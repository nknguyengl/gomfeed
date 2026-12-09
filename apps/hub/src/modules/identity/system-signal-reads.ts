import {
  DEFAULT_TIMEZONE,
  SIGNAL_HOT_SCORE,
  SIGNAL_RETENTION_DAYS,
  SIGNAL_SERIES_DAYS,
  SIGNAL_WINDOW_HOURS,
  SignalSnapshot,
} from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { assertConnectionRole, createPool } from '../../platform/db/pool.ts';
import { createSystemDb } from '../../platform/db/with-system.ts';
import type { Tx } from '../../platform/db/with-tenant.ts';
import type { Logger } from '../../platform/logger.ts';
import { GROUP_HUB_CAP } from '../discovery/system.ts';
import { poolFeedLabel } from '../collect/system.ts';
import { READ_ALERT_WINDOW_MIN, readFailureLevel } from './app/signal-alert-rules.ts';

/** Actor of the daily signal pruning in the audit trail. */
export const SIGNAL_PRUNE_ACTOR = 'schedule:signals.prune';

const RECENT = 20;
const AGENTS_LISTED = 8;
const FAILING_SOURCES = 5;
const TOP_INDUSTRIES = 5;
const OPS_NOTICES = 10;

export interface SystemSignals {
  /** The signal room's numbers, counted up to the newest signal at the time of the read. */
  snapshot(): Promise<SignalSnapshot>;
  /** Names of these workspaces (deleted ones included); unknown ids are left out. */
  workspaceNames(ids: readonly string[]): Promise<Map<string, string>>;
}

const int = (value: unknown): number => Number(value ?? 0);
const iso = (value: Date | string): string => new Date(value).toISOString();

/** Back-office reads of the signal log, on the back office's hub_system pool. Reading writes nothing, so no audit row. */
export function createSystemSignals(systemPool: pg.Pool): SystemSignals {
  const system = createSystemDb(systemPool);
  return {
    // Its counts and `lastEventId` must come from one moment, or a signal could be counted twice or not at all.
    snapshot: () => system.withSystem('back office read: signal room', (tx) => readSnapshot(tx), { consistentRead: true }),
    async workspaceNames(ids) {
      if (ids.length === 0) return new Map();
      return system.withSystem('back office read: workspace names', async (tx) => {
        const { rows } = await tx.execute<{ id: string; name: string }>(
          sql`select id, name from organization where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`,
        );
        return new Map(rows.map((r) => [r.id, r.name]));
      });
    },
  };
}

async function readSnapshot(tx: Tx): Promise<SignalSnapshot> {
  const head = await tx.execute<{ now: Date; last: string | null }>(sql`select now() as now, max(id) as last from signal_events`);
  const now = new Date(head.rows[0]!.now);
  const last = int(head.rows[0]!.last);
  const since = sql`now() - make_interval(hours => ${SIGNAL_WINDOW_HOURS})`;
  // Every count stops at `last`, so streamed signals above it add on top without double counting.
  const window = sql`at > ${since} and id <= ${last}`;

  const channels = await tx.execute<{ channel: string; reads: string; failed: string; hour_reads: string; hour_failed: string }>(sql`
    select channel, count(*) as reads, count(*) filter (where not (payload->>'ok')::boolean) as failed,
      count(*) filter (where at > now() - make_interval(mins => ${READ_ALERT_WINDOW_MIN})) as hour_reads,
      count(*) filter (where at > now() - make_interval(mins => ${READ_ALERT_WINDOW_MIN}) and not (payload->>'ok')::boolean) as hour_failed
    from signal_events where kind = 'read' and ${window}
    group by channel order by count(*) desc, channel`);

  const totals = await tx.execute<Record<string, string | null>>(sql`
    select
      count(*) filter (where kind = 'read') as reads,
      sum((payload->>'new')::int) filter (where kind = 'read') as new_posts,
      sum((payload->>'posts')::int) filter (where kind = 'classify') as classified,
      sum((payload->>'posts')::int) filter (where kind = 'detect') as considered,
      sum((payload->>'leads')::int) filter (where kind = 'detect') as leads,
      count(*) filter (where kind = 'lead' and (payload->>'score')::float8 >= ${SIGNAL_HOT_SCORE}) as hot_leads,
      count(*) filter (where kind = 'notice') as notified,
      sum((payload->>'llmCalls')::int) filter (where kind = 'classify') as classify_calls,
      sum((payload->>'llmErrors')::int) filter (where kind = 'classify') as classify_errors,
      sum((payload->>'llmCalls')::int) filter (where kind = 'detect') as detect_calls,
      sum((payload->>'llmErrors')::int) filter (where kind = 'detect') as detect_errors,
      sum((payload->>'calls')::int) filter (where kind = 'llm' and payload->>'task' = 'score') as score_calls,
      sum((payload->>'errors')::int) filter (where kind = 'llm' and payload->>'task' = 'score') as score_errors,
      sum((payload->>'calls')::int) filter (where kind = 'llm' and payload->>'task' = 'draft') as draft_calls,
      sum((payload->>'errors')::int) filter (where kind = 'llm' and payload->>'task' = 'draft') as draft_errors,
      sum((payload->>'calls')::int) filter (where kind = 'llm' and payload->>'task' = 'suggest_industry') as suggest_calls,
      sum((payload->>'errors')::int) filter (where kind = 'llm' and payload->>'task' = 'suggest_industry') as suggest_errors
    from signal_events where ${window}`);
  const t = totals.rows[0] ?? {};

  const recent = await tx.execute<{ id: string; at: Date; kind: string; severity: string; payload: Record<string, unknown>; workspace_name: string | null }>(sql`
    select e.id, e.at, e.kind, e.severity, e.payload, o.name as workspace_name
    from signal_events e left join organization o on o.id = e.workspace_id
    where e.kind <> 'alert' and e.id <= ${last} and e.at > now() - make_interval(days => ${SIGNAL_RETENTION_DAYS})
    order by e.id desc limit ${RECENT}`);

  const agentCounts = await tx.execute<{ online: string; total: string }>(sql`
    select count(*) filter (where a.online) as online, count(*) as total
    from agents a join organization o on o.id = a.workspace_id
    where a.revoked_at is null and o.deleted_at is null`);
  const agentList = await tx.execute<{ id: string; hostname: string; workspace_name: string; online: boolean; last_seen_at: Date | null; running: string }>(sql`
    select a.id, a.hostname, o.name as workspace_name, a.online, a.last_seen_at,
      (select count(*) from agent_jobs j where j.agent_id = a.id and j.state in ('leased', 'started')) as running
    from agents a join organization o on o.id = a.workspace_id
    where a.revoked_at is null and o.deleted_at is null
    order by a.online, a.last_seen_at desc nulls last, a.id
    limit ${AGENTS_LISTED}`);

  const failing = await tx.execute<{
    scope: 'pool' | 'workspace';
    channel: string;
    action: string | null;
    params: Record<string, string> | null;
    workspace_name: string | null;
    fail_count: number;
    last_error_code: string | null;
  }>(sql`
    select * from (
      select 'pool' as scope, d.channel, d.action, d.params, null as workspace_name, d.fail_count, d.last_error_code
      from pool_feeds d
      where d.fail_count > 0 and exists (
        select 1 from industry_sources s
        where s.enabled and s.channel = d.channel and s.action = d.action and s.params = d.params)
      union all
      select 'workspace', s.channel, null, null, o.name, s.fail_count,
        (select r.error_code from runs r where r.source_id = s.id and r.finished_at is not null order by r.started_at desc limit 1)
      from sources s join organization o on o.id = s.workspace_id
      where s.enabled and s.fail_count > 0 and o.deleted_at is null
    ) f
    order by fail_count desc, channel
    limit ${FAILING_SOURCES}`);

  // Days are counted in the hub's default timezone; organization.created_at holds UTC without a zone.
  const today = sql`(now() at time zone ${DEFAULT_TIMEZONE})::date`;
  const createdDay = sql`(o.created_at at time zone 'UTC' at time zone ${DEFAULT_TIMEZONE})::date`;
  const workspaces = await tx.execute<{ total: string; today: string }>(sql`
    select count(*) as total, count(*) filter (where ${createdDay} = ${today}) as today
    from organization o
    where o.deleted_at is null`);
  const signupSeries = await tx.execute<{ n: string }>(sql`
    select count(o.id) as n
    from generate_series(${today} - ${SIGNAL_SERIES_DAYS - 1}::int, ${today}, interval '1 day') d
    left join organization o on ${createdDay} = d::date and o.deleted_at is null
    group by d order by d`);

  const groups = await tx.execute<{ admitted: string; candidates: string; probed: string; retired: string }>(sql`
    select
      (select count(*) from industry_sources where created_by = 'discovery' and enabled) as admitted,
      (select count(*) from group_candidates where state = 'new') as candidates,
      (select count(*) from group_candidates where last_probed_at > ${since}) as probed,
      (select count(*) from group_candidate_scores where verdict = 'retired' and scored_at > ${since}) as retired`);
  const scoredDay = sql`(s.scored_at at time zone ${DEFAULT_TIMEZONE})::date`;
  const admittedSeries = await tx.execute<{ n: string }>(sql`
    select count(s.id) as n
    from generate_series(${today} - ${SIGNAL_SERIES_DAYS - 1}::int, ${today}, interval '1 day') d
    left join group_candidate_scores s on s.verdict = 'admitted' and ${scoredDay} = d::date
    group by d order by d`);

  const byIndustry = await tx.execute<{ industry_id: string; name_vi: string; name_en: string; leads: string }>(sql`
    select e.industry_id, i.name_vi, i.name_en, sum((e.payload->>'leads')::int) as leads
    from signal_events e join industries i on i.id = e.industry_id
    where e.kind = 'detect' and e.at > ${since} and e.id <= ${last}
    group by e.industry_id, i.name_vi, i.name_en
    having sum((e.payload->>'leads')::int) > 0
    order by leads desc, i.name_en
    limit ${TOP_INDUSTRIES}`);

  const alerts = await tx.execute<{ key: string; severity: 'warn' | 'bad'; facts: Record<string, number | string>; opened_at: Date }>(sql`
    select key, severity, facts, opened_at from signal_alerts
    order by severity = 'bad' desc, opened_at desc, key`);

  const ops = await tx.execute<{ id: string; at: Date; text: string }>(sql`
    select id, at, payload->>'text' as text from signal_events
    where kind = 'ops' and id <= ${last} and at > now() - make_interval(days => ${SIGNAL_RETENTION_DAYS})
    order by id desc limit ${OPS_NOTICES}`);

  const g = groups.rows[0]!;
  const w = workspaces.rows[0]!;
  const a = agentCounts.rows[0]!;
  return SignalSnapshot.parse({
    at: now.toISOString(),
    lastEventId: last,
    windowHours: SIGNAL_WINDOW_HOURS,
    channels: channels.rows.map((r) => ({
      channel: r.channel,
      reads: int(r.reads),
      failed: int(r.failed),
      state: readFailureLevel(int(r.hour_reads), int(r.hour_failed)) ?? 'ok',
    })),
    steps: { reads: int(t.reads), newPosts: int(t.new_posts), classified: int(t.classified), considered: int(t.considered) },
    outs: { leads: int(t.leads), hotLeads: int(t.hot_leads), notified: int(t.notified) },
    llm: {
      classify: { calls: int(t.classify_calls), errors: int(t.classify_errors) },
      detect: { calls: int(t.detect_calls), errors: int(t.detect_errors) },
      score: { calls: int(t.score_calls), errors: int(t.score_errors) },
      draft: { calls: int(t.draft_calls), errors: int(t.draft_errors) },
      suggest_industry: { calls: int(t.suggest_calls), errors: int(t.suggest_errors) },
    },
    recent: recent.rows.map((r) => ({
      ...r.payload,
      kind: r.kind,
      id: int(r.id),
      at: iso(r.at),
      severity: r.severity,
      ...(r.workspace_name !== null ? { workspaceName: r.workspace_name } : {}),
    })),
    agents: {
      online: int(a.online),
      total: int(a.total),
      list: agentList.rows.map((r) => ({
        id: r.id,
        hostname: r.hostname,
        workspaceName: r.workspace_name,
        online: r.online,
        lastSeenAt: r.last_seen_at ? iso(r.last_seen_at) : null,
        runningJobs: int(r.running),
      })),
    },
    failingSources: failing.rows.map((r) => ({
      scope: r.scope,
      channel: r.channel,
      ...(r.scope === 'pool' && r.action ? { label: poolFeedLabel(r.action, r.params ?? {}) } : {}),
      ...(r.workspace_name !== null ? { workspaceName: r.workspace_name } : {}),
      failCount: r.fail_count,
      lastErrorCode: r.last_error_code,
    })),
    workspaces: { total: int(w.total), signupsToday: int(w.today), series: signupSeries.rows.map((r) => int(r.n)) },
    groups: {
      admitted: int(g.admitted),
      capacity: GROUP_HUB_CAP,
      candidates: int(g.candidates),
      probed: int(g.probed),
      retired: int(g.retired),
      series: admittedSeries.rows.map((r) => int(r.n)),
    },
    leadsByIndustry: {
      total: int(t.leads),
      top: byIndustry.rows.map((r) => ({ industryId: r.industry_id, nameVi: r.name_vi, nameEn: r.name_en, leads: int(r.leads) })),
    },
    alerts: alerts.rows.map((r) => ({ key: r.key, severity: r.severity, facts: r.facts, openedAt: iso(r.opened_at) })),
    opsNotices: ops.rows.map((r) => ({ id: int(r.id), at: iso(r.at), text: r.text })),
  });
}

/** Removes signals older than SIGNAL_RETENTION_DAYS; returns how many went. */
export async function pruneSignalLog(systemPool: pg.Pool): Promise<number> {
  return createSystemDb(systemPool).withSystem(
    'signal log retention',
    async (tx) => {
      const gone = await tx.execute(sql`delete from signal_events where at < now() - make_interval(days => ${SIGNAL_RETENTION_DAYS})`);
      return gone.rowCount ?? 0;
    },
    { actor: SIGNAL_PRUNE_ACTOR },
  );
}

/**
 * The daily pruning of the signal log. The log crosses workspaces, so it runs as hub_system on a
 * pool opened for the run only.
 */
export async function pruneSignals(options: { systemDatabaseUrl: string; logger: Logger }): Promise<number> {
  const pool = createPool({ connectionString: options.systemDatabaseUrl, max: 1, applicationName: 'hub-signals' }, options.logger);
  try {
    await assertConnectionRole(pool, { bypassRls: true });
    const pruned = await pruneSignalLog(pool);
    if (pruned > 0) options.logger.info({ pruned }, 'signal log pruned');
    return pruned;
  } finally {
    await pool.end();
  }
}
