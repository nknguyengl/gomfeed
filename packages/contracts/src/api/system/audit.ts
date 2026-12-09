import { z } from 'zod';
import { WorkspaceId } from '../../ids.ts';
import { AuditAction, Timestamp } from '../common.ts';
import { csvOf, pageOf, pageQuery } from '../paging.ts';

export const SYSTEM_AUDIT_SORT_FIELDS = ['at'] as const;

/** `system`: rows of no workspace (catalog, invites, accounts); `workspace`: rows of any workspace. */
export const AUDIT_SCOPES = ['system', 'workspace'] as const;
export const AuditScope = z.enum(AUDIT_SCOPES);

/** Longest `from`–`to` span of a read across workspaces (one without `workspaceId`). */
export const SYSTEM_AUDIT_RANGE_DAYS = 31;

const DAY_MS = 86_400_000;

/**
 * Query of `GET /api/system/audit`: the trail across workspaces, newest first by default. Without
 * `workspaceId`, `from` is required and the span up to `to` (or now) is at most
 * `SYSTEM_AUDIT_RANGE_DAYS` days. `scope=system` cannot name a workspace.
 */
export const SystemAuditQuery = pageQuery(SYSTEM_AUDIT_SORT_FIELDS, { field: 'at', dir: 'desc' })
  .extend({
    scope: AuditScope.optional(),
    workspaceId: WorkspaceId.optional(),
    action: csvOf(AuditAction).optional(),
    actorType: z.enum(['user', 'system', 'agent']).optional(),
    from: Timestamp.optional(),
    to: Timestamp.optional(),
  })
  .superRefine((query, ctx) => {
    if (query.scope === 'system' && query.workspaceId) {
      ctx.addIssue({ code: 'custom', path: ['workspaceId'], message: 'scope=system rows belong to no workspace' });
    }
    if (query.from && query.to && Date.parse(query.to) < Date.parse(query.from)) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'to is before from' });
    }
    if (query.workspaceId) return;
    if (!query.from) {
      ctx.addIssue({ code: 'custom', path: ['from'], message: 'from is required without workspaceId' });
      return;
    }
    const end = query.to ? Date.parse(query.to) : Date.now();
    if (end - Date.parse(query.from) > SYSTEM_AUDIT_RANGE_DAYS * DAY_MS) {
      ctx.addIssue({ code: 'custom', path: ['from'], message: `at most ${SYSTEM_AUDIT_RANGE_DAYS} days without workspaceId` });
    }
  });
export type SystemAuditQuery = z.infer<typeof SystemAuditQuery>;

export const SystemAuditEntry = z.strictObject({
  id: z.uuid(),
  at: Timestamp,
  workspaceId: WorkspaceId.nullable(),
  /** Name of the workspace, while it exists. */
  workspaceName: z.string().nullable(),
  actorType: z.enum(['user', 'system', 'agent']),
  actorId: z.string().nullable(),
  /** Display name of a user actor, when the user still exists. */
  actorName: z.string().nullable(),
  action: z.string(),
  target: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type SystemAuditEntry = z.infer<typeof SystemAuditEntry>;

export const SystemAuditPage = pageOf(SystemAuditEntry);
export type SystemAuditPage = z.infer<typeof SystemAuditPage>;
