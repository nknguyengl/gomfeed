import { Inject, Injectable, type BeforeApplicationShutdown } from '@nestjs/common';
import { HUB_EVENTS_CHANNEL, HUB_SIGNALS_CHANNEL, HubEvent, SignalEvent, type HubEventType, type WorkspaceId } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import type { z } from 'zod';
import { filter, firstValueFrom, map, merge, Observable, race, Subject, takeUntil, takeWhile, timer } from 'rxjs';
import type { Tx } from '../db/with-tenant.ts';
import type { RuntimeConfig } from '../config.ts';
import type { Logger } from '../logger.ts';
import { HUB_CONFIG, LOGGER } from './tokens.ts';

/**
 * Sends an event inside the caller's tenant transaction: Postgres delivers it only on COMMIT, so a
 * rolled-back change never reaches a stream. The event must belong to the transaction's workspace;
 * a mismatch throws instead of leaking ids into another workspace's stream.
 */
export async function notify(tx: Tx, input: z.input<typeof HubEvent>): Promise<void> {
  const event = HubEvent.parse(input);
  const payload = JSON.stringify(event);
  const result = await tx.execute<{ sent: boolean }>(sql`
    select pg_notify(${HUB_EVENTS_CHANNEL}, ${payload}) is null as sent
    where current_setting('app.workspace_id', true) = ${event.workspaceId}`);
  if (result.rows.length === 0) throw new Error(`hub event for workspace ${event.workspaceId} sent from another tenant`);
}

const RECONNECT_MIN_MS = 250;
const RECONNECT_MAX_MS = 10_000;

export interface NextOptions {
  /** Only these event types end the wait; `resync` always does. Omit for any type. */
  types?: readonly HubEventType[];
  ms: number;
}

/** What the signal stream carries: a signal of the log, or `resync` after a lost connection. */
export type SignalStreamItem = SignalEvent | { kind: 'resync' };

/**
 * One dedicated LISTEN connection per process (outside the pools). On a lost connection it
 * reconnects with backoff and tells every stream to `resync`, since NOTIFYs sent meanwhile are
 * gone. Payloads carry ids only; consumers filter by workspace and re-read under their tenant.
 * The same connection listens to the hub's signal log, which only the system back office reads.
 * On shutdown every stream completes and every long-poll resolves, so `app.close()` is not held.
 */
@Injectable()
export class NotifyHub implements BeforeApplicationShutdown {
  private client: pg.Client | undefined;
  private readonly events = new Subject<HubEvent>();
  private readonly signalEvents = new Subject<SignalEvent>();
  /** Emits after a reconnect; streams map it to a `resync` of their workspace. */
  private readonly reconnected = new Subject<void>();
  private readonly closing = new Subject<void>();
  private draining = false;
  private retryMs = RECONNECT_MIN_MS;
  private retryTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'DATABASE_URL'>,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Called by the platform lifecycle at boot; fails boot if the first LISTEN fails. */
  async start(): Promise<void> {
    await this.connect();
  }

