import { describe, expect, it, vi } from 'vitest';
import type { RsshubFetcher } from '../../src/modules/collect/adapters/rsshub-client.ts';
import { PoolCollector } from '../../src/modules/collect/app/pool-collector.ts';
import type { PoolStore } from '../../src/modules/collect/app/pool-store.ts';
import type { PublicReadGates } from '../../src/modules/collect/app/public-read.ts';
import { RSSHUB_CONCURRENCY, RsshubSlots, WORKSPACE_SLOTS } from '../../src/modules/collect/app/rsshub-slots.ts';
import { createLogger } from '../../src/platform/logger.ts';

const logger = createLogger({ name: 'pool-test', level: 'fatal' });
// The collector reaches the gates only once it reads, which these tests never get to.
const searches = { budgets: {}, exclusive: (_read: unknown, fn: () => Promise<unknown>) => fn() } as unknown as PublicReadGates;
const rsshub: RsshubFetcher = { fetch: () => Promise.resolve({ items: [] }), close: () => Promise.resolve() };

describe('the pool collector', () => {
  it('claims nothing with HUB_POOL=off, and nothing once the hub is stopping', async () => {
    const claimDue = vi.fn<PoolStore['claimDue']>(() => Promise.resolve([]));
    const store = { claimDue } as unknown as PoolStore;
    expect(await new PoolCollector({ POOL: false }, logger, rsshub, new RsshubSlots(), store, searches).tick()).toEqual({ started: 0 });
    expect(claimDue).not.toHaveBeenCalled();

    const on = new PoolCollector({ POOL: true }, logger, rsshub, new RsshubSlots(), store, searches);
    await on.tick();
    expect(claimDue).toHaveBeenCalledOnce();
    on.stop();
    await on.tick();
    expect(claimDue).toHaveBeenCalledOnce();
  });

  it('claims no second TikTok feed while one is in flight', async () => {
    const tiktokRead = { feedId: 'f1', channel: 'tiktok' as const, action: 'search', params: { q: 'x' }, claimedAt: '' };
    const claimDue = vi.fn<PoolStore['claimDue']>().mockResolvedValueOnce([tiktokRead]).mockResolvedValue([]);
    const store = { claimDue } as unknown as PoolStore;
    // The TikTok read waits in its queue for the whole test.
    const queued = { budgets: {}, exclusive: () => new Promise(() => {}) } as unknown as PublicReadGates;
    const collector = new PoolCollector({ POOL: true }, logger, rsshub, new RsshubSlots(), store, queued);
    await collector.tick();
    await collector.tick();
    expect(claimDue.mock.calls).toEqual([
      [4, 1],
      [3, 0],
    ]);
  });
});

describe('the RSSHub slots', () => {
  it('run at most RSSHUB_CONCURRENCY reads and hand a released slot to the oldest waiter of the lane', async () => {
    const slots = new RsshubSlots();
    for (let i = 0; i < RSSHUB_CONCURRENCY; i++) await slots.acquire('pool');
    const order: number[] = [];
    const first = slots.acquire('pool').then(() => order.push(1));
    const second = slots.acquire('pool').then(() => order.push(2));
    expect(slots.load()).toBe(RSSHUB_CONCURRENCY + 2);
    slots.release('pool');
    await first;
    expect(order).toEqual([1]);
    slots.release('pool');
    await second;
    expect(order).toEqual([1, 2]);
    expect(slots.load()).toBe(RSSHUB_CONCURRENCY);
  });

  it('keep a slot for the pool however many workspace reads wait', async () => {
    const slots = new RsshubSlots();
    const workspaceReads = Array.from({ length: 200 }, () => slots.acquire('workspace'));
    await workspaceReads[0];
    expect(slots.load('workspace')).toBe(200);
    let pooled = false;
    const pool = slots.acquire('pool').then(() => (pooled = true));
    await pool;
    expect(pooled).toBe(true);
    // Both slots taken: the next pool read waits for one, and gets it before the queued workspace reads.
    let next = false;
    const nextPool = slots.acquire('pool').then(() => (next = true));
    slots.release('pool');
    await nextPool;
    expect(next).toBe(true);
    expect(slots.load('workspace')).toBe(200);
  });

  it(`let workspace reads hold ${WORKSPACE_SLOTS} slot(s) and hand a free one to a waiting workspace read first`, async () => {
    const slots = new RsshubSlots();
    for (let i = 0; i < WORKSPACE_SLOTS; i++) await slots.acquire('workspace');
    const order: string[] = [];
    const waiting = slots.acquire('workspace').then(() => order.push('workspace'));
    await Promise.resolve();
    expect(order).toEqual([]);
    await slots.acquire('pool');
    const pool = slots.acquire('pool').then(() => order.push('pool'));
    slots.release('workspace');
    await waiting;
    expect(order).toEqual(['workspace']);
    slots.release('pool');
    await pool;
    expect(order).toEqual(['workspace', 'pool']);
  });
});
