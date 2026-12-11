import { AuditPage, type AuditQuery } from '@gomfeed/contracts';
import { and, count, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { auditLog } from '../../../platform/db/platform-schema.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { readPage, totalOver } from '../../../platform/paging.ts';
import { user } from '../schema.ts';
import { auditTargetNames } from './audit-target-names.ts';

/** Rows written before sources stopped naming their reader carry its name; members get today's value. */
const LEGACY_BACKENDS: Record<string, string> = { rsshub: 'public', opencli: 'account' };

function memberMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const backend = typeof metadata.backend === 'string' ? LEGACY_BACKENDS[metadata.backend] : undefined;
  return backend ? { ...metadata, backend } : metadata;
}

/** One page of a workspace's audit trail, newest first by default; RLS on `tx` keeps it to that workspace. */
export async function readAuditPage(tx: Tx, workspaceId: string, query: AuditQuery): Promise<AuditPage> {
  const where: SQL[] = [eq(auditLog.workspaceId, workspaceId)];
  if (query.action) where.push(inArray(auditLog.action, query.action));
  if (query.from) where.push(gte(auditLog.at, new Date(query.from)));
  if (query.to) where.push(lt(auditLog.at, new Date(query.to)));
  const actorJoin = and(eq(auditLog.actorType, 'user'), eq(sql`${user.id}::text`, auditLog.actorId));
  const { rows, total } = await readPage(tx, query, {
    where: and(...where),
    sort: { at: auditLog.at },
    id: auditLog.id,
    rows: (filters, page) =>
      tx
        .select({
          id: auditLog.id,
          at: auditLog.at,
          actorType: auditLog.actorType,
          actorId: auditLog.actorId,
          actorName: user.name,
          action: auditLog.action,
          target: auditLog.target,
          metadata: auditLog.metadata,
          total: totalOver(),
        })
        .from(auditLog)
        .leftJoin(user, actorJoin)
        .where(filters)
        .orderBy(...page.orderBy)
        .limit(page.limit)
        .offset(page.offset),
    count: async (filters) => {
      const [row] = await tx.select({ n: count() }).from(auditLog).where(filters);
      return row?.n ?? 0;
    },
  });
  const targetNames = await auditTargetNames(tx, workspaceId, rows);
  return AuditPage.parse({
    items: rows.map(({ total: _total, at, actorName, ...row }, i) => ({
      ...row,
      metadata: memberMetadata(row.metadata),
      at: at.toISOString(),
      actorName: actorName ?? null,
      targetName: targetNames[i] ?? null,
    })),
    total,
    page: query.page,
    perPage: query.perPage,
  });
}
