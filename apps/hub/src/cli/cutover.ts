// Cutover of one workspace from the legacy collector to the hub: the hub's scheduler reads only
// workspaces whose `workspace_settings.cutover_done` is set. Nothing reachable from here may import Nest.
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { recordAudit } from '../platform/audit.ts';
import type { TenantDb, Tx } from '../platform/db/with-tenant.ts';
import { compareLegacy, OperatorError, type Comparison, type LegacySnapshot } from './import-sqlite.ts';

export interface CutoverState {
  cutoverDone: boolean;
}

export interface CutoverCheck extends CutoverState {
  comparison: Comparison;
}

async function stateOf(tx: Tx, workspaceId: string): Promise<CutoverState> {
  const { rows } = await tx.execute<{ cutover_done: boolean }>(
    sql`select cutover_done from workspace_settings where workspace_id = ${workspaceId} for update`,
  );
  if (!rows[0]) throw new OperatorError(`workspace not found: ${workspaceId}`);
  return { cutoverDone: rows[0].cutover_done };
}

/** `--check`: compares the frozen legacy file with the workspace; changes nothing. */
export function checkCutover(
  tenantDb: TenantDb,
  workspaceId: string,
  legacy: LegacySnapshot,
): Promise<CutoverCheck> {
  return tenantDb.withTenant(workspaceId, async (tx) => {
    const state = await stateOf(tx, workspaceId);
    return { ...state, comparison: await compareLegacy(tx, legacy) };
  });
}

export interface CutoverChange extends CutoverCheck {
  /** False when the flag already had the requested value, or the check refused it. */
  changed: boolean;
}

/**
 * `--done`: runs the check again in the same transaction that sets the flag, so the flag is set
 * only when every legacy row is in the hub at that moment; a mismatch changes nothing.
 */
export function completeCutover(
  tenantDb: TenantDb,
  input: { workspaceId: string; legacy: LegacySnapshot; file: string; actor: string },
): Promise<CutoverChange> {
  return tenantDb.withTenant(input.workspaceId, async (tx) => {
    const state = await stateOf(tx, input.workspaceId);
    const comparison = await compareLegacy(tx, input.legacy);
    if (!comparison.ok || state.cutoverDone) return { ...state, comparison, changed: false };
    await tx.execute(sql`update workspace_settings set cutover_done = true, updated_at = now() where workspace_id = ${input.workspaceId}`);
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actor: { type: 'system', id: input.actor },
      action: 'workspace.cutover_done',
      target: path.basename(input.file),
      metadata: { tables: Object.fromEntries(comparison.tables.map((t) => [t.name, t.hub])) },
    });
    return { cutoverDone: true, comparison, changed: true };
  });
}

/**
 * `--rollback`: clears the flag, so the hub's scheduler stops reading for the workspace from its
 * next tick (a read already running finishes); the legacy collector can be started again.
 */
export function rollbackCutover(tenantDb: TenantDb, input: { workspaceId: string; actor: string }): Promise<CutoverState & { changed: boolean }> {
  return tenantDb.withTenant(input.workspaceId, async (tx) => {
    const state = await stateOf(tx, input.workspaceId);
    if (!state.cutoverDone) return { cutoverDone: false, changed: false };
    await tx.execute(sql`update workspace_settings set cutover_done = false, updated_at = now() where workspace_id = ${input.workspaceId}`);
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actor: { type: 'system', id: input.actor },
      action: 'workspace.cutover_rolled_back',
    });
    return { cutoverDone: false, changed: true };
  });
}
