import { z } from 'zod';
import { AuditAction, Timestamp } from './common.ts';
import { csvOf, pageOf, pageQuery } from './paging.ts';

export const AUDIT_SORT_FIELDS = ['at'] as const;

/**
 * Query of `GET /api/w/:ws/audit`: one page, newest first by default. `action` takes several
 * comma-separated values; `from`/`to` keep entries written at or after `from` and before `to`.
 */
export const AuditQuery = pageQuery(AUDIT_SORT_FIELDS, { field: 'at', dir: 'desc' }).extend({
  action: csvOf(AuditAction).optional(),
  from: Timestamp.optional(),
  to: Timestamp.optional(),
});
export type AuditQuery = z.infer<typeof AuditQuery>;

export const AuditEntry = z.strictObject({
  id: z.uuid(),
  at: Timestamp,
  actorType: z.enum(['user', 'system', 'agent']),
  actorId: z.string().nullable(),
  /** Display name of a user actor, when the user still exists. */
  actorName: z.string().nullable(),
  action: z.string(),
  target: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

export const AuditPage = pageOf(AuditEntry);
export type AuditPage = z.infer<typeof AuditPage>;
