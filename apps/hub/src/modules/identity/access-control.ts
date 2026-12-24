import { createAccessControl } from 'better-auth/plugins/access';
import { defaultStatements } from 'better-auth/plugins/organization/access';
import { parseRoles, type WorkspaceRole } from './domain/workspace-rules.ts';

/**
 * Permission statements: better-auth's own (organization, member, invitation, team, ac) plus the
 * hub resources from the architecture role table. better-auth enforces its statements on its
 * organization endpoints; hub routes check theirs with `hasPermission`.
 */
const statements = {
  ...defaultStatements,
  workspace: ['read'],
  agent: ['manage'],
  secret: ['manage'],
  socialAccount: ['manage'],
  source: ['manage'],
  llm: ['manage'],
  audit: ['read'],
  lead: ['read', 'claim', 'configure'],
  draft: ['edit', 'approve', 'publish'],
  apiKey: ['manage'],
} as const;

export const ac = createAccessControl(statements);

type Statements = typeof statements;
export type Permissions = { [K in keyof Statements]?: Statements[K][number][] };

const operatorWork = { workspace: ['read'], lead: ['read', 'claim'], draft: ['edit', 'approve', 'publish'] } as const;
const adminWork = {
  ...operatorWork,
  organization: ['update'],
  member: ['create', 'update', 'delete'],
  invitation: ['create', 'cancel'],
  agent: ['manage'],
  secret: ['manage'],
  socialAccount: ['manage'],
  source: ['manage'],
  llm: ['manage'],
  audit: ['read'],
  /** Lead settings, assignment rules, releasing a lead someone else holds. */
  lead: ['read', 'claim', 'configure'],
  /** Sees and revokes every member's API keys; one's own keys need no permission. */
  apiKey: ['manage'],
} as const;

export const roles = {
  /** Everything, including deleting the workspace (billing later). */
  owner: ac.newRole({ ...adminWork, organization: ['update', 'delete'], team: ['create', 'update', 'delete'], ac: ['create', 'read', 'update', 'delete'] }),
  /** Members, agents, secrets, social accounts, collection sources, LLM and lead config, audit trail. */
  admin: ac.newRole({ ...adminWork, team: ['create', 'update', 'delete'], ac: ['read'] }),
  /** Claims leads, edits, approves and publishes drafts. */
  operator: ac.newRole({ ...operatorWork, ac: ['read'] }),
  /** Read only. */
  viewer: ac.newRole({ workspace: ['read'], lead: ['read'], ac: ['read'] }),
} satisfies Record<WorkspaceRole, unknown>;

/** True when any of the (comma-separated) stored roles grants every requested permission. */
export function hasPermission(storedRole: string, permissions: Permissions): boolean {
  return parseRoles(storedRole).some((role) => roles[role].authorize(permissions).success);
}

/** `resource:action` → Permissions, or null when the resource or action is not a statement. */
function parsePermission(permission: string): Permissions | null {
  const [resource, action, extra] = permission.split(':');
  if (!resource || !action || extra !== undefined || !Object.hasOwn(statements, resource)) return null;
  const actions = statements[resource as keyof Statements] as readonly string[];
  return actions.includes(action) ? ({ [resource]: [action] } as Permissions) : null;
}

/** `@Can('member:create')` check; an unknown permission name is refused, never granted. */
export function hasPermissionName(storedRole: string, permission: string): boolean {
  const parsed = parsePermission(permission);
  return parsed !== null && hasPermission(storedRole, parsed);
}

/** Every `resource:action` the stored role grants, for the SPA to hide controls (`useCan`). */
export function permissionsOf(storedRole: string): string[] {
  const granted: string[] = [];
  for (const [resource, actions] of Object.entries(statements)) {
    for (const action of actions) {
      if (hasPermission(storedRole, { [resource]: [action] } as Permissions)) granted.push(`${resource}:${action}`);
    }
  }
  return granted;
}

/** The strongest workspace role in a stored role string, or null when none is known. */
export function primaryRole(storedRole: string): WorkspaceRole | null {
  const held = new Set(parseRoles(storedRole));
  return (['owner', 'admin', 'operator', 'viewer'] as const).find((role) => held.has(role)) ?? null;
}
