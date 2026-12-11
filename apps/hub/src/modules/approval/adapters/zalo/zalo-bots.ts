import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, ne, or, isNotNull, sql } from 'drizzle-orm';
import pg from 'pg';
import type { Subscription } from 'rxjs';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import type { TenantDb, Tx } from '../../../../platform/db/with-tenant.ts';
import { workspaceLive } from '../../../../platform/db/workspace-live.ts';
import type { Logger } from '../../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../../platform/nest/db-tokens.ts';
import { NotifyHub } from '../../../../platform/nest/notify-hub.ts';
import { HUB_CONFIG, LOGGER, SECRETS } from '../../../../platform/nest/tokens.ts';
import type { Secrets } from '../../../../platform/secrets.ts';
import { leadSettings } from '../../../leads/system.ts';
import { ZALO_NOTIFY_CHANNEL, ZALO_SECRET } from '../../app/zalo-integration.ts';
import { zaloBots } from '../../schema.ts';
import { botFailureCode, type BotFailure } from '../chat/bot-failure.ts';
import { BotUnauthorized, CARD_EVENTS, type SyncControl } from '../chat/chat-transport.ts';
import { LeaderLock, settlesWithin } from '../chat/leader-lock.ts';
import type { ZaloLanguage } from './notice-render.ts';
import { zaloClient, zaloErrorCode, zaloErrorText, ZaloNetworkError } from './zalo-api.ts';
import { ZaloCards, ZaloQuota } from './zalo-channel.ts';
import { ZaloUpdates, type RunningZaloBot } from './zalo-updates.ts';

/** Test seams of the Zalo bots; `false` runs no bot at all (the leader never starts). */
export interface ZaloOptions {
  /** Name of the leader lock; tests use their own so parallel files do not compete. */
  lockKey?: string;
  /** Wait between attempts to become the leader. */
  retryMs?: number;
  /** Period of the full reconcile and notice sweep. */
  sweepMs?: number;
  /** Wait before polling again after a failure. */
  restartMs?: number;
  /** Seconds one long poll waits for a message. */
  pollSeconds?: number;
  /** After Zalo refused a message over the quota, how long the bot sends nothing. */
  quotaMs?: number;
  /** Liveness query of the lock connection, and the longest wait for any of its queries. */
  pingMs?: number;
  lockTimeoutMs?: number;
  /** Database URL of the lock connection (default `DATABASE_URL`). */
  lockUrl?: string;
}

export const ZALO_OPTIONS = Symbol('ZALO_OPTIONS');

const DEFAULT_LOCK_KEY = 'zalo-bots';
const DEFAULT_RETRY_MS = 15_000;
const DEFAULT_SWEEP_MS = 60_000;
const DEFAULT_PING_MS = 10_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_RESTART_MS = 30_000;
const DEFAULT_POLL_SECONDS = 30;
/** Zalo counts its quota by the hour or the day: try again after an hour. */
const DEFAULT_QUOTA_MS = 60 * 60_000;
/**
 * A poll that ends at once without a message (another poll on the token cuts it short with the
 * same 408 as an empty one) waits this long before the next, so two pollers never spin.
 */
const QUICK_POLL_MS = 1_000;
const QUICK_POLL_WAIT_MS = 2_000;
const SYNC_DEBOUNCE_MS = 1_000;
const STOP_GRACE_MS = 5_000;
const ABORT_GRACE_MS = 2_000;
const LOCK_STOP_MS = 15_000;
const LOCK_SESSION_OPTIONS = '-c tcp_keepalives_idle=10 -c tcp_keepalives_interval=5 -c tcp_keepalives_count=3 -c tcp_user_timeout=25000';
const SYSTEM_ACTOR = { type: 'system', id: 'zalo' } as const;

type ZaloStatus = 'ok' | 'unauthorized' | 'quota';

interface Running {
  workspaceId: string;
  botId: string;
  /** `zalo_bots.updated_at` of the token this bot runs with: a newer one restarts it. */
  updatedAt: number;
  token: string;
  handle: RunningZaloBot;
  polling: Promise<void>;
  events: Subscription;
  stopped: boolean;
  /** Aborts the long poll and the sync's Zalo calls once the stop grace period is over. */
  abort: AbortController;
  /** Ends the long poll at once when the bot stops. */
  pollAbort: AbortController;
  control: SyncControl;
  syncTimer: NodeJS.Timeout | null;
  sync: Promise<void> | null;
  syncAgain: boolean;
  /** Until then nothing is sent (Zalo refused a message over the quota). */
  quotaUntil: number;
}

