import { Inject, Injectable } from '@nestjs/common';
import { Channel, feedOfSource, isErrorCode, isReadWarningCode, ReadFeedOutput, type ErrorCode, type JobError } from '@gomfeed/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import { recordAudit } from '../../../platform/audit.ts';
import { tenantFrame } from '../../../platform/db/tenant-frame.ts';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import { defineJob, type Jobs, type ScheduleContext } from '../../../platform/jobs.ts';
import type { Logger } from '../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { signal } from '../../../platform/signals.ts';
import { HUB_CONFIG, JOBS, LOGGER } from '../../../platform/nest/tokens.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { SocialAccounts } from '../../accounts/index.ts';
import { AgentJobsService, isResting, type FinishedJob } from '../../agents/index.ts';
import type { RsshubFetcher } from '../adapters/rsshub-client.ts';
import { mapFeedRows } from '../domain/item-mapping.ts';
import { emptyStreakWarning, isSystemOnly, opencliLimit, planNextRun } from '../domain/source-rules.ts';
import { runs, sources } from '../schema.ts';
import { ItemStore } from './item-store.ts';
import { PoolDelivery } from './pool-delivery.ts';
import { PublicReadGates, readPublic, type ReadOutcome } from './public-read.ts';
import { RsshubSlots, WORKSPACE_SLOTS } from './rsshub-slots.ts';

/** DI token of the RSSHub reader (the worker supervisor; a fake in tests). */
export const RSSHUB_FETCHER = Symbol('RSSHUB_FETCHER');

export { RSSHUB_CONCURRENCY, WORKSPACE_SLOTS } from './rsshub-slots.ts';

/**
 * Workspace reads, holding or waiting for a slot, past which the scheduler starts no new one: a
 * short queue keeps the slot busy between ticks without a backlog that outlives its runs.
 */
export const WORKSPACE_BACKLOG = WORKSPACE_SLOTS + 3;

/**
 * An rsshub run whose read started this long ago lost its process (the worker answers or times
 * out well before). The clock restarts when the read gets an RSSHub slot, not when it queues.
 */
const STALE_RSSHUB_MINUTES = 15;

/** An agent read still queued this long, for an agent that is offline or revoked, is given up. */
export const STALE_QUEUED_READ_MINUTES = 15;

/** Open rsshub runs a workspace may have before run-now refuses another (one tenant must not hold every slot). */
const RSSHUB_RUN_NOW_PER_WORKSPACE = 1;

/** Due sources one tick looks at per workspace; the rest are due again next minute. */
const DUE_BATCH = 50;

type SourceRow = typeof sources.$inferSelect;

/** Characters a source label holds, as the source form allows. */
const LABEL_MAX = 100;

/** The name a read found for a Facebook group nobody labelled yet, as the label to give its source. */
/** An agent older than TikTok reading refuses the job as bad input: the member updates it. */
export const TIKTOK_OLD_AGENT = 'This agent cannot read TikTok yet: update the agent on the computer (restart it to update), then run the source again';

function groupLabel(source: SourceRow, outcome: ReadOutcome): { label?: string } {
  if (!outcome.ok || !outcome.title || source.label !== null || source.channel !== 'facebook' || source.action !== 'group') return {};
  return { label: [...outcome.title].slice(0, LABEL_MAX).join('') };
}
type WithTenant = ScheduleContext['withTenant'];


/**
 * Why no run was started for an opencli source (the account guard, a missing account or feed, a
 * run already open). `account`: the refusal holds for every source of the account until `retryAt`
 * (null: unknown).
 */
type AgentRunStart =
  | { ok: true; runId: string }
  | { ok: false; code: ErrorCode; message: string; account: boolean; retryAt: Date | null };

export interface TickSummary {
  workspaces: number;
  /** Runs opened this tick (rsshub reads started, agent jobs enqueued). */
  started: number;
  /** Open runs closed because their read can no longer report. */
  swept: number;
}

const channelOf = (source: SourceRow): Channel => Channel.parse(source.channel);

/**
 * Reads sources and records runs. An rsshub source is read by the hub (RSSHub worker) outside any
 * transaction: a short transaction opens the run, the read runs detached, a new transaction
 * stores the items. An opencli source becomes a `read.feed` job of its account's agent; the run is
 * finished from `AgentHooks.jobFinished`, in the transaction that records the job's result.
 */
