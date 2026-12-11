import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { and, eq, ne, or, isNotNull, sql } from 'drizzle-orm';
import type { Bot } from 'grammy';
import pg from 'pg';
import type { Subscription } from 'rxjs';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import type { TenantDb, Tx } from '../../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../../platform/nest/db-tokens.ts';
import { NotifyHub } from '../../../../platform/nest/notify-hub.ts';
import { HUB_CONFIG, LOGGER, SECRETS } from '../../../../platform/nest/tokens.ts';
import type { Secrets } from '../../../../platform/secrets.ts';
import { TELEGRAM_NOTIFY_CHANNEL, TELEGRAM_SECRET } from '../../app/telegram-integration.ts';
import { telegramBots } from '../../schema.ts';
import { botFailureCode, type BotFailure } from '../chat/bot-failure.ts';
import { BotUnauthorized, CARD_EVENTS, type SyncControl } from '../chat/chat-transport.ts';
import { CardSync } from './card-sync.ts';
import { LeaderLock, settlesWithin } from './leader-lock.ts';
import { isTelegramNetworkError, telegramBot, telegramErrorCode, telegramErrorText } from './telegram-api.ts';
import { TelegramUpdates, type RunningBot } from './telegram-updates.ts';
import { workspaceLive } from '../../../../platform/db/workspace-live.ts';

/** Test seams of the Telegram bots; `false` runs no bot at all (the leader never starts). */
export interface TelegramOptions {
  /** Name of the leader lock; tests use their own so parallel files do not compete. */
  lockKey?: string;
  /** Wait between attempts to become the leader. */
  retryMs?: number;
  /** Period of the full reconcile and card sweep. */
  sweepMs?: number;
  /** Wait before polling again after a 409 or a failure grammY gave up on. */
  restartMs?: number;
  /** After a 409, how long the next poll must run without one before the status is `ok` again. */
  conflictClearMs?: number;
  /** Liveness query of the lock connection, and the longest wait for any of its queries. */
  pingMs?: number;
  lockTimeoutMs?: number;
  /** Database URL of the lock connection (default `DATABASE_URL`); tests route it through a proxy. */
  lockUrl?: string;
}

export const TELEGRAM_OPTIONS = Symbol('TELEGRAM_OPTIONS');

const DEFAULT_LOCK_KEY = 'telegram-bots';
const DEFAULT_RETRY_MS = 15_000;
const DEFAULT_SWEEP_MS = 60_000;
const DEFAULT_PING_MS = 10_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
/** A lead change wakes the sync after this, so a burst of changes is one sync. */
const SYNC_DEBOUNCE_MS = 1_000;
/** Another poll held the token (409), or polling failed: try again after this. */
const DEFAULT_RESTART_MS = 30_000;
/**
 * Telegram reports the 409 to a poll only when another one starts, about 30 s (one long poll)
 * into it when both keep polling: a restarted poll counts as clear after two of those.
 */
const DEFAULT_CONFLICT_CLEAR_MS = 60_000;
/** Stopping a bot waits this long at most for the update and the card being handled... */
const STOP_GRACE_MS = 5_000;
/** ...then aborts the Telegram calls in flight and waits this long more. */
const ABORT_GRACE_MS = 2_000;
/** Longest wait for the lock to stop on shutdown, the bots' grace periods included. */
const LOCK_STOP_MS = 15_000;
/**
 * Server-side keepalive of the lock session: the server drops it, and so frees the lock for a
 * standby, about 25 s after the network to this process died (the default is hours). Keepalives
 * do not run while the server has unacknowledged data (a NOTIFY for this session), so
 * `tcp_user_timeout` bounds that case the same way.
 */
const LOCK_SESSION_OPTIONS = '-c tcp_keepalives_idle=10 -c tcp_keepalives_interval=5 -c tcp_keepalives_count=3 -c tcp_user_timeout=25000';
const SYSTEM_ACTOR = { type: 'system', id: 'telegram' } as const;

interface Running {
  workspaceId: string;
  botId: bigint;
  /** `telegram_bots.updated_at` of the token this bot runs with: a newer one restarts it. */
  updatedAt: number;
  bot: Bot;
  handle: RunningBot;
  polling: Promise<void>;
  events: Subscription;
  stopped: boolean;
  /** Aborts the Telegram calls of the running sync once the stop grace period is over. */
  abort: AbortController;
  control: SyncControl;
  syncTimer: NodeJS.Timeout | null;
  /** The sync running now; stopping waits for it. */
  sync: Promise<void> | null;
  syncAgain: boolean;
  /** Sets the status back to `ok` once a poll started after a 409 has run long enough. */
  clearTimer: NodeJS.Timeout | null;
}

