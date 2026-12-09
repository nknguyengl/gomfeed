import { Injectable } from '@nestjs/common';

/** Anonymous RSSHub reads one hub process runs at once: they share one worker and one IP. */
export const RSSHUB_CONCURRENCY = 2;

/**
 * Who a read is for. `pool`: the system's feeds, read once for every workspace of an industry.
 * `workspace`: a workspace's own sources (scheduler and run-now) and the group probes.
 */
export type SlotLane = 'pool' | 'workspace';

/**
 * Slots workspace reads may hold together. The rest stay for the pool, so a workspace with many
 * sources of its own slows only its own reads, never what every workspace of an industry gets.
 */
export const WORKSPACE_SLOTS = RSSHUB_CONCURRENCY - 1;

/**
 * The RSSHub slots of this process: a semaphore of RSSHUB_CONCURRENCY slots shared by pool and
 * workspace reads, first in first out within a lane. Workspace reads hold at most WORKSPACE_SLOTS;
 * the pool may take any free slot. A released slot goes to a waiting workspace read when that lane
 * is under its share, else to the oldest pool read.
 */
@Injectable()
export class RsshubSlots {
  private readonly active: Record<SlotLane, number> = { pool: 0, workspace: 0 };
  private readonly waiting: Record<SlotLane, (() => void)[]> = { pool: [], workspace: [] };

  /** Reads of `lane` holding or waiting for a slot; of both lanes when none is given. */
  load(lane?: SlotLane): number {
    if (!lane) return this.load('pool') + this.load('workspace');
    return this.active[lane] + this.waiting[lane].length;
  }

  async acquire(lane: SlotLane): Promise<void> {
    if (this.waiting[lane].length === 0 && this.free(lane)) {
      this.active[lane]++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting[lane].push(resolve));
  }

  release(lane: SlotLane): void {
    this.active[lane]--;
    for (const next of ['workspace', 'pool'] as const) {
      const resolve = this.free(next) ? this.waiting[next].shift() : undefined;
      if (resolve) {
        this.active[next]++;
        resolve();
        return;
      }
    }
  }

  private free(lane: SlotLane): boolean {
    if (this.active.pool + this.active.workspace >= RSSHUB_CONCURRENCY) return false;
    return lane === 'pool' || this.active.workspace < WORKSPACE_SLOTS;
  }
}
