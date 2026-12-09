import type { Logger } from '../../../../platform/logger.ts';

/** The part of `pg.Client` the lock uses; a fake in unit tests. */
export interface LockClient {
  connect(): Promise<unknown>;
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'notification', listener: (message: { channel: string; payload?: string | undefined }) => void): unknown;
  end(): Promise<unknown>;
}

export interface LeaderLockOptions {
  /** A new client for every attempt: a session lock lives exactly as long as its connection. */
  connect: () => LockClient;
  /** Name of the lock; every hub process uses the same one. */
  key: string;
  /** NOTIFY channel listened to on the lock's connection while leading. */
  channel: string;
  /** Wait between attempts while another process leads (and after losing the lock). */
  retryMs: number;
  /** Liveness query while leading: a dead connection is noticed within this period (plus `queryTimeoutMs`). */
  pingMs: number;
  /**
   * Longest wait for the connection and each of its queries. A connection that stops answering
   * (a network black hole, a failover) counts as lost once this passes, whatever TCP thinks.
   */
  queryTimeoutMs: number;
  /** Longest wait of `stop` (stopping the bots included); past it the process goes on shutting down. */
  stopTimeoutMs: number;
  logger: Logger;
  /** Who holds the lock, in logs and errors (default `telegram leader`). */
  name?: string;
  /** Became the leader. A throw gives the lock back. */
  onAcquired: () => Promise<void>;
  /** Lost the lead (connection gone, or `stop`): stop everything that needs it, now. */
  onLost: () => Promise<void>;
  /** A NOTIFY on `channel` arrived while leading. */
  onNotify: (payload: string) => void;
}

/** Resolves true when `promise` settles within `ms`, false otherwise (its outcome is ignored). */
export async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([promise.then(
      () => true,
      () => true,
    ), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

class LockTimeout extends Error {
  constructor(name: string, what: string) {
    super(`${name}: ${what} timed out`);
  }
}

/**
 * Leader election over a Postgres session advisory lock, held on a dedicated connection (not a
 * pooled one: the lock belongs to the session). Postgres releases it when the session dies, so a
 * standby takes over within `retryMs` plus the time the server needs to notice a dead session.
 * Whatever the leader runs is stopped the moment its connection reports an error, ends, or leaves
 * a query unanswered for `queryTimeoutMs`, before trying again.
 */
export class LeaderLock {
  private stopped = false;
  private isLeading = false;
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;
  private tries = 0;

  private readonly name: string;

  constructor(private readonly options: LeaderLockOptions) {
    this.name = options.name ?? 'telegram leader';
  }

  get leading(): boolean {
    return this.isLeading;
  }

  /** Connections opened to take the lock so far. */
  get attempts(): number {
    return this.tries;
  }

  /** Starts trying to lead, in the background. */
  start(): void {
    if (this.loop) return;
    this.loop = this.run().catch((err: unknown) => {
      this.options.logger.error({ err }, `${this.name} loop ended unexpectedly`);
    });
  }

  /**
   * Stops leading (`onLost` runs first), gives the lock back and closes its connection, waiting
   * `stopTimeoutMs` at most: a connection that hangs is left to die with the process.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    if (this.loop && !(await settlesWithin(this.loop, this.options.stopTimeoutMs))) {
      this.options.logger.warn({ lock: this.options.key }, `${this.name}: stopping timed out`);
    }
  }

  /** `promise`, or a `LockTimeout` after `queryTimeoutMs`. */
  private async timed<T>(promise: Promise<T>, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new LockTimeout(this.name, what)), this.options.queryTimeoutMs)));
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Resolves after `ms`, or early on `stop`/connection loss. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      const wake = () => done();
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = wake;
    });
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      await this.attempt();
      if (!this.stopped) await this.pause(this.options.retryMs);
    }
  }

  /** One connection: take the lock if free and lead until the connection fails or `stop`. */
  private async attempt(): Promise<void> {
    const { logger } = this.options;
    this.tries++;
    const client = this.options.connect();
    let broken = false;
    const lose = () => {
      broken = true;
      this.wake?.();
    };
    client.on('error', (err) => {
      logger.warn({ err }, `${this.name} connection failed`);
      lose();
    });
    client.on('end', lose);
    client.on('notification', (message) => {
      if (this.isLeading && message.channel === this.options.channel && message.payload) this.options.onNotify(message.payload);
    });
    try {
      await this.timed(client.connect(), 'connecting');
      const { rows } = await this.timed(client.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as locked', [this.options.key]), 'taking the lock');
      if (rows[0]?.locked !== true) return;
      await this.timed(client.query(`listen ${this.options.channel}`), 'listen');
      this.isLeading = true;
      logger.info({ lock: this.options.key }, `${this.name}: lock taken`);
      await this.options.onAcquired();
      while (!this.stopped && !broken) {
        await this.pause(this.options.pingMs);
        if (this.stopped || broken) break;
        await this.timed(client.query('select 1'), 'the liveness query');
      }
    } catch (err) {
      // A failed or timed-out query (ours, or pg's own query timeout winning the race) means the
      // connection is not to be trusted: no unlock on it, closing it ends the session and the lock.
      // Nothing that needs the lock keeps running here.
      broken = true;
      if (!this.stopped) logger.warn({ err }, `${this.name}: lock attempt failed`);
    } finally {
      if (this.isLeading) {
        this.isLeading = false;
        logger.info({ lock: this.options.key }, `${this.name}: lock released`);
        try {
          await this.options.onLost();
        } catch (err) {
          logger.error({ err }, `${this.name}: stopping the bots failed`);
        }
      }
      if (!broken) await this.timed(client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [this.options.key]), 'unlocking').catch(() => undefined);
      // Closing a dead connection can hang too; the server drops its session (and the lock) on its own.
      await this.timed(client.end(), 'closing').catch(() => undefined);
    }
  }
}
