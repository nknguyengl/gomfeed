import { sql } from 'drizzle-orm';
import type { Tx } from './with-tenant.ts';

/**
 * False when the workspace is gone or marked deleted (`organization.deleted_at`, identity's
 * soft delete). For work that reaches a workspace by id outside a member's request, such as a
 * queued job or a running bot, read in the transaction that would act on it.
 */
export async function workspaceLive(tx: Tx, workspaceId: string): Promise<boolean> {
  const result = await tx.execute(sql`select 1 from public.organization where id = ${workspaceId} and deleted_at is null`);
  return result.rows.length > 0;
}
