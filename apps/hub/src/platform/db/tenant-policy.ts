import { sql } from 'drizzle-orm';
import { pgPolicy, pgRole, type AnyPgColumn } from 'drizzle-orm/pg-core';

/** Runtime role; created by roles.sql, so drizzle-kit must not try to manage it. */
export const hubApp = pgRole('hub_app').existing();

/**
 * Current tenant from the transaction-local GUC set by `withTenant`.
 * `nullif` matters: a pooled connection that once ran set_config returns '' afterwards, and
 * `''::uuid` would throw instead of matching nothing. The sub-select runs once per query.
 */
export const currentWorkspaceId = sql`(select nullif(current_setting('app.workspace_id', true), '')::uuid)`;

/**
 * The one policy every tenant table uses: hub_app sees and writes only rows of the current
 * workspace. Pair it with `.enableRLS()` on the table; FORCE RLS is added by a custom migration.
 */
export const tenantPolicy = (workspaceIdColumn: AnyPgColumn) =>
  pgPolicy('tenant_isolation', {
    as: 'permissive',
    for: 'all',
    to: hubApp,
    using: sql`${workspaceIdColumn} = ${currentWorkspaceId}`,
    withCheck: sql`${workspaceIdColumn} = ${currentWorkspaceId}`,
  });