  get isDraining(): boolean {
    return this.draining;
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.config.DATABASE_URL, application_name: 'hub-listen' });
    client.on('error', (err) => {
      this.logger.warn({ err }, 'hub event listener lost its connection');
      this.onLost(client);
    });
    client.on('end', () => this.onLost(client));
    client.on('notification', (msg) => (msg.channel === HUB_SIGNALS_CHANNEL ? this.receiveSignal(msg.payload) : this.receive(msg.payload)));
    try {
      await client.connect();
      await client.query(`listen ${HUB_EVENTS_CHANNEL}`);
      await client.query(`listen ${HUB_SIGNALS_CHANNEL}`);
    } catch (err) {
      await client.end().catch(() => undefined);
      throw err;
    }
    if (this.draining) {
      await client.end().catch(() => undefined);
      return;
    }
    this.client = client;
  }

  /** Only the live client triggers a reconnect; a failed attempt or an old client is ignored. */
  private onLost(lost: pg.Client): void {
    if (this.client !== lost) return;
    this.client = undefined;
    lost.end().catch(() => undefined);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.draining || this.retryTimer) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, RECONNECT_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.draining) return;
      this.connect().then(
        () => {
          if (this.draining) return;
          this.retryMs = RECONNECT_MIN_MS;
          this.logger.info('hub event listener reconnected');
          this.reconnected.next();
        },
        (err: unknown) => {
          this.logger.warn({ err, retryInMs: this.retryMs }, 'hub event listener reconnect failed');
          this.scheduleReconnect();
        },
      );
    }, delay);
  }

  private receive(raw: string | undefined): void {
    try {
      const parsed = HubEvent.safeParse(JSON.parse(raw ?? 'null'));
      if (parsed.success) this.events.next(parsed.data);
      else this.logger.warn({ issues: parsed.error.issues.length }, 'hub event payload ignored: unknown shape');
    } catch (err) {
      this.logger.warn({ err }, 'hub event payload ignored: not JSON');
    }
  }

  private receiveSignal(raw: string | undefined): void {
    try {
      const parsed = SignalEvent.safeParse(JSON.parse(raw ?? 'null'));
      if (parsed.success) this.signalEvents.next(parsed.data);
      else this.logger.warn({ issues: parsed.error.issues.length }, 'signal payload ignored: unknown shape');
    } catch (err) {
      this.logger.warn({ err }, 'signal payload ignored: not JSON');
    }
  }

  /** Every signal of the log as it commits, plus `resync` after a reconnect; ends on shutdown. */
  signals(): Observable<SignalStreamItem> {
    if (this.draining) return new Observable((subscriber) => subscriber.complete());
    const resync = this.reconnected.pipe(map((): SignalStreamItem => ({ kind: 'resync' })));
    return merge(this.signalEvents, resync).pipe(takeUntil(this.closing));
  }

  /**
   * Events of one workspace, plus `resync` after a reconnect. The stream ends right after
   * delivering `workspace.deleted` and, with `userId`, that user's own `member.removed`: neither a
   * removed member nor anyone in a deleted workspace keeps a live feed.
   */
  stream(workspaceId: string, userId?: string): Observable<HubEvent> {
    if (this.draining) return new Observable((subscriber) => subscriber.complete());
    const own = this.events.pipe(filter((event) => event.workspaceId === workspaceId));
    const resync = this.reconnected.pipe(map((): HubEvent => ({ type: 'resync', workspaceId: workspaceId as WorkspaceId })));
    return merge(own, resync).pipe(
      takeWhile((event) => event.type !== 'workspace.deleted' && !(userId && event.type === 'member.removed' && event.userId === userId), true),
      takeUntil(this.closing),
    );
  }

  /** Long-poll primitive: the next matching event of the workspace, or null after `ms` or on shutdown. */
  next(workspaceId: string, options: NextOptions): Promise<HubEvent | null> {
    const wanted = options.types ? new Set<HubEventType>(options.types) : undefined;
    const match = this.stream(workspaceId).pipe(filter((event) => !wanted || event.type === 'resync' || wanted.has(event.type)));
    return firstValueFrom(race(match, timer(options.ms).pipe(map(() => null))), { defaultValue: null });
  }

  /** First step of shutdown: no new streams, open streams and long-polls end now. */
  beforeApplicationShutdown(): void {
    this.draining = true;
    this.closing.next();
    this.closing.complete();
  }

  /** Called by the platform lifecycle after the HTTP server closed. */
  async stop(): Promise<void> {
    this.draining = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const client = this.client;
    this.client = undefined;
    this.events.complete();
    this.signalEvents.complete();
    this.reconnected.complete();
    await client?.end().catch(() => undefined);
  }

  /** Test hook: drop the LISTEN connection as a network failure would. */
  simulateConnectionLoss(): void {
    const client = this.client;
    if (client) client.emit('error', new Error('simulated connection loss'));
  }
}