/**
 * Runs one long-polling Zalo bot per workspace that configured one, on the single hub process
 * holding the leader lock: two polls on one token silently take each other's messages. A NOTIFY
 * from the settings routes reconciles that workspace at once; a sweep reconciles every workspace
 * and syncs every bot's notices. Losing the lock stops every bot before anything else.
 */
@Injectable()
export class ZaloBots implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly lock: LeaderLock | null;
  private readonly running = new Map<string, Running>();
  private readonly draining = new Set<Running>();
  private readonly syncCounts = new Map<string, number>();
  private readonly reconciles = new Map<string, Promise<void>>();
  private readonly apiRoot: string;
  private readonly sweepMs: number;
  private readonly restartMs: number;
  private readonly pollSeconds: number;
  private readonly quotaMs: number;
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;
  private sweepCount = 0;
  private active = false;

  constructor(
    @Inject(ZALO_OPTIONS) options: ZaloOptions | false,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly notifyHub: NotifyHub,
    private readonly cards: ZaloCards,
    private readonly updates: ZaloUpdates,
  ) {
    this.apiRoot = config.HUB_ZALO_API_ROOT;
    this.sweepMs = (options && options.sweepMs) || DEFAULT_SWEEP_MS;
    this.restartMs = (options && options.restartMs) || DEFAULT_RESTART_MS;
    this.pollSeconds = (options && options.pollSeconds) || DEFAULT_POLL_SECONDS;
    this.quotaMs = (options && options.quotaMs) || DEFAULT_QUOTA_MS;
    const lockTimeoutMs = (options && options.lockTimeoutMs) || DEFAULT_LOCK_TIMEOUT_MS;
    this.lock =
      options === false
        ? null
        : new LeaderLock({
            connect: () =>
              new pg.Client({
                connectionString: options.lockUrl ?? config.DATABASE_URL,
                connectionTimeoutMillis: lockTimeoutMs,
                query_timeout: lockTimeoutMs,
                statement_timeout: lockTimeoutMs,
                keepAlive: true,
                keepAliveInitialDelayMillis: 10_000,
                options: LOCK_SESSION_OPTIONS,
              }),
            key: options.lockKey ?? DEFAULT_LOCK_KEY,
            channel: ZALO_NOTIFY_CHANNEL,
            retryMs: options.retryMs ?? DEFAULT_RETRY_MS,
            pingMs: options.pingMs ?? DEFAULT_PING_MS,
            queryTimeoutMs: lockTimeoutMs,
            stopTimeoutMs: LOCK_STOP_MS,
            logger,
            onAcquired: () => this.lead(),
            onLost: () => this.stopAll(),
            onNotify: (workspaceId) => this.reconcile(workspaceId),
          });
  }

  /** Whether this process leads (runs the bots). */
  get leading(): boolean {
    return this.lock?.leading ?? false;
  }

  /** Workspaces whose bot is polling now. */
  get workspaces(): string[] {
    return [...this.running.keys()];
  }

  /** Notice syncs of the workspace's bot that finished, since boot (a test seam). */
  syncsOf(workspaceId: string): number {
    return this.syncCounts.get(workspaceId) ?? 0;
  }

  onApplicationBootstrap(): void {
    this.lock?.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.lock?.stop();
  }

  private async lead(): Promise<void> {
    this.active = true;
    await this.reconcileAll();
    if (!this.active) return;
    this.sweepTimer = setInterval(() => {
      if (this.sweeping || !this.active) return;
      this.sweeping = this.sweep()
        .catch((err: unknown) => this.logger.error({ err }, 'zalo: sweep failed'))
        .finally(() => {
          this.sweeping = null;
        });
    }, this.sweepMs);
  }

  private async sweep(): Promise<void> {
    await this.reconcileAll();
    for (const entry of this.running.values()) this.requestSync(entry, 0);
    this.sweepCount++;
  }

  private async reconcileAll(): Promise<void> {
    let ids: string[];
    try {
      const { rows } = await this.pool.query<{ workspace_id: string }>('select workspace_id from lookup.zalo_workspaces()');
      ids = rows.map((row) => row.workspace_id);
    } catch (err) {
      this.logger.error({ err }, 'zalo: listing the workspaces with a bot failed');
      return;
    }
    const wanted = new Set(ids);
    for (const workspaceId of this.running.keys()) if (!wanted.has(workspaceId)) this.reconcile(workspaceId);
    for (const workspaceId of ids) this.reconcile(workspaceId);
    await Promise.all([...wanted].map((workspaceId) => this.reconciles.get(workspaceId)));
  }

  private reconcile(workspaceId: string): void {
    if (!this.active) return;
    const previous = this.reconciles.get(workspaceId) ?? Promise.resolve();
    const next = previous
      .then(() => this.reconcileNow(workspaceId))
      .catch((err: unknown) => {
        this.logger.error({ err, workspaceId }, 'zalo: reconciling the bot failed');
      })
      .finally(() => {
        if (this.reconciles.get(workspaceId) === next) this.reconciles.delete(workspaceId);
      });
    this.reconciles.set(workspaceId, next);
  }

  private async reconcileNow(workspaceId: string): Promise<void> {
    if (!this.leading || !this.active) return;
    const current = this.running.get(workspaceId);
    const state = await this.tenantDb.withTenant(workspaceId, async (tx) => {
      const [row] = await tx.select().from(zaloBots);
      if (!row || !(await workspaceLive(tx, workspaceId))) return null;
      if (current && current.updatedAt === row.updatedAt.getTime()) return { row, token: null, language: null };
      if (row.status === 'unauthorized') return { row, token: null, language: null };
      const token = await this.secrets.get(tx, { workspaceId, name: ZALO_SECRET, actor: SYSTEM_ACTOR });
      return { row, token, language: await languageOf(tx) };
    });
    if (!state) {
      if (current) await this.stopBot(current);
      return;
    }
    if (current && current.updatedAt === state.row.updatedAt.getTime()) return;
    if (current) await this.stopBot(current);
    if (!state.token || !this.leading || !this.active) return;
    // A quota hit before a restart still holds for the rest of its hour.
    const quotaUntil = state.row.status === 'quota' && state.row.lastErrorAt ? state.row.lastErrorAt.getTime() + this.quotaMs : 0;
    this.startBot(workspaceId, state.row.botId, state.row.updatedAt.getTime(), state.token, state.language ?? 'vi', quotaUntil);
  }

  private startBot(workspaceId: string, botId: string, updatedAt: number, token: string, language: ZaloLanguage, quotaUntil: number): void {
    const abort = new AbortController();
    const client = zaloClient(token, { apiRoot: this.apiRoot });
    const entry: Running = {
      workspaceId,
      botId,
      updatedAt,
      token,
      handle: { workspaceId, botId, client, language, requestSync: () => this.requestSync(entry, 0) },
      polling: Promise.resolve(),
      events: this.notifyHub.stream(workspaceId).subscribe({
        next: (event) => {
          if (CARD_EVENTS.has(event.type)) this.requestSync(entry, SYNC_DEBOUNCE_MS);
        },
        complete: () => this.reconcile(workspaceId),
      }),
      stopped: false,
      abort,
      pollAbort: new AbortController(),
      control: {
        get stopping() {
          return entry.stopped;
        },
        signal: abort.signal,
      },
      syncTimer: null,
      sync: null,
      syncAgain: false,
      quotaUntil,
    };
    this.running.set(workspaceId, entry);
    this.logger.info({ workspaceId, botId }, 'zalo: bot polling');
    if (quotaUntil <= Date.now()) void this.setStatus(entry, 'ok', null);
    entry.polling = this.poll(entry);
    this.requestSync(entry, quotaUntil > Date.now() ? quotaUntil - Date.now() : 0);
  }

  /** Long polls until the bot stops; each message is handled before the next poll. */
  private async poll(entry: Running): Promise<void> {
    // Set after a failed poll, so the next good one clears the error from the settings page once.
    let failed = false;
    while (!entry.stopped) {
      const started = Date.now();
      try {
        const message = await entry.handle.client.getUpdates(this.pollSeconds, entry.pollAbort.signal);
        if (entry.stopped) return;
        if (failed) {
          failed = false;
          await this.setStatus(entry, entry.quotaUntil > Date.now() ? 'quota' : 'ok', null);
        }
        if (message) {
          await this.handle(entry, message);
          continue;
        }
        if (Date.now() - started < QUICK_POLL_MS) await this.wait(entry, QUICK_POLL_WAIT_MS);
      } catch (err) {
        if (entry.stopped) return;
        if (err instanceof BotUnauthorized || zaloErrorCode(err) === 401) {
          await this.unauthorized(entry, err instanceof BotUnauthorized ? err.detail : zaloErrorText(err, entry.token));
          return;
        }
        const detail = zaloErrorText(err, entry.token);
        this.logger.warn({ workspaceId: entry.workspaceId, error: detail }, 'zalo: polling failed');
        failed = true;
        // During a quota pause the time of the quota hit is kept: a restart works out its end from it.
        const overQuota = entry.quotaUntil > Date.now();
        await this.setStatus(entry, overQuota ? 'quota' : 'ok', { code: pollFailureCode(err), detail }, overQuota);
        await this.wait(entry, this.restartMs);
      }
    }
  }

  /** One message; a failure other than a rejected token is logged and the next poll goes on. */
  private async handle(entry: Running, message: Parameters<ZaloUpdates['onMessage']>[1]): Promise<void> {
    try {
      await this.updates.onMessage(entry.handle, message);
    } catch (err) {
      if (err instanceof BotUnauthorized) throw err;
      this.logger.warn({ workspaceId: entry.workspaceId, error: zaloErrorText(err, entry.token) }, 'zalo: handling a message failed');
    }
  }

  /** Waits `ms`, or less when the bot stops. */
  private wait(entry: Running, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        entry.pollAbort.signal.removeEventListener('abort', done);
        resolve();
      }
      entry.pollAbort.signal.addEventListener('abort', done, { once: true });
    });
  }

  /** Zalo rejected the token: the bot stops until an admin saves a token again. */
  private async unauthorized(entry: Running, detail: string): Promise<void> {
    if (entry.stopped) return;
    this.logger.warn({ workspaceId: entry.workspaceId, error: detail }, 'zalo: the bot token was rejected');
    await this.stopBot(entry, false);
    await this.setStatus(entry, 'unauthorized', { code: 'NEED_SETUP', detail });
  }

  /**
   * The bot's health for the settings page, never `updated_at`. Only the row this bot was started
   * from is touched: a token saved since (same bot id, later `updated_at`) keeps its own status, so
   * a late refusal of the old token cannot stop the new one.
   */
  private async setStatus(entry: Running, status: ZaloStatus, failure: BotFailure | null, keepErrorAt = false): Promise<void> {
    try {
      await this.tenantDb.withTenant(entry.workspaceId, async (tx) => {
        const changed = or(ne(zaloBots.status, status), failure === null ? isNotNull(zaloBots.lastError) : sql`true`);
        const lastErrorAt = failure === null ? null : keepErrorAt ? sql`coalesce(${zaloBots.lastErrorAt}, now())` : sql`now()`;
        const sameRow = sql`date_trunc('milliseconds', ${zaloBots.updatedAt}) = ${new Date(entry.updatedAt)}`;
        await tx
          .update(zaloBots)
          .set({ status, lastError: failure?.detail ?? null, lastErrorCode: failure?.code ?? null, lastErrorAt })
          .where(and(eq(zaloBots.botId, entry.botId), sameRow, changed));
      });
    } catch (err) {
      this.logger.error({ err, workspaceId: entry.workspaceId }, 'zalo: recording the bot status failed');
    }
  }

  private requestSync(entry: Running, delayMs: number): void {
    if (entry.stopped || !this.active) return;
    if (entry.sync) {
      entry.syncAgain = true;
      return;
    }
    if (entry.syncTimer) return;
    entry.syncTimer = setTimeout(() => {
      entry.syncTimer = null;
      if (entry.stopped || entry.sync) return;
      entry.sync = this.runSync(entry).finally(() => {
        entry.sync = null;
        this.draining.delete(entry);
        this.syncCounts.set(entry.workspaceId, this.syncsOf(entry.workspaceId) + 1);
        if (entry.syncAgain) {
          entry.syncAgain = false;
          this.requestSync(entry, 0);
        }
      });
    }, delayMs);
  }

  /** Lead notices first, then reply notices; nothing while over the quota. */
  private async runSync(entry: Running): Promise<void> {
    if (entry.quotaUntil > Date.now()) return;
    const wasOverQuota = entry.quotaUntil > 0;
    try {
      entry.handle.language = await this.tenantDb.withTenant(entry.workspaceId, languageOf);
    } catch (err) {
      this.logger.warn({ err, workspaceId: entry.workspaceId }, 'zalo: reading the workspace language failed');
    }
    for (const [what, sync] of [
      ['lead notice', () => this.cards.sync(entry.handle, entry.control)],
      ['reply notice', () => this.cards.replies(entry.handle, entry.control)],
    ] as const) {
      if (entry.stopped) return;
      try {
        await sync();
      } catch (err) {
        if (err instanceof BotUnauthorized) return this.unauthorized(entry, err.detail);
        if (err instanceof ZaloQuota) return this.overQuota(entry, err.detail);
        if (!entry.abort.signal.aborted) this.logger.error({ err, workspaceId: entry.workspaceId }, `zalo: ${what} sync failed`);
      }
    }
    if (wasOverQuota && !entry.stopped) {
      entry.quotaUntil = 0;
      await this.setStatus(entry, 'ok', null);
    }
  }

  /**
   * Zalo refused a message over the bot's quota: nothing is sent for an hour, then the sync tries
   * again. The notice refused stays unsent (it goes out once the quota allows), so nothing repeats.
   */
  private async overQuota(entry: Running, detail: string): Promise<void> {
    entry.quotaUntil = Date.now() + this.quotaMs;
    this.logger.warn({ workspaceId: entry.workspaceId, error: detail }, 'zalo: over the bot quota, sending again in an hour');
    await this.setStatus(entry, 'quota', { code: 'RATE_LIMITED', detail });
    entry.syncAgain = false;
    setTimeout(() => this.requestSync(entry, 0), this.quotaMs).unref();
  }

  private async detach(entry: Running): Promise<void> {
    entry.stopped = true;
    entry.pollAbort.abort();
    entry.events.unsubscribe();
    if (entry.syncTimer) clearTimeout(entry.syncTimer);
    entry.syncTimer = null;
    if (entry.sync) this.draining.add(entry);
    if (this.running.get(entry.workspaceId) === entry) this.running.delete(entry.workspaceId);
  }

  /**
   * Stops the bot: the long poll ends now, no new sync starts. With `waitForWork`, the message and
   * the notice being handled get a grace period, then their Zalo calls are aborted. Without it
   * (called from inside the bot's own work) nothing is awaited.
   */
  private async stopBot(entry: Running, waitForWork = true): Promise<void> {
    await this.detach(entry);
    if (!waitForWork) return;
    const work = Promise.all([entry.polling, entry.sync]);
    if (await settlesWithin(work, STOP_GRACE_MS)) return;
    entry.abort.abort();
    if (!(await settlesWithin(work, ABORT_GRACE_MS))) {
      this.logger.warn({ workspaceId: entry.workspaceId }, 'zalo: the bot did not stop within its grace period');
    }
  }

  private async stopAll(): Promise<void> {
    this.active = false;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    await Promise.all([...this.running.values(), ...this.draining].map((entry) => this.stopBot(entry)));
    const pending = Promise.all([...this.reconciles.values(), this.sweeping]);
    if (!(await settlesWithin(pending, STOP_GRACE_MS))) this.logger.warn('zalo: a reconcile did not finish within the grace period');
    await Promise.all([...this.running.values(), ...this.draining].map((entry) => this.stopBot(entry)));
  }
}

/** The workspace's language for lead texts (vi until the workspace has lead settings). */
async function languageOf(tx: Tx): Promise<ZaloLanguage> {
  const [row] = await tx.select({ language: leadSettings.language }).from(leadSettings);
  return row?.language === 'en' ? 'en' : 'vi';
}

/** What a failed poll means: Zalo's own error code when it answered, otherwise unreachable or failing. */
function pollFailureCode(err: unknown): BotFailure['code'] {
  const code = zaloErrorCode(err);
  if (code !== null) return botFailureCode(code);
  return err instanceof ZaloNetworkError ? 'UNREACHABLE' : 'UPSTREAM_BROKEN';
}
