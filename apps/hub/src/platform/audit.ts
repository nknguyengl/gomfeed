import { z } from 'zod';
import { auditLog } from './db/platform-schema.ts';
import type { Tx } from './db/with-tenant.ts';

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const AuditEntry = z.strictObject({
  /** null only for system-wide actions written through withSystem. */
  workspaceId: z.uuid().nullable(),
  actor: z.strictObject({
    type: z.enum(['user', 'system', 'agent']),
    id: z.string().min(1).max(200).nullable(),
  }),
  /** Dotted verb, e.g. `secret.read`, `member.removed`, `system.write`. */
  action: z.string().regex(ACTION),
  target: z.string().max(500).nullable().default(null),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export type AuditEntryInput = z.input<typeof AuditEntry>;

/**
 * Append one row to audit_log inside the caller's transaction, so the trail commits or rolls back
 * together with the action it records. Never put secret values in `metadata`.
 */
export async function recordAudit(tx: Tx, entry: AuditEntryInput): Promise<void> {
  const e = AuditEntry.parse(entry);
  await tx.insert(auditLog).values({
    workspaceId: e.workspaceId,
    actorType: e.actor.type,
    actorId: e.actor.id,
    action: e.action,
    target: e.target,
    metadata: e.metadata,
  });
}
