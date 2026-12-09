import { YOUTUBE_KEEP_DAYS } from '@gomfeed/contracts';
import { assertConnectionRole, createPool } from '../../../platform/db/pool.ts';
import type { Logger } from '../../../platform/logger.ts';
import { createSystemAdmin } from '../system-admin.ts';

/** Actor of the purge in the audit trail. */
export const YOUTUBE_RETENTION_ACTOR = 'schedule:collect.purge-youtube';

/**
 * Deletes the YouTube posts stored more than `YOUTUBE_KEEP_DAYS` ago, in workspaces and in the
 * pool, with the leads made from them: YouTube's developer policies let a service keep its data 30
 * days at most. Runs as hub_system through the system admin, on a pool opened for the run only,
 * like the identity schedules.
 */
export async function purgeYoutubeData(options: { systemDatabaseUrl: string; logger: Logger; now?: Date }): Promise<{ items: number; poolItems: number }> {
  const pool = createPool({ connectionString: options.systemDatabaseUrl, max: 1, applicationName: 'hub-youtube-retention' }, options.logger);
  try {
    await assertConnectionRole(pool, { bypassRls: true });
    const cutoff = new Date((options.now ?? new Date()).getTime() - YOUTUBE_KEEP_DAYS * 86_400_000);
    const purged = await createSystemAdmin(pool).purgeYoutubeData({ cutoff, actor: YOUTUBE_RETENTION_ACTOR });
    if (purged.items + purged.poolItems > 0) options.logger.info(purged, 'YouTube posts past their 30 days deleted');
    return purged;
  } finally {
    await pool.end();
  }
}
