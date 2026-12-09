import { Inject, Injectable } from '@nestjs/common';
import type { RuntimeConfig } from '../../../platform/config.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HUB_CONFIG, LOGGER } from '../../../platform/nest/tokens.ts';
import type { RsshubFetcher } from '../adapters/rsshub-client.ts';
import { RSSHUB_FETCHER } from './collect-runner.ts';
import { PoolStore, type PoolRead } from './pool-store.ts';
import { PublicReadGates, readPublic, type ReadOutcome } from './public-read.ts';
import { systemReadSchedule as poolFeedSchedule } from './system-sources.ts';
import { RsshubSlots } from './rsshub-slots.ts';

/** Pool reads one process has claimed and not yet stored; the rest wait for a later tick. */
export const POOL_READS_IN_FLIGHT = 4;

export interface PoolTickSummary {
  /** Reads started this tick. */
  started: number;
}

/**
 * `collect.pool-tick`: reads each live pool feed once per cycle through the shared RSSHub slots and
 * stores the posts in the pool. Reads run detached from the tick, as workspace reads do.
 * `HUB_POOL=off` turns it into a no-op.
 */
@Injectable()
export class PoolCollector {
  private readonly inFlight = new Map<string, Promise<void>>();
  private tiktokInFlight = 0;
  private closing = false;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL'>,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(RSSHUB_FETCHER) private readonly rsshub: RsshubFetcher,
    private readonly slots: RsshubSlots,
    private readonly store: PoolStore,
    private readonly gates: PublicReadGates,
  ) {}

  async tick(): Promise<PoolTickSummary> {
    if (!this.config.POOL || this.closing) return { started: 0 };
    // One TikTok feed at a time: the others would wait in the TikTok queue holding in-flight places.
    const claimed = await this.store.claimDue(POOL_READS_IN_FLIGHT - this.inFlight.size, this.tiktokInFlight === 0 ? 1 : 0);
    for (const read of claimed) {
      const tiktok = read.channel === 'tiktok';
      if (tiktok) this.tiktokInFlight++;
      const task = this.readFeed(read)
        .catch((err: unknown) => this.logger.error({ err, feedId: read.feedId }, 'pool: storing a feed read failed'))
        .finally(() => {
          this.inFlight.delete(read.feedId);
          if (tiktok) this.tiktokInFlight--;
        });
      this.inFlight.set(read.feedId, task);
    }
    return { started: claimed.length };
  }

  private async readFeed(read: PoolRead): Promise<void> {
    const outcome: ReadOutcome = await this.gates.exclusive(read, async () => {
      await this.slots.acquire('pool');
      try {
        return await readPublic(this.rsshub, { ...read, maxItems: poolFeedSchedule(read).maxItems }, () => this.closing, this.gates.budgets);
      } finally {
        this.slots.release('pool');
      }
    });
    const stored = await this.store.finishRead(read, outcome);
    const log = { feedId: read.feedId, channel: read.channel, action: read.action };
    if (!stored) this.logger.warn(log, 'pool: the read outlived its claim; its result is dropped');
    else if (!outcome.ok) this.logger.warn({ ...log, code: outcome.code, message: outcome.message }, 'pool: feed read failed');
    else if (stored.warning) this.logger.warn({ ...log, warning: stored.warning }, 'pool: feed read');
  }

  /** Resolves once every pool read this process started has been stored. */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight.values()]);
  }

  /** Shutdown: no new pool reads (the RSSHub worker's stop ends those in flight). */
  stop(): void {
    this.closing = true;
  }
}
