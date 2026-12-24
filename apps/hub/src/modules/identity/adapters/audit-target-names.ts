import { sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';

/** What an audit row's `target` points at, by its action; actions not listed have no nameable target. */
type TargetKind = 'member' | 'invitation' | 'agent' | 'account' | 'source' | 'apiKey';

const KIND_BY_ACTION_PREFIX: ReadonlyArray<readonly [string, TargetKind]> = [
  ['member.invited', 'invitation'],
  ['member.', 'member'],
  ['invitation.accepted', 'member'],
  ['agent.', 'agent'],
  ['social_account.', 'account'],
  ['outreach.write_limits_updated', 'account'],
  ['source.created', 'source'],
  ['source.updated', 'source'],
  ['source.deleted', 'source'],
  ['source.run', 'source'],
  ['api_key.', 'apiKey'],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuditTargetRow {
  action: string;
  target: string | null;
  metadata: Record<string, unknown>;
}

function kindOf(action: string): TargetKind | undefined {
  return KIND_BY_ACTION_PREFIX.find(([prefix]) => action === prefix || (prefix.endsWith('.') && action.startsWith(prefix)))?.[1];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** The name the row was written with, for targets deleted since (a removed member, a deleted account or provider). */
function nameFromMetadata(row: AuditTargetRow, kind: TargetKind | undefined): string | null {
  if (kind === 'account') return text(row.metadata.handle);
  if (kind === 'agent') return text(row.metadata.hostname);
  if (kind === 'apiKey' || row.action.startsWith('llm.provider_')) return text(row.metadata.name);
  return null;
}

async function namesById(tx: Tx, kind: TargetKind, workspaceId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const param = sql`${sql.param(ids)}::uuid[]`;
  const query = {
    member: sql`select m.id::text as id, u.name from member m join "user" u on u.id = m.user_id
      where m.organization_id = ${workspaceId} and m.id = any(${param})`,
    invitation: sql`select i.id::text as id, i.email as name from invitation i
      where i.organization_id = ${workspaceId} and i.id = any(${param})`,
    agent: sql`select a.id::text as id, a.hostname as name from agents a
      where a.workspace_id = ${workspaceId} and a.id = any(${param})`,
    account: sql`select sa.id::text as id, sa.handle as name from social_accounts sa
      where sa.workspace_id = ${workspaceId} and sa.id = any(${param})`,
    source: sql`select s.id::text as id, s.label as name from sources s
      where s.workspace_id = ${workspaceId} and s.id = any(${param})`,
    apiKey: sql`select k.id::text as id, k.name from api_keys k
      where k.workspace_id = ${workspaceId} and k.id = any(${param})`,
  }[kind];
  const result = await tx.execute<{ id: string; name: string | null }>(query);
  return new Map(result.rows.flatMap((r) => (r.name ? [[r.id, r.name] as const] : [])));
}

/** Names of a removed member's user, kept in the row's metadata as `userId`. */
async function userNames(tx: Tx, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const result = await tx.execute<{ id: string; name: string }>(
    sql`select u.id::text as id, u.name from "user" u where u.id = any(${sql.param(userIds)}::uuid[])`,
  );
  return new Map(result.rows.map((r) => [r.id, r.name]));
}

/**
 * Today's display name of each row's target (a member's name, an invitation's email, an agent's
 * hostname, an account's handle, a source's label, an API key's name), falling back to the name the row was written
 * with when the target is gone. One query per kind of target on the page; `null` when nothing names it.
 */
export async function auditTargetNames(tx: Tx, workspaceId: string, rows: readonly AuditTargetRow[]): Promise<Array<string | null>> {
  const kinds = rows.map((row) => kindOf(row.action));
  const idsByKind = new Map<TargetKind, Set<string>>();
  const removedUserIds = new Set<string>();
  rows.forEach((row, i) => {
    const kind = kinds[i];
    if (kind && row.target && UUID.test(row.target)) {
      const ids = idsByKind.get(kind) ?? new Set<string>();
      ids.add(row.target.toLowerCase());
      idsByKind.set(kind, ids);
    }
    const userId = text(row.metadata.userId);
    if (kind === 'member' && userId && UUID.test(userId)) removedUserIds.add(userId.toLowerCase());
  });
  const byKind = new Map<TargetKind, Map<string, string>>();
  for (const [kind, ids] of idsByKind) byKind.set(kind, await namesById(tx, kind, workspaceId, [...ids]));
  const users = await userNames(tx, [...removedUserIds]);
  return rows.map((row, i) => {
    const kind = kinds[i];
    const fromTable = kind && row.target ? byKind.get(kind)?.get(row.target.toLowerCase()) : undefined;
    const userId = kind === 'member' ? text(row.metadata.userId) : null;
    return fromTable ?? (userId ? users.get(userId.toLowerCase()) : undefined) ?? nameFromMetadata(row, kind);
  });
}
