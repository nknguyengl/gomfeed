import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
import {
  GatewayCloseCodes,
  GatewayDispatchEvents,
  GatewayIntentBits,
  Routes,
  type APIApplicationCommand,
  type APIGatewayBotInfo,
  type GatewayDispatchPayload,
  type GatewayReadyDispatchData,
} from 'discord-api-types/v10';
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import type { Subscription } from 'rxjs';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import type { TenantDb, Tx } from '../../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../../platform/nest/db-tokens.ts';
import { NotifyHub } from '../../../../platform/nest/notify-hub.ts';
import { HUB_CONFIG, LOGGER, SECRETS } from '../../../../platform/nest/tokens.ts';
import type { Secrets } from '../../../../platform/secrets.ts';
import { DISCORD_NOTIFY_CHANNEL, DISCORD_SECRET } from '../../app/discord-integration.ts';
import { discordBots } from '../../schema.ts';
import { botFailureCode, type BotFailure } from '../chat/bot-failure.ts';
import { BotUnauthorized, CARD_EVENTS, type SyncControl } from '../chat/chat-transport.ts';
import { LeaderLock, settlesWithin } from '../chat/leader-lock.ts';
import { DiscordCards, type DiscordBotHandle } from './discord-cards.ts';
import { DEFAULT_DISCORD_API_ROOT, discordCode, DiscordCode, discordErrorText, discordRest, discordStatus, isDiscordGateway, type DiscordRest } from './discord-api.ts';
import { DiscordInteractions, GUILD_COMMANDS } from './discord-interactions.ts';
import { workspaceLive } from '../../../../platform/db/workspace-live.ts';

/** Test seams of the Discord bots; `false` runs no bot at all (the leader never starts). */
export interface DiscordOptions {
  /** Name of the leader lock; tests use their own so parallel files do not compete. */
  lockKey?: string;
  /** Wait between attempts to become the leader. */
  retryMs?: number;
  /** Period of the full reconcile and card sweep. */
  sweepMs?: number;
  /** First wait before connecting again after the gateway failed; it doubles up to 15 minutes. */
  restartMs?: number;
  /** A ready gateway that stays up this long counts as recovered: the next failure waits `restartMs` again. */
  stableMs?: number;
  /** Liveness query of the lock connection, and the longest wait for any of its queries. */
  pingMs?: number;
  lockTimeoutMs?: number;
  /** Database URL of the lock connection (default `DATABASE_URL`); tests route it through a proxy. */
  lockUrl?: string;
}

export const DISCORD_OPTIONS = Symbol('DISCORD_OPTIONS');

type BotStatus = 'ok' | 'unauthorized' | 'no_guild';

const DEFAULT_LOCK_KEY = 'discord-bots';
const DEFAULT_RETRY_MS = 15_000;
const DEFAULT_SWEEP_MS = 60_000;
const DEFAULT_PING_MS = 10_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_RESTART_MS = 30_000;
const DEFAULT_STABLE_MS = 5 * 60_000;
const MAX_RESTART_MS = 15 * 60_000;
/** A lead change wakes the sync after this, so a burst of changes is one sync. */
const SYNC_DEBOUNCE_MS = 1_000;
/** Discord allows 1000 gateway sessions a day per bot: below this many left, the bot waits for the reset. */
const SESSION_START_FLOOR = 10;
/** Stopping a bot waits this long at most for the interactions and the card being handled... */
const STOP_GRACE_MS = 5_000;
/** ...then aborts the Discord calls of its sync and waits this long more. */
const ABORT_GRACE_MS = 2_000;
/** Longest wait for the lock to stop on shutdown, the bots' grace periods included. */
const LOCK_STOP_MS = 15_000;
/** See the Telegram bots: the server frees the lock about 25 s after the network to this process died. */
const LOCK_SESSION_OPTIONS = '-c tcp_keepalives_idle=10 -c tcp_keepalives_interval=5 -c tcp_keepalives_count=3 -c tcp_user_timeout=25000';
/** Close codes after which the gateway library gives up on its own (no reconnect). */
const FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([
  GatewayCloseCodes.AuthenticationFailed,
  GatewayCloseCodes.InvalidShard,
  GatewayCloseCodes.ShardingRequired,
  GatewayCloseCodes.InvalidAPIVersion,
  GatewayCloseCodes.InvalidIntents,
  GatewayCloseCodes.DisallowedIntents,
]);
const SYSTEM_ACTOR = { type: 'system', id: 'discord' } as const;

