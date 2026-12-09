import { Inject, Injectable } from '@nestjs/common';
import type { Industry } from '@gomfeed/contracts';
import { and, count, eq, gte } from 'drizzle-orm';
import { POOL_DB, type PoolDb } from '../../../platform/db/with-pool.ts';
import type { Logger } from '../../../platform/logger.ts';
import { signal } from '../../../platform/signals.ts';
import { poolLlmCalls } from '../../collect/index.ts';
import { industryCatalogSources, type SystemSourceSpec } from '../../collect/system.ts';
import type { LlmCallRecord } from '../../llm/system.ts';
import { pickableIndustries } from './industry-catalog.ts';

/** The ledger task of the industry suggestions a user asks for before they have a workspace. */
export const USER_SUGGEST_TASK = 'user_suggest_industry';

/**
 * What an industry suggestion needs when no workspace is bound yet (the first-run wizard creates
 * the workspace on save): the shared catalog, and a ledger of its model calls in
 * `pool_llm_calls`, since no workspace owns them. The hub's daily cap is counted here, so it holds
 * across restarts and hub processes.
 */
@Injectable()
export class UserSuggestStore {
  constructor(@Inject(POOL_DB) private readonly db: PoolDb) {}

  /** The approved industries a suggestion may name. */
  catalog(): Promise<Industry[]> {
    return this.db.withPool((tx) => pickableIndustries(tx));
  }

  /** The enabled catalog sources of a matched industry. */
  catalogSources(industryId: string): Promise<SystemSourceSpec[]> {
    return this.db.withPool((tx) => industryCatalogSources(tx, industryId));
  }

  async callsSince(since: Date): Promise<number> {
    const [row] = await this.db.withPool((tx) =>
      tx
        .select({ calls: count() })
        .from(poolLlmCalls)
        .where(and(eq(poolLlmCalls.task, USER_SUGGEST_TASK), gte(poolLlmCalls.createdAt, since))),
    );
    return row?.calls ?? 0;
  }

  /** Writes the call to the ledger, and the ops signal every model call gives. */
  async record(call: LlmCallRecord, logger: Logger): Promise<void> {
    await this.db.withPool(async (tx) => {
      await tx.insert(poolLlmCalls).values({ ...call, task: USER_SUGGEST_TASK, industryId: null });
      await signal(tx, { kind: 'llm', task: 'suggest_industry', calls: 1, errors: call.ok ? 0 : 1 }, logger);
    });
  }
}
