import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LlmRouter } from '../../llm/index.ts';
import { lockItemRevs } from './item-revs.ts';
import { type PoolRow, storePoolRows } from './pool-seed.ts';

/** A caught-up subscription is looked at this often: cheap, and close to the pool's freshness. */
export const POOL_DELIVERY_EVERY_MINUTES = 10;
/** A subscription this young whose workspace has no post yet is looked at every minute. */
export const POOL_DELIVERY_EAGER_HOURS = 1;
/** Labels delivered per step; `lookup.pool_delivery` caps the page here too. */
export const POOL_DELIVERY_PAGE = 50;

export interface Delivery {
  delivered: boolean;
  fetched: number;
  new: number;
  updated: number;
}

type DeliveryRow = Omit<PoolRow, 'channel' | 'rev'> & { channel: string | null; rev: string | null; head_rev: string };

const NONE: Delivery = { delivered: false, fetched: 0, new: 0, updated: 0 };

/**
 * Serves the current workspace (`TenantTx`) from its industry's pool through its subscription: a
 * cursor on the pool's label revs. Each step stores the next page of labels the workspace is
 * served, linked to the pool feeds that served them; a short page moves the cursor to the
 * industry's head. No run is written: the system's reads are not the workspace's sources.
 */
@Injectable()
export class PoolDelivery {
  constructor(
    private readonly tenant: TenantTx,
    private readonly router: LlmRouter,
  ) {}

  /** One step for the current workspace, when its subscription is due. */
  async deliver(): Promise<Delivery> {
    // Without a hub classify model the pool labels nothing, and only labelled posts are delivered.
    if (!this.router.forHub('classify')) return NONE;
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    // Locked first, before the rev lock (as `seedFromPool` does), so two steps never deliver the
    // same page twice.
    const [subscription] = (
      await tx.execute<{ rev: string; young: boolean }>(sql`
        select rev, created_at > now() - make_interval(hours => ${POOL_DELIVERY_EAGER_HOURS}) as young
        from pool_subscriptions where next_run_at <= now() for update skip locked`)
    ).rows;
    if (!subscription) return NONE;
    const [settings] = (await tx.execute<{ industry_id: string | null }>(sql`select industry_id from lead_settings`)).rows;
    const industryId = settings?.industry_id ?? null;
    const result = await tx.execute<DeliveryRow>(sql`select * from lookup.pool_delivery(${subscription.rev}::bigint, ${POOL_DELIVERY_PAGE})`);
    const head = result.rows[0]?.head_rev ?? subscription.rev;
    const rows = result.rows.filter((r): r is DeliveryRow & { channel: string; rev: string } => r.rev !== null && r.channel !== null);
    let counts = { new: 0, updated: 0 };
    if (rows.length > 0) {
      await lockItemRevs(tx, workspaceId);
      counts = await storePoolRows(tx, { workspaceId, industryId, rows, edits: true });
    }
    const fetched = rows.length;
    const full = rows.length >= POOL_DELIVERY_PAGE;
    // Never backwards: the head is read under this snapshot, after the cursor was saved.
    const rev = full ? rows.at(-1)!.rev : BigInt(head) > BigInt(subscription.rev) ? head : subscription.rev;
    const eager = !full && subscription.young && (await tx.execute(sql`select 1 from items limit 1`)).rows.length === 0;
    await tx.execute(sql`
      update pool_subscriptions set
        rev = ${rev}::bigint,
        last_delivered_at = case when ${fetched > 0} then now() else last_delivered_at end,
        next_run_at = now() + make_interval(mins => ${full ? 0 : eager ? 1 : POOL_DELIVERY_EVERY_MINUTES})`);
    if (counts.new + counts.updated > 0) await notify(tx, { type: 'items.changed', workspaceId });
    return { delivered: fetched > 0, fetched, ...counts };
  }
}
