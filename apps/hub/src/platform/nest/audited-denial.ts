import { SetMetadata } from '@nestjs/common';
import { recordAudit, type AuditEntryInput } from '../audit.ts';
import type { TenantDb } from '../db/with-tenant.ts';
import type { Logger } from '../logger.ts';
import { HubHttpError } from './error-filter.ts';

/** An audit entry of a refusal; the workspace is the one of the refused request. */
export type DenialAudit = Omit<AuditEntryInput, 'workspaceId'>;

/**
 * 403 `FORBIDDEN` whose refusal is kept in the audit log. Thrown inside a tenant transaction, the
 * transaction interceptor writes `audit` in a transaction of its own after the request's one rolled
 * back, so the entry survives the refusal it records.
 */
export class AuditedDenial extends HubHttpError {
  constructor(
    message: string,
    readonly audit: DenialAudit,
  ) {
    super(403, 'FORBIDDEN', message);
  }
}

export const AUDIT_DENIED_METADATA = 'hub:audit-denied';

/**
 * `TenantGuard` audits a role refusal of the route (`@Can`) as `action`, e.g.
 * `@AuditDenied('lead.decide_denied')`. For routes where a refused attempt is worth a trace.
 */
export const AuditDenied = (action: string) => SetMetadata(AUDIT_DENIED_METADATA, action);

/**
 * Writes the refusal in its own tenant transaction. A failure is logged, not thrown: the caller
 * still answers with the refusal, which must not turn into a 500.
 */
export async function recordDenial(tenantDb: TenantDb, logger: Logger, workspaceId: string, audit: DenialAudit): Promise<void> {
  try {
    await tenantDb.withTenant(workspaceId, (tx) => recordAudit(tx, { ...audit, workspaceId }));
  } catch (err) {
    logger.error({ err, action: audit.action }, 'could not record a refused request in the audit log');
  }
}
