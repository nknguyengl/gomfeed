import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { recordAudit } from '../../../platform/audit.ts';
import type { TenantDb, Tx } from '../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../platform/logger.ts';
import { TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { invitation, organization, session } from '../auth-schema.ts';
import { purgeAfter, purgeCutoff } from '../domain/workspace-retention.ts';

/**
 * Marks the workspace of `tx` deleted by `userId`, in the caller's tenant transaction: from the
 * commit on, every entry point treats it as gone. Pending invitations are cancelled, no session
 * keeps it as its active workspace (better-auth's routes fall back to that one), the audit row is
 * written, and every member's open stream gets `workspace.deleted` on commit. False when the
 * workspace was already marked (a concurrent delete won); nothing is written then.
 */
export async function markWorkspaceDeleted(tx: Tx, workspaceId: string, userId: string): Promise<boolean> {
  const [marked] = await tx
    .update(organization)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(and(eq(organization.id, workspaceId), isNull(organization.deletedAt)))
    .returning({ deletedAt: organization.deletedAt });
  if (!marked?.deletedAt) return false;
  await tx
    .update(invitation)
    .set({ status: 'canceled' })
    .where(and(eq(invitation.organizationId, workspaceId), eq(invitation.status, 'pending')));
  await tx.update(session).set({ activeOrganizationId: null }).where(eq(session.activeOrganizationId, workspaceId));
  await recordAudit(tx, {
    workspaceId,
    actor: { type: 'user', id: userId },
    action: 'workspace.deleted',
    target: workspaceId,
    metadata: { purgeAfter: purgeAfter(marked.deletedAt).toISOString() },
  });
  await notify(tx, { type: 'workspace.deleted', workspaceId });
  return true;
}

/**
 * The deletion route's write. The route has no request transaction, so the mark runs in a tenant
 * transaction of its own.
 */
@Injectable()
export class WorkspaceDeletion {
  constructor(@Inject(TENANT_DB) private readonly tenantDb: TenantDb) {}

  /** Marks the workspace deleted by `userId`; see `markWorkspaceDeleted`. */
  mark(workspaceId: string, userId: string): Promise<boolean> {
    return this.tenantDb.withTenant(workspaceId, (tx) => markWorkspaceDeleted(tx, workspaceId, userId));
  }
}

export interface PurgeSummary {
  purged: number;
  failed: number;
}

export interface PurgeDeps {
  appPool: pg.Pool;
  tenantDb: TenantDb;
  logger: Logger;
  /** Removes the workspace's queued jobs (pg-boss tables are outside the cascade). */
  purgeJobs(workspaceId: string): Promise<number>;
}

/**
 * Removes for good every workspace deleted more than `WORKSPACE_RETENTION_DAYS` ago: the
 * `organization` row goes, and the foreign keys cascade through every tenant table. The audit log
 * (no foreign key) keeps `workspace.deleted` and the `workspace.purged` written just before. Each
 * workspace is tried once per run; a failure is logged and retried by the next run.
 */
export async function purgeDeletedWorkspaces(deps: PurgeDeps): Promise<PurgeSummary> {
  const db = drizzle({ client: deps.appPool });
  const cutoff = purgeCutoff();
  const due = await db
    .select({ id: organization.id, slug: organization.slug, deletedAt: organization.deletedAt, deletedBy: organization.deletedBy })
    .from(organization)
    .where(and(isNotNull(organization.deletedAt), lt(organization.deletedAt, cutoff)));
  const summary: PurgeSummary = { purged: 0, failed: 0 };
  for (const workspace of due) {
    try {
      await deps.tenantDb.withTenant(workspace.id, async (tx) => {
        await recordAudit(tx, {
          workspaceId: workspace.id,
          actor: { type: 'system', id: 'purge' },
          action: 'workspace.purged',
          target: workspace.id,
          metadata: { slug: workspace.slug, deletedAt: workspace.deletedAt?.toISOString(), deletedBy: workspace.deletedBy },
        });
        // The marker and the retention period are in the statement itself: a workspace restored
        // since the list was read is left alone.
        const removed = await tx
          .delete(organization)
          .where(and(eq(organization.id, workspace.id), isNotNull(organization.deletedAt), lt(organization.deletedAt, cutoff)))
          .returning({ id: organization.id });
        if (removed.length === 0) throw new Error('workspace no longer due for purge');
      });
      const jobs = await deps.purgeJobs(workspace.id);
      deps.logger.info({ workspaceId: workspace.id, jobs }, 'deleted workspace purged');
      summary.purged++;
    } catch (err) {
      deps.logger.error({ err, workspaceId: workspace.id }, 'purging a deleted workspace failed');
      summary.failed++;
    }
  }
  return summary;
}