@Injectable()
export class CollectRunner {
  /** rsshub reads of this process by run id: the stale sweep leaves them alone, shutdown awaits them. */
  private readonly inFlight = new Map<string, Promise<void>>();
  private closing = false;
  /** Ticks so far: the workspace list starts one further each tick, so no workspace always goes first. */
  private ticks = 0;

  /** `collect.fetch`: the rsshub read of a run that run-now opened, started once that transaction committed. */
  readonly fetchJob = defineJob({
    name: 'collect.fetch',
    ids: { runId: z.uuid() },
    // A read is not worth repeating later: the next tick reads the source again.
    queue: { retryLimit: 0 },
    load: (_tx, payload) => this.openRsshubRun(payload.runId),
    handle: async (_tx, target, payload) => {
      // Detached from the job's transaction: the read must not hold it open.
      tenantFrame.exit(() => this.startRead(payload.workspaceId, target.source, target.runId, this.appTenant));
    },
  });

  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(JOBS) private readonly jobs: Jobs,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(RSSHUB_FETCHER) private readonly rsshub: RsshubFetcher,
    private readonly tenant: TenantTx,
    private readonly store: ItemStore,
    private readonly accounts: SocialAccounts,
    private readonly agentJobs: AgentJobsService,
    private readonly slots: RsshubSlots,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL'>,
    private readonly delivery: PoolDelivery,
    private readonly gates: PublicReadGates,
  ) {}

  /** A short tenant transaction on the app pool, for work outside a schedule (tests, detached reads). */
  private readonly appTenant: WithTenant = (workspaceId, fn) =>
    this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, () => fn(tx)));

  /**
   * `collect.tick`, every minute: per workspace that collects through the hub, close runs that can
   * no longer finish, then start the due sources. Never a second open run of a source, at most one
   * new agent read per account and tick, and at most one anonymous read per workspace and tick,
   * queued while fewer than WORKSPACE_BACKLOG wait for the workspace slots. Workspaces take turns
   * being first, so one with many due rsshub sources reads them one a turn and never holds up
   * another; the pool keeps a slot of its own.
   */
  async tick(context?: ScheduleContext): Promise<TickSummary> {
    const withTenant = context?.withTenant ?? this.appTenant;
    // Lists only workspaces whose cutover is done; the legacy collector still reads the others.
    const { rows } = await this.pool.query<{ workspace_id: string }>('select workspace_id from lookup.collecting_workspaces()');
    const summary: TickSummary = { workspaces: rows.length, started: 0, swept: 0 };
    const first = rows.length ? this.ticks++ % rows.length : 0;
    for (const { workspace_id: workspaceId } of [...rows.slice(first), ...rows.slice(0, first)]) {
      try {
        summary.swept += await withTenant(workspaceId, () => this.sweep());
        const due = await withTenant(workspaceId, () => this.dueSources());
        const accountsThisTick = new Set<string>();
        let readThisTick = false;
        for (const source of due) {
          if (source.backend === 'public') {
            if (readThisTick || this.slots.load('workspace') >= WORKSPACE_BACKLOG || this.closing) continue;
            const runId = await withTenant(workspaceId, () => this.openRun(source.id));
            if (!runId) continue;
            readThisTick = true;
            this.startRead(workspaceId, source, runId, withTenant);
            summary.started++;
            continue;
          }
          const accountId = source.socialAccountId;
          if (!accountId || accountsThisTick.has(accountId)) continue;
          accountsThisTick.add(accountId);
          try {
            const started = await withTenant(workspaceId, async () => {
              const result = await this.startAgentRun(source);
              if (!result.ok && result.code !== 'BUSY') await this.defer(source, result);
              return result;
            });
            if (started.ok) summary.started++;
          } catch (err) {
            // Rolled back with its run; the other sources of the workspace still start.
            this.logger.warn({ err, workspaceId, sourceId: source.id }, 'collect: could not start an agent read');
          }
        }
        if (this.config.POOL) {
          // What the system reads for the workspace's industry: served from the pool, no read, no slot.
          try {
            await withTenant(workspaceId, () => this.delivery.deliver());
          } catch (err) {
            this.logger.warn({ err, workspaceId }, 'collect: could not deliver from the pool');
          }
        }
      } catch (err) {
        this.logger.error({ err, workspaceId }, 'collect tick failed for a workspace');
      }
    }
    return summary;
  }

  /**
   * Enabled sources whose time has come and that have no open run; an opencli source also needs
   * an account with no open run of any source (one read per account at a time).
   */
  private dueSources(): Promise<SourceRow[]> {
    return this.tenant.tx
      .select()
      .from(sources)
      .where(
        and(
          eq(sources.enabled, true),
          sql`${sources.nextRunAt} <= now()`,
          sql`not exists (select 1 from runs r where r.source_id = ${sources.id} and r.finished_at is null)`,
          sql`(${sources.backend} = 'public' or (${sources.socialAccountId} is not null and not exists (
            select 1 from runs r join sources o on o.id = r.source_id
            where r.finished_at is null and o.social_account_id = ${sources.socialAccountId})))`,
        ),
      )
      .orderBy(sources.nextRunAt, sources.id)
      .limit(DUE_BATCH);
  }

  /**
   * A source the account guard (or a missing feed) refused stops being due until the guard opens
   * again, or for one period when that is unknown: otherwise it would come first in every tick's
   * due list and push the readable sources out of it. A refusal of the account defers every due
   * source of that account.
   */
  private async defer(source: SourceRow, refusal: { account: boolean; retryAt: Date | null }): Promise<void> {
    const until = refusal.retryAt ?? new Date(Date.now() + source.everyMinutes * 60_000);
    const which = refusal.account && source.socialAccountId ? eq(sources.socialAccountId, source.socialAccountId) : eq(sources.id, source.id);
    await this.tenant.tx
      .update(sources)
      .set({ nextRunAt: until })
      .where(and(which, sql`${sources.nextRunAt} < ${until.toISOString()}::timestamptz`));
  }

  /** Opens a run; null when the source has one open already (the partial unique index decides). */
  private async openRun(sourceId: string): Promise<string | null> {
    const tx = this.tenant.tx;
    const result = await tx.execute<{ id: string }>(sql`
      insert into runs (workspace_id, source_id) values (${this.tenant.workspaceId}, ${sourceId})
      on conflict (source_id) where finished_at is null do nothing
      returning id`);
    const runId = result.rows[0]?.id ?? null;
    if (runId) await notify(tx, { type: 'source.run', workspaceId: this.tenant.workspaceId, sourceId, runId });
    return runId;
  }

  /**
   * The account guard decides; when it lets the read through, the run and its job are created
   * together. The guard keeps the account row locked, so the "one read per account" check below
   * and the daily cap hold for a run-now racing the tick or another run-now.
   */
  private async startAgentRun(source: SourceRow): Promise<AgentRunStart> {
    if (!source.socialAccountId) {
      return { ok: false, code: 'AGENT_OFFLINE', message: 'The source has no social account to read with', account: false, retryAt: null };
    }
    const channel = channelOf(source);
    const feed = feedOfSource(channel, source.action, source.params);
    if (!feed) return { ok: false, code: 'BAD_INPUT', message: `No agent read for ${channel}.${source.action}`, account: false, retryAt: null };
    const guard = await this.accounts.readGuard(source.socialAccountId, new Date(), { lock: true });
    if (!guard.ok) return { ok: false, code: guard.code, message: guard.message, account: true, retryAt: guard.retryAt };
    const busy = await this.tenant.tx.execute(sql`
      select 1 from runs r join sources o on o.id = r.source_id
      where r.finished_at is null and o.social_account_id = ${source.socialAccountId} limit 1`);
    if (busy.rows.length > 0) {
      return { ok: false, code: 'BUSY', message: 'The account is reading a source already', account: true, retryAt: null };
    }
    const runId = await this.openRun(source.id);
    if (!runId) return { ok: false, code: 'BUSY', message: 'The source is being read already', account: false, retryAt: null };
    const jobId = await this.agentJobs.enqueue({
      kind: 'read.feed',
      input: { feed, limit: opencliLimit(channel, source.maxItems) },
      agentId: guard.agentId,
      profile: guard.profile,
      socialAccountId: source.socialAccountId,
    });
    await this.tenant.tx.update(runs).set({ jobId }).where(eq(runs.id, runId));
    return { ok: true, runId };
  }

  /**
   * `POST /sources/:id/run`, in the request transaction: past the schedule, not past the account
   * guard. An rsshub read starts through `collect.fetch` once this transaction commits; a workspace
   * gets RSSHUB_RUN_NOW_PER_WORKSPACE of them at once (409 RATE_LIMITED beyond), so the RSSHub
   * slots this hub shares between tenants never queue one tenant's clicks.
   */
  async runNow(userId: string, sourceId: string): Promise<string> {
    const tx = this.tenant.tx;
    const [source] = await tx.select().from(sources).where(eq(sources.id, sourceId));
    if (!source) throw new HubHttpError(404, 'NOT_FOUND', 'No such source in this workspace');
    let runId: string;
    if (isSystemOnly(channelOf(source), source.action)) {
      // These spend a quota or a forum's patience the whole hub shares: only their schedule reads them.
      throw new HubHttpError(409, 'RATE_LIMITED', 'This source is read on its schedule only');
    } else if (source.backend === 'public') {
      await this.limitRsshubRunNow();
      const opened = await this.openRun(source.id);
      if (!opened) throw new HubHttpError(409, 'BUSY', 'The source is being read already');
      runId = opened;
      await this.jobs.send(tx, this.fetchJob, { workspaceId: this.tenant.workspaceId, runId });
    } else {
      const started = await this.startAgentRun(source);
      if (!started.ok) throw new HubHttpError(409, started.code, started.message);
      runId = started.runId;
    }
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: userId },
      action: 'source.run',
      target: source.id,
      metadata: { runId },
    });
    return runId;
  }

  /** Refuses a run-now while the workspace has its share of rsshub reads open (counted under a workspace lock). */
  private async limitRsshubRunNow(): Promise<void> {
    const tx = this.tenant.tx;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rsshub-run-now:${this.tenant.workspaceId}`}, 0))`);
    const { rows } = await tx.execute<{ open: number }>(sql`
      select count(*)::int as open from runs r join sources s on s.id = r.source_id
      where r.finished_at is null and s.backend = 'public'`);
    if ((rows[0]?.open ?? 0) >= RSSHUB_RUN_NOW_PER_WORKSPACE) {
      throw new HubHttpError(409, 'RATE_LIMITED', 'Another public read of this workspace is in progress; try again in a minute');
    }
  }

  /** The open rsshub run `collect.fetch` should read; null drops the job (run closed or source gone). */
  private async openRsshubRun(runId: string): Promise<{ source: SourceRow; runId: string } | null> {
    const [row] = await this.tenant.tx
      .select({ source: sources })
      .from(runs)
      .innerJoin(sources, eq(sources.id, runs.sourceId))
      .where(and(eq(runs.id, runId), isNull(runs.finishedAt), eq(sources.backend, 'public')));
    return row ? { source: row.source, runId } : null;
  }

  /** Reads an rsshub source detached from the caller; the result is stored in a new transaction. */
  private startRead(workspaceId: string, source: SourceRow, runId: string, withTenant: WithTenant): void {
    const task = this.readRun(workspaceId, source, runId, withTenant)
      .catch((err: unknown) => this.logger.error({ err, workspaceId, sourceId: source.id, runId }, 'collect: storing an rsshub read failed'))
      .finally(() => this.inFlight.delete(runId));
    this.inFlight.set(runId, task);
  }

  /**
   * Waits for an RSSHub slot, restarts the run's clock (the stale sweep counts from the real start,
   * not from the queueing), reads, and stores the outcome. A run closed while it waited (another
   * hub process swept it, the source was deleted) is not read.
   */
  private async readRun(workspaceId: string, source: SourceRow, runId: string, withTenant: WithTenant): Promise<void> {
    const log = { workspaceId, sourceId: source.id, runId };
    let outcome: ReadOutcome;
    await this.slots.acquire('workspace');
    try {
      const started = await withTenant(workspaceId, () =>
        this.tenant.tx
          .update(runs)
          .set({ startedAt: sql`now()` })
          .where(and(eq(runs.id, runId), isNull(runs.finishedAt)))
          .returning({ id: runs.id }),
      );
      if (started.length === 0) {
        this.logger.warn(log, 'collect: the run was closed while it waited for RSSHub; not read');
        return;
      }
      outcome = await this.read(source);
    } finally {
      this.slots.release('workspace');
    }
    if (!(await withTenant(workspaceId, () => this.finish(runId, outcome)))) {
      this.logger.warn({ ...log, code: outcome.ok ? null : outcome.code }, 'collect: the run was closed during the read; its result is dropped');
    }
  }

  private read(source: SourceRow): Promise<ReadOutcome> {
    return readPublic(
      this.rsshub,
      { channel: channelOf(source), action: source.action, params: source.params, maxItems: source.maxItems },
      () => this.closing,
      this.gates.budgets,
    );
  }

  /**
   * Closes an open run with its outcome: stores the items, plans the next run (backoff, empty
   * streak) and announces the run, and the items when some were new or edited. A run closed
   * meanwhile (swept, source deleted) is left as it is: false.
   */
  private async finish(runId: string, outcome: ReadOutcome): Promise<boolean> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const [open] = await tx
      .select({ source: sources })
      .from(runs)
      .innerJoin(sources, eq(sources.id, runs.sourceId))
      .where(and(eq(runs.id, runId), isNull(runs.finishedAt)))
      .for('update');
    if (!open) return false;
    const { source } = open;
    const hadItemsBefore = await this.store.sourceHasItems(source.id);
    const counts = outcome.ok ? await this.store.upsert(source.id, outcome.feed.items) : { new: 0, updated: 0 };
    const fetched = outcome.ok ? outcome.feed.items.length : 0;
    const empty = outcome.ok && fetched === 0 ? (outcome.empty ?? null) : null;
    const plan = planNextRun(source, { code: outcome.ok ? null : outcome.code, fetched, hadItemsBefore, retryAt: outcome.ok ? null : outcome.retryAt, empty }, new Date());
    const warnings = outcome.ok ? [...outcome.feed.warnings] : [];
    if (empty) warnings.push({ code: empty });
    if (plan.emptyStreak) warnings.push(emptyStreakWarning(plan.emptyCount));
    await tx
      .update(runs)
      .set({
        finishedAt: sql`now()`,
        fetched,
        new: counts.new,
        updated: counts.updated,
        errorCode: outcome.ok ? null : outcome.code,
        errorMessage: outcome.ok ? null : outcome.message.slice(0, 2000),
        warnings,
      })
      .where(eq(runs.id, runId));
    await tx
      .update(sources)
      .set({ nextRunAt: plan.nextRunAt, failCount: plan.failCount, emptyCount: plan.emptyCount, suspectCount: plan.suspectCount, ...groupLabel(source, outcome) })
      .where(eq(sources.id, source.id));
    await notify(tx, { type: 'source.run', workspaceId, sourceId: source.id, runId });
    if (counts.new + counts.updated > 0) await notify(tx, { type: 'items.changed', workspaceId });
    await signal(
      tx,
      { kind: 'read', scope: 'workspace', workspaceId, channel: channelOf(source), ok: outcome.ok, new: counts.new, ...(outcome.ok ? {} : { errorCode: outcome.code }) },
      this.logger,
    );
    return true;
  }

  /** `AgentHooks.jobFinished`: the `read.feed` job of an open run reported (or was given up on). */
  async jobFinished(job: FinishedJob): Promise<void> {
    if (job.kind !== 'read.feed') return;
    const [open] = await this.tenant.tx
      .select({ runId: runs.id, channel: sources.channel })
      .from(runs)
      .innerJoin(sources, eq(sources.id, runs.sourceId))
      .where(and(eq(runs.jobId, job.id), isNull(runs.finishedAt)));
    if (!open) return;
    await this.finish(open.runId, this.jobOutcome(Channel.parse(open.channel), job));
  }

  private jobOutcome(channel: Channel, job: FinishedJob): ReadOutcome {
    if (job.state !== 'succeeded') {
      const code = job.error?.code ?? 'INTERRUPTED';
      const message = job.error?.message ?? `The agent job ended ${job.state}`;
      // An agent older than TikTok reading refuses the job before running it; any other refusal keeps its words.
      const oldAgent = code === 'BAD_INPUT' && channel === 'tiktok' && message.startsWith('job refused:');
      return { ok: false, code, message: oldAgent ? TIKTOK_OLD_AGENT : message };
    }
    const output = ReadFeedOutput.safeParse(job.output);
    if (!output.success) return { ok: false, code: 'UPSTREAM_BROKEN', message: 'The agent job returned no feed rows' };
    // Agents older than these codes send none; other entries are the agent's own words, not for the hub.
    const empty = output.data.warnings.find(isReadWarningCode);
    return { ok: true, feed: mapFeedRows(channel, output.data.rows), ...(empty ? { empty } : {}) };
  }

  /**
   * Closes runs whose read can no longer report: an rsshub run of a process that died (its read
   * started too long ago and does not run here), an agent run whose job ended without a hook
   * (cancelled, pruned), and an agent run whose job has waited STALE_QUEUED_READ_MINUTES for an
   * agent that is offline or revoked (the job is cancelled; BROWSER_OFFLINE, as for a closed
   * browser, so the account is not penalised and the source keeps its schedule). Without the last
   * one a powered-off agent would hold the account's runs open, and its sources, for good. A read
   * still queued when its agent starts to rest is given up at once, and its source is due again when
   * its account may read, not a whole period later.
   */
  private async sweep(): Promise<number> {
    const tx = this.tenant.tx;
    const stale = await tx.execute<{ id: string; job_id: string | null; account_id: string | null; state: string | null; code: string | null; message: string | null; abandoned: boolean; resting: boolean }>(sql`
      select r.id, r.job_id, s.social_account_id as account_id, j.state, j.error->>'code' as code, j.error->>'message' as message,
        coalesce(j.state = 'queued', false) as abandoned, coalesce(${isResting(sql`j.agent_id`)}, false) as resting
      from runs r
      join sources s on s.id = r.source_id
      left join agent_jobs j on j.id = r.job_id
      where r.finished_at is null and (
        (s.backend = 'public' and r.started_at < now() - make_interval(mins => ${STALE_RSSHUB_MINUTES}))
        or (r.job_id is not null and (j.id is null or j.state in ('succeeded', 'failed', 'unknown', 'cancelled')))
        or (j.state = 'queued' and j.created_at < now() - make_interval(mins => ${STALE_QUEUED_READ_MINUTES})
            and not exists (
              select 1 from social_accounts a join agents g on g.id = a.agent_id
              where a.id = s.social_account_id and g.id = j.agent_id and g.revoked_at is null and g.online))
        or (j.state = 'queued' and ${isResting(sql`j.agent_id`)})
      )`);
    let swept = 0;
    for (const row of stale.rows) {
      if (this.inFlight.has(row.id)) continue;
      if (row.abandoned && row.job_id) {
        const code: ErrorCode = row.resting ? 'AGENT_RESTING' : 'BROWSER_OFFLINE';
        const message = row.resting
          ? 'The agent rests: several of its accounts were asked to verify themselves'
          : `No agent took the read within ${STALE_QUEUED_READ_MINUTES} minutes: the agent is offline or revoked`;
        const error: JobError = { code, message, retryable: true };
        // An agent leased it meanwhile: the read runs after all, and its result closes the run.
        if (!(await this.agentJobs.cancelQueued(row.job_id, error))) continue;
        const guard = row.resting && row.account_id ? await this.accounts.readGuard(row.account_id) : null;
        const retryAt = guard && !guard.ok ? guard.retryAt : null;
        if (await this.finish(row.id, { ok: false, code, message, ...(retryAt ? { retryAt } : {}) })) swept++;
        continue;
      }
      const code: ErrorCode = row.code && isErrorCode(row.code) ? row.code : 'INTERRUPTED';
      const message = row.message ?? (row.state ? `The agent job ended ${row.state}` : 'The read stopped without a result');
      if (await this.finish(row.id, { ok: false, code, message })) swept++;
    }
    return swept;
  }

  /** Resolves once every read this process started has been stored. */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight.values()]);
  }

  /** Shutdown: no new reads; stopping the worker ends the reads in flight, which are stored as INTERRUPTED. */
  async close(): Promise<void> {
    this.closing = true;
    await this.rsshub.close();
    await this.idle();
  }
}