/** `last_error` while the bot waits to reconnect: the failure, and when it connects again. */
export function retryNote(detail: string, retryAt: number): string {
  return `${detail} (connecting again at ${new Date(retryAt).toISOString()})`;
}

/** Wait before the `failures`-th reconnect in a row: `baseMs`, doubled each time, 15 minutes at most. */
export function restartDelay(failures: number, baseMs = DEFAULT_RESTART_MS): number {
  return Math.min(baseMs * 2 ** Math.max(0, failures - 1), MAX_RESTART_MS);
}

/** Whether the guild commands Discord has are the ones the bot registers (only the fields it sets). */
export function sameCommands(current: readonly APIApplicationCommand[], wanted: typeof GUILD_COMMANDS): boolean {
  const shape = (command: { name: string; description?: string; type?: number; options?: readonly object[] }) =>
    JSON.stringify({
      name: command.name,
      description: command.description ?? '',
      type: command.type ?? 1,
      options: (command.options ?? []).map((option) => {
        const o = option as { type: number; name: string; description: string; required?: boolean; min_length?: number; max_length?: number };
        return { type: o.type, name: o.name, description: o.description, required: o.required ?? false, min: o.min_length ?? null, max: o.max_length ?? null };
      }),
    });
  const a = current.map(shape).sort();
  const b = wanted.map(shape).sort();
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

interface Running {
  workspaceId: string;
  applicationId: string;
  guildId: string;
  /** `discord_bots.updated_at` of the token and guild this bot runs with: a newer one restarts it. */
  updatedAt: number;
  token: string;
  rest: DiscordRest;
  answers: DiscordRest;
  gateway: WebSocketManager | null;
  handle: DiscordBotHandle;
  events: Subscription;
  stopped: boolean;
  /** Aborts the Discord calls of the running sync once the stop grace period is over. */
  abort: AbortController;
  control: SyncControl;
  syncTimer: NodeJS.Timeout | null;
  /** Runs from READY until the session counts as stable (see `stableMs`). */
  stableTimer: NodeJS.Timeout | null;
  sync: Promise<void> | null;
  syncAgain: boolean;
  /** Interactions being handled; stopping waits for them. */
  handling: Set<Promise<void>>;
}

/**
 * Runs one gateway connection per workspace that configured a Discord bot, on the single hub
 * process holding the Discord leader lock (its own lock: Telegram and Discord lead independently).
 * A NOTIFY from the settings routes reconciles that workspace at once; a sweep reconciles every
 * workspace and syncs every bot's cards. The gateway library resumes dropped sessions itself; a
 * failure it gives up on reconnects here with a growing wait, and a rejected token stops the bot.
 */
@Injectable()
export class DiscordBots implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly lock: LeaderLock | null;
  private readonly running = new Map<string, Running>();
  private readonly draining = new Set<Running>();
  private readonly syncCounts = new Map<string, number>();
  private readonly reconciles = new Map<string, Promise<void>>();
  /**
   * Reconnects waiting after a failure, with the `updated_at` of the bot that failed: until the
   * timer fires, nothing starts that bot again unless an admin saved it since.
   */
  private readonly restartTimers = new Map<string, { timer: NodeJS.Timeout; updatedAt: number }>();
  /**
   * Gateway failures in a row per workspace, for the reconnect wait, with the `updated_at` they
   * count for; a gateway that stays ready for `stableMs` clears them, a newly saved bot ignores them.
   */
  private readonly failures = new Map<string, { count: number; updatedAt: number }>();
  private readonly apiRoot: string;
  private readonly sweepMs: number;
  private readonly restartMs: number;
  private readonly stableMs: number;
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;
  private sweepCount = 0;
  private active = false;

  constructor(
    @Inject(DISCORD_OPTIONS) options: DiscordOptions | false,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly notifyHub: NotifyHub,
    private readonly cards: DiscordCards,
    private readonly interactions: DiscordInteractions,
  ) {
    this.apiRoot = config.HUB_DISCORD_API_ROOT;
    this.sweepMs = (options && options.sweepMs) || DEFAULT_SWEEP_MS;
    this.restartMs = (options && options.restartMs) || DEFAULT_RESTART_MS;
    this.stableMs = (options && options.stableMs) || DEFAULT_STABLE_MS;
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
            channel: DISCORD_NOTIFY_CHANNEL,
            name: 'discord leader',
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

  /** Workspaces whose bot runs now. */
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
      if (this.sweeping || !this.active) return;
      this.sweeping = this.sweep()
        .catch((err: unknown) => this.logger.error({ err }, 'discord: sweep failed'))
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
      const { rows } = await this.pool.query<{ workspace_id: string }>('select workspace_id from lookup.discord_workspaces()');
      ids = rows.map((row) => row.workspace_id);
    } catch (err) {
      this.logger.error({ err }, 'discord: listing the workspaces with a bot failed');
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
        this.logger.error({ err, workspaceId }, 'discord: reconciling the bot failed');
      })
      .finally(() => {
        if (this.reconciles.get(workspaceId) === next) this.reconciles.delete(workspaceId);
      });
    this.reconciles.set(workspaceId, next);
  }

  private async reconcileNow(workspaceId: string): Promise<void> {
    if (!this.leading || !this.active) return;
    const current = this.running.get(workspaceId);
    /** The bot runs, or waits to reconnect, with this row: nothing to do. */
    const unchanged = (updatedAt: number) => current?.updatedAt === updatedAt || (!current && this.restartTimers.get(workspaceId)?.updatedAt === updatedAt);
    const state = await this.tenantDb.withTenant(workspaceId, async (tx) => {
      const [row] = await tx.select().from(discordBots);
      // A deleted workspace keeps its bot row until the purge, but its bot stops now.
      if (!row || !(await workspaceLive(tx, workspaceId))) return null;
      // The token is decrypted only when the bot (re)starts.
      if (unchanged(row.updatedAt.getTime()) || row.status === 'unauthorized') return { row, token: null };
      const token = await this.secrets.get(tx, { workspaceId, name: DISCORD_SECRET, actor: SYSTEM_ACTOR });
      return { row, token };
    });
    if (!state) {
      this.failures.delete(workspaceId);
      this.clearRestart(workspaceId);
      if (current) await this.stopBot(current);
      return;
    }
    const updatedAt = state.row.updatedAt.getTime();
    if (unchanged(updatedAt)) return;
    if (current) await this.stopBot(current);
    if (!state.token || !this.leading || !this.active) return;
    // Same application in another guild: the old guild loses the commands (the token may be new).
    const formerGuild = current && current.applicationId === state.row.applicationId && current.guildId !== state.row.guildId ? current.guildId : null;
    this.startBot(state.row, state.token, formerGuild);
  }

  private startBot(row: typeof discordBots.$inferSelect, token: string, formerGuild: string | null): void {
    const workspaceId = row.workspaceId;
    this.clearRestart(workspaceId);
    if (this.failures.get(workspaceId)?.updatedAt !== row.updatedAt.getTime()) this.failures.delete(workspaceId);
    const rest = discordRest(token, { apiRoot: this.apiRoot });
    const answers = discordRest(token, { apiRoot: this.apiRoot, use: 'interaction' });
    const abort = new AbortController();
    const entry: Running = {
      workspaceId,
      applicationId: row.applicationId,
      guildId: row.guildId,
      updatedAt: row.updatedAt.getTime(),
      token,
      rest,
      answers,
      gateway: null,
      handle: {
        workspaceId,
        botId: row.botUserId,
        applicationId: row.applicationId,
        guildId: row.guildId,
        rest,
        answers,
        dmChannels: new Map(),
        requestSync: () => this.requestSync(entry, 0),
      },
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
      stableTimer: null,
      sync: null,
      syncAgain: false,
      handling: new Set(),
    };
    this.running.set(workspaceId, entry);
    if (formerGuild) this.track(entry, this.removeCommands(entry, formerGuild));
    void this.connect(entry);
  }

  /**
   * Connects the gateway. The library's `connect` only settles once a session is ready, and never
   * when Discord refuses it, so nothing waits on it: the close and ready events drive the bot.
   */
  private async connect(entry: Running): Promise<void> {
    let info: APIGatewayBotInfo;
    try {
      info = (await entry.rest.get(Routes.gatewayBot(), { signal: entry.abort.signal })) as APIGatewayBotInfo;
    } catch (err) {
      if (entry.stopped) return;
      if (discordStatus(err) === 401) await this.unauthorized(entry, discordErrorText(err, entry.token));
      else await this.failed(entry, { code: botFailureCode(discordStatus(err)), detail: discordErrorText(err, entry.token) });
      return;
    }
    if (entry.stopped) return;
    const limit = info.session_start_limit;
    if (limit.remaining < SESSION_START_FLOOR) {
      const detail = `Discord allows only ${limit.remaining} more gateway sessions until the daily reset; waiting for it`;
      await this.failed(entry, { code: 'RATE_LIMITED', detail }, Math.max(limit.reset_after, restartDelay(this.failuresOf(entry) + 1, this.restartMs)));
      return;
    }
    const gateway = new WebSocketManager({ token: entry.token, intents: GatewayIntentBits.Guilds, rest: entry.rest, shardCount: 1 });
    gateway.on(WebSocketShardEvents.Dispatch, (payload) => this.dispatch(entry, payload));
    gateway.on(WebSocketShardEvents.Ready, (data) => {
      void this.ready(entry, data);
    });
    gateway.on(WebSocketShardEvents.Closed, (code) => {
      void this.closed(entry, code);
    });
    gateway.on(WebSocketShardEvents.Error, (error) => {
      this.logger.warn({ workspaceId: entry.workspaceId, error: discordErrorText(error, entry.token) }, 'discord: gateway error');
    });
    entry.gateway = gateway;
    gateway.connect().catch(async (err: unknown) => {
      if (entry.stopped) return;
      if (discordStatus(err) === 401) await this.unauthorized(entry, discordErrorText(err, entry.token));
      else await this.failed(entry, { code: botFailureCode(discordStatus(err)), detail: discordErrorText(err, entry.token) });
    });
  }

  private async ready(entry: Running, data: GatewayReadyDispatchData): Promise<void> {
    if (entry.stopped) return;
    // The library resumes on the URL READY names: with Discord's own API root it must be Discord's.
    if (this.apiRoot === DEFAULT_DISCORD_API_ROOT && !isDiscordGateway(data.resume_gateway_url)) {
      await this.failed(entry, { code: 'UPSTREAM_BROKEN', detail: 'Discord named a resume gateway outside discord.gg' });
      return;
    }
    // A session Discord closes for good right after READY must not reset the reconnect wait.
    if (entry.stableTimer) clearTimeout(entry.stableTimer);
    entry.stableTimer = setTimeout(() => {
      entry.stableTimer = null;
      if (!entry.stopped) this.failures.delete(entry.workspaceId);
    }, this.stableMs);
    this.logger.info({ workspaceId: entry.workspaceId, applicationId: entry.applicationId }, 'discord: gateway ready');
    // The guild follows as GUILD_CREATE when the bot is in it.
    if (!data.guilds.some((guild) => guild.id === entry.guildId)) await this.setStatus(entry, 'no_guild', null);
    this.requestSync(entry, 0);
  }

  private dispatch(entry: Running, payload: GatewayDispatchPayload): void {
    if (entry.stopped) return;
    const receivedAt = Date.now();
    switch (payload.t) {
      case GatewayDispatchEvents.InteractionCreate:
        this.track(entry, this.interactions.handle(entry.handle, payload.d, receivedAt));
        return;
      case GatewayDispatchEvents.GuildCreate:
        if (payload.d.id === entry.guildId) this.track(entry, this.inGuild(entry, payload.d.name));
        return;
      case GatewayDispatchEvents.GuildDelete:
        // `unavailable`: an outage on Discord's side, not a kick.
        if (payload.d.id === entry.guildId && !payload.d.unavailable) this.track(entry, this.setStatus(entry, 'no_guild', null));
        return;
      default:
        return;
    }
  }

  /** Work started by a gateway event; stopping the bot waits for it, a rejected token stops the bot. */
  private track(entry: Running, work: Promise<void>): void {
    const tracked = work
      .catch(async (err: unknown) => {
        if (err instanceof BotUnauthorized) await this.unauthorized(entry, err.detail);
        else this.logger.error({ err, workspaceId: entry.workspaceId }, 'discord: handling an event failed');
      })
      .finally(() => {
        entry.handling.delete(tracked);
        if (entry.stopped) this.release(entry);
      });
    entry.handling.add(tracked);
  }

  /** The bot is in its guild: it is healthy, and the guild has its commands. */
  private async inGuild(entry: Running, guildName: string): Promise<void> {
    await this.setStatus(entry, 'ok', null, guildName);
    await this.syncCommands(entry);
  }

  /** Registers `/link` and `/unlink` in the guild, only when Discord's copy differs (creations are limited per day). */
  private async syncCommands(entry: Running): Promise<void> {
    const route = Routes.applicationGuildCommands(entry.applicationId, entry.guildId);
    try {
      const current = (await entry.rest.get(route, { signal: entry.abort.signal })) as APIApplicationCommand[];
      if (sameCommands(current, GUILD_COMMANDS)) return;
      await entry.rest.put(route, { body: GUILD_COMMANDS, signal: entry.abort.signal });
      this.logger.info({ workspaceId: entry.workspaceId }, 'discord: guild commands registered');
    } catch (err) {
      if (entry.stopped) return;
      const status = discordStatus(err);
      const code = discordCode(err);
      if (status === 401) throw new BotUnauthorized(discordErrorText(err, entry.token), 'Discord');
      if (status === 403 || code === DiscordCode.MissingAccess || code === DiscordCode.UnknownGuild) {
        await this.setStatus(entry, 'no_guild', { code: 'FORBIDDEN', detail: discordErrorText(err, entry.token) });
        return;
      }
      this.logger.warn({ workspaceId: entry.workspaceId, error: discordErrorText(err, entry.token) }, 'discord: registering the guild commands failed');
    }
  }

  /** Best effort: the commands of a guild the bot no longer serves go; a failure is only logged. */
  private async removeCommands(entry: Running, guildId: string): Promise<void> {
    try {
      await entry.rest.put(Routes.applicationGuildCommands(entry.applicationId, guildId), { body: [], signal: entry.abort.signal });
      this.logger.info({ workspaceId: entry.workspaceId }, 'discord: commands removed from the former guild');
    } catch (err) {
      if (discordStatus(err) === 401) throw new BotUnauthorized(discordErrorText(err, entry.token), 'Discord');
      this.logger.warn({ workspaceId: entry.workspaceId, error: discordErrorText(err, entry.token) }, 'discord: removing the commands from the former guild failed');
    }
  }

  private async closed(entry: Running, code: number): Promise<void> {
    if (entry.stopped || !FATAL_CLOSE_CODES.has(code)) return;
    if (code === GatewayCloseCodes.AuthenticationFailed) {
      await this.unauthorized(entry, `${code}: Discord rejected the bot token`);
      return;
    }
    await this.failed(entry, { code: 'UPSTREAM_BROKEN', detail: `${code}: Discord closed the gateway and refuses to resume it` });
  }

  /** Discord rejected the token: the bot stops until an admin saves a token again. */
  private async unauthorized(entry: Running, detail: string): Promise<void> {
    if (entry.stopped) return;
    this.logger.warn({ workspaceId: entry.workspaceId, error: detail }, 'discord: the bot token was rejected');
    await this.stopBot(entry, false);
    await this.setStatus(entry, 'unauthorized', { code: 'NEED_SETUP', detail });
  }

  /**
   * The gateway failed in a way the library does not recover from: connect again later, waiting
   * longer each time. Until then the settings page shows the error and when the bot tries again.
   */
  private async failed(entry: Running, failure: BotFailure, waitMs?: number): Promise<void> {
    if (entry.stopped) return;
    const failures = this.failuresOf(entry) + 1;
    this.failures.set(entry.workspaceId, { count: failures, updatedAt: entry.updatedAt });
    const delayMs = waitMs ?? restartDelay(failures, this.restartMs);
    this.logger.warn({ workspaceId: entry.workspaceId, error: failure.detail, failures, delayMs }, 'discord: gateway stopped');
    // Before the bot stops running: a reconcile meanwhile sees the wait and leaves the bot alone.
    this.scheduleRestart(entry, delayMs);
    await this.stopBot(entry, false);
    await this.setStatus(entry, null, { code: failure.code, detail: retryNote(failure.detail, Date.now() + delayMs) });
  }

  /** Failures in a row of the bot as it runs now (those of an earlier token or guild do not count). */
  private failuresOf(entry: Running): number {
    const failures = this.failures.get(entry.workspaceId);
    return failures?.updatedAt === entry.updatedAt ? failures.count : 0;
  }

  private scheduleRestart(entry: Running, delayMs: number): void {
    const workspaceId = entry.workspaceId;
    this.clearRestart(workspaceId);
    if (!this.active) return;
    const timer = setTimeout(() => {
      if (this.restartTimers.get(workspaceId)?.timer === timer) this.restartTimers.delete(workspaceId);
      this.reconcile(workspaceId);
    }, delayMs);
    this.restartTimers.set(workspaceId, { timer, updatedAt: entry.updatedAt });
  }

  private clearRestart(workspaceId: string): void {
    const pending = this.restartTimers.get(workspaceId);
    if (pending) clearTimeout(pending.timer);
    this.restartTimers.delete(workspaceId);
  }

  /**
   * The bot's health for the settings page (`status` null: unchanged); only the row of this
   * application is touched, never `updated_at`.
   */
  private async setStatus(entry: Running, status: BotStatus | null, failure: BotFailure | null, guildName?: string): Promise<void> {
    try {
      await this.tenantDb.withTenant(entry.workspaceId, async (tx) => {
        await tx
          .update(discordBots)
          .set({
            ...(status === null ? {} : { status }),
            ...(guildName === undefined ? {} : { guildName }),
            lastError: failure?.detail ?? null,
            lastErrorCode: failure?.code ?? null,
            lastErrorAt: failure === null ? null : sql`now()`,
          })
          .where(and(eq(discordBots.applicationId, entry.applicationId), eq(discordBots.guildId, entry.guildId)));
      });
    } catch (err) {
      this.logger.error({ err, workspaceId: entry.workspaceId }, 'discord: recording the bot status failed');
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
        if (entry.stopped) this.release(entry);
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
        if (!entry.abort.signal.aborted) this.logger.error({ err, workspaceId: entry.workspaceId }, `discord: ${what} sync failed`);
      }
    }
  }

  /** Forgets the bot: no new sync, no events, not running. */
  private detach(entry: Running): void {
    entry.stopped = true;
    entry.events.unsubscribe();
    if (entry.syncTimer) clearTimeout(entry.syncTimer);
    entry.syncTimer = null;
    if (entry.stableTimer) clearTimeout(entry.stableTimer);
    entry.stableTimer = null;
    if (entry.sync || entry.handling.size > 0) this.draining.add(entry);
    if (this.running.get(entry.workspaceId) === entry) this.running.delete(entry.workspaceId);
  }

  /**
   * Stops the bot: the gateway closes, no new card or interaction starts. With `waitForWork`, the
   * interactions and the card being handled get a grace period, then the sync's Discord calls are
   * aborted. Without it (called from inside the bot's own work) nothing is awaited.
   */
  private async stopBot(entry: Running, waitForWork = true): Promise<void> {
    const wasStopped = entry.stopped;
    this.detach(entry);
    const gateway = entry.gateway;
    entry.gateway = null;
    const closing = gateway
      ? Promise.resolve(gateway.destroy({ code: 1000, reason: 'bot stopped' })).catch((err: unknown) => {
          this.logger.warn({ workspaceId: entry.workspaceId, error: discordErrorText(err, entry.token) }, 'discord: closing the gateway failed');
        })
      : Promise.resolve();
    if (!waitForWork) {
      void closing.finally(() => this.release(entry));
      return;
    }
    if (wasStopped && !gateway && !entry.sync && entry.handling.size === 0) {
      this.release(entry);
      return;
    }
    const work = Promise.all([closing, entry.sync, ...entry.handling]);
    if (!(await settlesWithin(work, STOP_GRACE_MS))) {
      entry.abort.abort();
      if (!(await settlesWithin(work, ABORT_GRACE_MS))) {
        this.logger.warn({ workspaceId: entry.workspaceId }, 'discord: the bot did not stop within its grace period');
      }
    }
    this.release(entry);
  }

  /** Once nothing of the bot runs: its REST timers go. */
  private release(entry: Running): void {
    if (!entry.sync && entry.handling.size === 0) {
      this.draining.delete(entry);
      entry.rest.close();
      entry.answers.close();
    }
  }

  /** Lost the lead (or shutting down): nothing starts any more, and everything running stops. */
  private async stopAll(): Promise<void> {
    this.active = false;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const pending of this.restartTimers.values()) clearTimeout(pending.timer);
    this.restartTimers.clear();
    await Promise.all([...this.running.values(), ...this.draining].map((entry) => this.stopBot(entry)));
    const pending = Promise.all([...this.reconciles.values(), this.sweeping]);
    if (!(await settlesWithin(pending, STOP_GRACE_MS))) this.logger.warn('discord: a reconcile did not finish within the grace period');
    await Promise.all([...this.running.values(), ...this.draining].map((entry) => this.stopBot(entry)));
  }
}
