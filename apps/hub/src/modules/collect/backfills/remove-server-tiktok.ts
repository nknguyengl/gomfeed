import { sql } from 'drizzle-orm';
import type { Backfill } from '../../../platform/db/migrate-data.ts';

/**
 * Deletes what the hub's own TikTok reader left behind, now that only members' agents read
 * TikTok: the posts its pool searches delivered into workspaces (their leads, versions, labels
 * and approval cards go with them by cascade), the pool's TikTok posts, feeds, opt-outs and
 * catalog sources, its read signals and open TikTok alerts. A post a member's source also read
 * (the same comment, found by their agent) is kept: it only loses its pool link, with the feed.
 * Running it again deletes nothing.
 */
export const removeServerTiktok: Backfill = {
  name: 'remove-server-tiktok',
  minRows: 0,
  async run(tx) {
    const steps = [
      sql`delete from items i where i.channel = 'tiktok' and exists (
            select 1 from item_pool_feeds ipf join pool_feeds f on f.id = ipf.pool_feed_id
            where ipf.workspace_id = i.workspace_id and ipf.item_id = i.id and f.channel = 'tiktok')
          and not exists (select 1 from item_sources s where s.workspace_id = i.workspace_id and s.item_id = i.id)`,
      sql`delete from pool_items where channel = 'tiktok'`,
      sql`delete from pool_feeds where channel = 'tiktok'`,
      sql`delete from pool_feed_optouts where channel = 'tiktok'`,
      sql`delete from industry_sources where channel = 'tiktok'`,
      sql`delete from signal_events where channel = 'tiktok' and workspace_id is null`,
      sql`delete from signal_alerts where key like 'tiktok:%'`,
    ];
    let deleted = 0;
    for (const step of steps) deleted += (await tx.execute(step)).rowCount ?? 0;
    return deleted;
  },
};
