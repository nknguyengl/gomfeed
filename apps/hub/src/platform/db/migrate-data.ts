import type pg from 'pg';
import { createSystemDb, type SystemDb } from './with-system.ts';
import type { Tx } from './with-tenant.ts';

/**
 * A data migration (backfill) runs cross-tenant as hub_system, never as the owner: under FORCE RLS
 * the owner sees zero rows, so an UPDATE run by `hub migrate` would silently change nothing.
 */
export interface Backfill {
  /** Stable identifier; recorded in the audit reason as `backfill:<name>`. */
  name: string;
  /**
   * Minimum number of rows the backfill must change. A backfill that touches fewer rows than
   * expected (typically 0 because it ran under the wrong role) fails and rolls back.
   */
  minRows: number;
  /** Performs the change and returns the number of rows changed. */
  run(tx: Tx): Promise<number>;
}

export class BackfillError extends Error {
  constructor(name: string, changed: number, minRows: number) {
    super(`backfill ${name} changed ${changed} rows, expected at least ${minRows}; rolled back`);
    this.name = 'BackfillError';
  }
}

export async function runBackfill(systemDb: SystemDb, backfill: Backfill, actor = 'hub-migrate'): Promise<number> {
  if (!/^[a-z0-9][a-z0-9_.-]{1,99}$/.test(backfill.name)) throw new TypeError(`invalid backfill name: ${backfill.name}`);
  if (!Number.isInteger(backfill.minRows) || backfill.minRows < 0) throw new TypeError('minRows must be an integer >= 0');
  return systemDb.withSystem(
    `backfill:${backfill.name}`,
    async (tx) => {
      const changed = await backfill.run(tx);
      if (changed < backfill.minRows) throw new BackfillError(backfill.name, changed, backfill.minRows);
      return changed;
    },
    { actor },
  );
}

/** Runs a backfill on a hub_system pool; the operator CLI's entry point (`hub system backfill`). */
export function runBackfillOnPool(systemPool: pg.Pool, backfill: Backfill, actor?: string): Promise<number> {
  return runBackfill(createSystemDb(systemPool), backfill, actor);
}
