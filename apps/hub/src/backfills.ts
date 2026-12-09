import { removeServerTiktok } from './modules/collect/system.ts';
import type { Backfill } from './platform/db/migrate-data.ts';

/**
 * Data migrations runnable with `hub system backfill <name>`. A backfill ships next to the schema
 * migration that needs it and is listed here under its `name`.
 */
export const backfills: readonly Backfill[] = [removeServerTiktok];
