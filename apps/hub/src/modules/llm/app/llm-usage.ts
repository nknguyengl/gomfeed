import { LLM_CALL_TASKS, localMonth, type LlmCallKind } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';

/** Model calls a workspace made this month on the hub's provider, per group, for cost only. */
export interface LlmUsage extends Record<LlmCallKind, number> {
  /** Start of the current month in the workspace's time zone: the count starts there. */
  countedFrom: Date;
  /** Start of the next month in that time zone. */
  resetsAt: Date;
}

/**
 * Counts this month's `llm_calls` of the workspace, per group. Failed calls count (the provider
 * bills them too). The connection test and calls on a provider the workspace configured itself
 * (`provider_id` set) do not: the workspace pays for those. The workspace is named in the query, so
 * the count is the same in its tenant transaction and as hub_system.
 */
export async function llmUsage(tx: Tx, workspaceId: string, timezone: string, now: Date = new Date()): Promise<LlmUsage> {
  const month = localMonth(timezone, now);
  const { rows } = await tx.execute<{ classify: number; lead: number }>(sql`
    select
      count(c.id) filter (where c.task = any(${sql.param([...LLM_CALL_TASKS.classify])}::text[]))::int as classify,
      count(c.id) filter (where c.task = any(${sql.param([...LLM_CALL_TASKS.lead])}::text[]))::int as lead
    from llm_calls c
    where c.workspace_id = ${workspaceId} and c.provider_id is null
      and c.created_at >= ${month.start.toISOString()}::timestamptz and c.created_at < ${month.end.toISOString()}::timestamptz
  `);
  const row = rows[0] ?? { classify: 0, lead: 0 };
  return { classify: row.classify, lead: row.lead, countedFrom: month.start, resetsAt: month.end };
}

/** Calls of `task` the tenant transaction's workspace made since `since`, on any provider. */
export async function llmCallsSince(tx: Tx, task: string, since: Date): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(sql`select count(*)::int as n from llm_calls where task = ${task} and created_at >= ${since.toISOString()}::timestamptz`);
  return rows[0]?.n ?? 0;
}