/**
 * Runs one long-polling bot per workspace that configured one, on the single hub process holding
 * the leader lock (two polls on one token conflict). A NOTIFY from the settings routes reconciles
 * that workspace at once; a sweep reconciles every workspace and syncs every bot's cards. Losing
 * the lock stops every bot before anything else.
 */
@Injectable()
export class TelegramBots implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly lock: LeaderLock | null;
  private readonly running = new Map<string, Running>();
  /** Bots no longer running whose last sync has not finished yet; stopping everything waits for them too. */
  private readonly draining = new Set<Running>();
  /** Finished card syncs per workspace, since boot (a test seam). */
  private readonly syncCounts = new Map<string, number>();
  /** Reconciles of one workspace run one after the other. */
  private readonly reconciles = new Map<string, Promise<void>>();
  private readonly restartTimers = new Map<string, NodeJS.Timeout>();
  private readonly apiRoot: string;
  private readonly sweepMs: number;
  private readonly restartMs: number;
  private readonly conflictClearMs: number;
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;
  private sweepCount = 0;
  /** Between taking the lead and losing it: only then does anything start (a bot, a sync, a timer). */
  private active = false;

  constructor(
    @Inject(TELEGRAM_OPTIONS) options: TelegramOptions | false,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly notifyHub: NotifyHub,
    private readonly cards: CardSync,
    private readonly updates: TelegramUpdates,
  ) {
    this.apiRoot = config.HUB_TELEGRAM_API_ROOT;
    this.sweepMs = (options && options.sweepMs) || DEFAULT_SWEEP_MS;
    this.restartMs = (options && options.restartMs) || DEFAULT_RESTART_MS;
    this.conflictClearMs = (options && options.conflictClearMs) || DEFAULT_CONFLICT_CLEAR_MS;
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
            channel: TELEGRAM_NOTIFY_CHANNEL,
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

  /** Attempts to take the leader lock, and sweeps finished while leading (both since boot). */
  get progress(): { lockAttempts: number; sweeps: number } {
    return { lockAttempts: this.lock?.attempts ?? 0, sweeps: this.sweepCount };
  }

  /** Card syncs of the workspace's bot that finished, since boot. */
  syncsOf(workspaceId: string): number {
    return this.syncCounts.get(workspaceId) ?? 0;
  }

  onApplicationBootstrap(): void {
    // Not awaited: booting never waits for the lock.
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
      // One sweep at a time; stopping waits for the one running.
      if (this.sweeping || !this.active) return;
      this.sweeping = this.sweep()
        .catch((err: unknown) => this.logger.error({ err }, 'telegram: sweep failed'))
        .finally(() => {
          this.sweeping = null;
        });
    }, this.sweepMs);
  }

  /**
   * Reconciles every workspace, then asks every bot for a card sync. Each bot syncs on its own: a
   * slow one (rate limited, say) holds back no other, and one already syncing syncs once more after.
   */
  private async sweep(): Promise<void> {
    await this.reconcileAll();
    for (const entry of this.running.values()) this.requestSync(entry, 0);
    this.sweepCount++;
  }

  /** Every workspace with a bot gets one running; a bot whose workspace has none any more stops. */
  private async reconcileAll(): Promise<void> {
    let ids: string[];
    try {
      const { rows } = await this.pool.query<{ workspace_id: string }>('select workspace_id from lookup.telegram_workspaces()');
      ids = rows.map((row) => row.workspace_id);
    } catch (err) {
      this.logger.error({ err }, 'telegram: listing the workspaces with a bot failed');
      return;
    }
    const wanted = new Set(ids);
    for (const workspaceId of this.running.keys()) if (!wanted.has(workspaceId)) this.reconcile(workspaceId);
    for (const workspaceId of ids) this.reconcile(workspaceId);
    await Promise.all([...wanted].map((workspaceId) => this.reconciles.get(workspaceId)));
  }

  /** Queues a reconcile of the workspace behind the one running. */
  private reconcile(workspaceId: string): void {
    if (!this.active) return;
    const previous = this.reconciles.get(workspaceId) ?? Promise.resolve();
    const next = previous
      .then(() => this.reconcileNow(workspaceId))
      .catch((err: unknown) => {
        this.logger.error({ err, workspaceId }, 'telegram: reconciling the bot failed');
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
      const [row] = await tx.select().from(telegramBots);
      // A deleted workspace keeps its bot row until the purge, but its bot stops now.
      if (!row || !(await workspaceLive(tx, workspaceId))) return null;
      // The token is decrypted only when the bot (re)starts.
      if (current && current.updatedAt === row.updatedAt.getTime()) return { row, token: null };
      if (row.status === 'unauthorized') return { row, token: null };
      const token = await this.secrets.get(tx, { workspaceId, name: TELEGRAM_SECRET, actor: SYSTEM_ACTOR });
      return { row, token };
    });
    if (!state) {
      if (current) await this.stopBot(current);
      return;
    }
    if (current && current.updatedAt === state.row.updatedAt.getTime()) return;
    if (current) await this.stopBot(current);
    if (!state.token || !this.leading || !this.active) return;
    this.startBot(workspaceId, state.row.botId, state.row.updatedAt.getTime(), state.token, state.row.status === 'conflict');
  }

  /** `conflicted`: the last poll ended with a 409, so the status stays `conflict` until this one proves clear. */
  private startBot(workspaceId: string, botId: bigint, updatedAt: number, token: string, conflicted: boolean): void {
    this.clearRestart(workspaceId);
    const bot = telegramBot(token, { apiRoot: this.apiRoot });
    const abort = new AbortController();
    const entry: Running = {
      workspaceId,
      botId,
      updatedAt,
      bot,
      handle: { workspaceId, botId: botId.toString(), api: bot.api, requestSync: () => this.requestSync(entry, 0) },
      polling: Promise.resolve(),
      events: this.notifyHub.stream(workspaceId).subscribe({
        next: (event) => {
          if (CARD_EVENTS.has(event.type)) this.requestSync(entry, SYNC_DEBOUNCE_MS);
        },
        // The stream ends when the workspace is deleted: stop the bot now, not at the next sweep.
        complete: () => this.reconcile(workspaceId),
      }),
      stopped: false,
      abort,
      control: {
        get stopping() {
          return entry.stopped;
        },
        signal: abort.signal,
      },
      syncTimer: null,
      sync: null,
      syncAgain: false,
      clearTimer: null,
    };
    bot.on('message', (ctx) => this.updates.onMessage(entry.handle, ctx));
    bot.on('callback_query', (ctx) => this.updates.onCallback(entry.handle, ctx));
    bot.catch(async ({ error }) => {
      if (error instanceof BotUnauthorized) {
        await this.unauthorized(entry, error.detail);
        return;
      }
      this.logger.warn({ workspaceId, error: telegramErrorText(error, token) }, 'telegram: handling an update failed');
    });
    this.running.set(workspaceId, entry);
    entry.polling = bot
      .start({
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
        onStart: async () => {
          if (entry.stopped) {
            await bot.stop();
            return;
          }
          this.logger.info({ workspaceId, botId: botId.toString() }, 'telegram: bot polling');
          if (conflicted) {
            // Another poll on the token pushes this one out again within a long poll or so.
            entry.clearTimer = setTimeout(() => {
              entry.clearTimer = null;
              if (!entry.stopped) void this.setStatus(entry, 'ok', null);
            }, this.conflictClearMs);
          } else {
            await this.setStatus(entry, 'ok', null);
          }
          this.requestSync(entry, 0);
        },
      })
      .catch((err: unknown) => this.pollingEnded(entry, err, token));
  }

  /** Polling stopped on its own: a rejected token, a second poll, or a failure grammY gave up on. */
  private async pollingEnded(entry: Running, err: unknown, token: string): Promise<void> {
    if (entry.stopped) return;
    const code = telegramErrorCode(err);
    const detail = telegramErrorText(err, token);
    if (code === 401 || code === 404) {
      await this.unauthorized(entry, detail);
      return;
    }
    await this.detach(entry);
    this.logger.warn({ workspaceId: entry.workspaceId, error: detail }, code === 409 ? 'telegram: another poll holds this bot' : 'telegram: polling stopped');
    // A failure that is neither the Bot API's answer nor the network is Telegram's side failing.
    const failure = { code: code === null && !isTelegramNetworkError(err) ? 'UPSTREAM_BROKEN' : botFailureCode(code), detail } satisfies BotFailure;
    await this.setStatus(entry, code === 409 ? 'conflict' : 'ok', failure);
    this.scheduleRestart(entry.workspaceId);
  }

  /** Telegram rejected the token: the bot stops until an admin saves a token again. */
  private async unauthorized(entry: Running, detail: string): Promise<void> {
    if (entry.stopped) return;
    this.logger.warn({ workspaceId: entry.workspaceId, error: detail }, 'telegram: the bot token was rejected');
    // Not waiting for the polling loop: this may run inside it (an update's handler, its end).
    await this.stopBot(entry, false);
    await this.setStatus(entry, 'unauthorized', { code: 'NEED_SETUP', detail });
  }

  private scheduleRestart(workspaceId: string): void {
    this.clearRestart(workspaceId);
    if (!this.active) return;
    this.restartTimers.set(
      workspaceId,
      setTimeout(() => {
        this.restartTimers.delete(workspaceId);
        this.reconcile(workspaceId);
      }, this.restartMs),
    );
  }

  private clearRestart(workspaceId: string): void {
    const timer = this.restartTimers.get(workspaceId);
    if (timer) clearTimeout(timer);
    this.restartTimers.delete(workspaceId);
  }

  /** The bot's health for the settings page; only the row of this bot is touched, never `updated_at`. */
  private async setStatus(entry: Running, status: 'ok' | 'unauthorized' | 'conflict', failure: BotFailure | null): Promise<void> {
    try {
      await this.tenantDb.withTenant(entry.workspaceId, async (tx) => {
        const changed = or(ne(telegramBots.status, status), failure === null ? isNotNull(telegramBots.lastError) : sql`true`);
        await tx
          .update(telegramBots)
          .set({ status, lastError: failure?.detail ?? null, lastErrorCode: failure?.code ?? null, lastErrorAt: failure === null ? null : sql`now()` })
          .where(and(eq(telegramBots.botId, entry.botId), changed));
      });
    } catch (err) {
      this.logger.error({ err, workspaceId: entry.workspaceId }, 'telegram: recording the bot status failed');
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

  /** Cards first, then reply notices; one failing does not keep the other from running. */
  private async runSync(entry: Running): Promise<void> {
    for (const [what, sync] of [
      ['card', () => this.cards.sync(entry.handle, entry.control)],
      ['reply notice', () => this.cards.replies(entry.handle, entry.control)],
    ] as const) {
      if (entry.stopped) return;
      try {
        await sync();
      } catch (err) {
        if (err instanceof BotUnauthorized) return this.unauthorized(entry, err.detail);
        if (!entry.abort.signal.aborted) this.logger.error({ err, workspaceId: entry.workspaceId }, `telegram: ${what} sync failed`);
      }
    }
  }

  /** Forgets the bot: no new sync, no events, not running. Polling is stopped by the caller. */
  private async detach(entry: Running): Promise<void> {
    entry.stopped = true;
    entry.events.unsubscribe();
    if (entry.syncTimer) clearTimeout(entry.syncTimer);
    entry.syncTimer = null;
    if (entry.clearTimer) clearTimeout(entry.clearTimer);
    entry.clearTimer = null;
    // Its sync in flight starts no further card; stopping everything still waits for (or aborts) it.
    if (entry.sync) this.draining.add(entry);
    if (this.running.get(entry.workspaceId) === entry) this.running.delete(entry.workspaceId);
  }

  /**
   * Stops the bot: no new update or card is started. With `waitForUpdate`, the update and the card
   * being handled get a grace period, then their Telegram calls are aborted. Without it (called
   * from inside the bot's own work) nothing is awaited.
   */
  private async stopBot(entry: Running, waitForUpdate = true): Promise<void> {
    const wasStopped = entry.stopped;
    await this.detach(entry);
    if (wasStopped && !entry.bot.isRunning() && !entry.sync) return;
    // grammY's stop confirms the last updates with one more call: bounded like the rest.
    const stopping = entry.bot.stop().catch((err: unknown) => {
      this.logger.warn({ workspaceId: entry.workspaceId, error: telegramErrorText(err) }, 'telegram: stopping the bot failed');
    });
    if (!waitForUpdate) return;
    const work = Promise.all([stopping, entry.polling, entry.sync]);
    if (await settlesWithin(work, STOP_GRACE_MS)) return;
    entry.abort.abort();
    if (!(await settlesWithin(work, ABORT_GRACE_MS))) {
      this.logger.warn({ workspaceId: entry.workspaceId }, 'telegram: the bot did not stop within its grace period');
    }
  }

  /** Lost the lead (or shutting down): nothing starts any more, and everything running stops. */
  private async stopAll(): Promise<void> {
    this.active = false;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const timer of this.restartTimers.values()) clearTimeout(timer);
    this.restartTimers.clear();
    await Promise.all([...this.running.values(), ...this.draining].map((entry) => this.stopBot(entry)));
    // Reconciles and the sweep start no bot now; they only finish their database step.
    const pending = Promise.all([...this.reconciles.values(), this.sweeping]);
    if (!(await settlesWithin(pending, STOP_GRACE_MS))) this.logger.warn('telegram: a reconcile did not finish within the grace period');
    await Promise.all([...this.running.values(), ...this.draining].map((entry) => this.stopBot(entry)));
  }
}
