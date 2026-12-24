import { WORKSPACE_ROLES, type AuditEntry, type WorkspaceRole } from '@gomfeed/contracts';

/**
 * Audit verbs the hub writes into a workspace's trail: the choices of the action filter, each with a
 * sentence under `audit.actions.<verb>` in every language. A verb missing here still lists, under one
 * general sentence.
 */
export const KNOWN_AUDIT_ACTIONS = [
  'workspace.created',
  'workspace.settings_updated',
  'workspace.deleted',
  'workspace.delete_denied',
  'workspace.restored',
  'secret.key_created',
  'secret.write',
  'secret.read',
  'system.write',
  'member.invited',
  'invitation.accepted',
  'member.role_changed',
  'member.removed',
  'member.linked',
  'member.unlinked',
  'member.link_failed',
  'agent.enrollment_created',
  'agent.cli_authorized',
  'agent.enrolled',
  'agent.profiles_changed',
  'agent.secret_issued',
  'agent.secret_rotated',
  'agent.rotation_requested',
  'agent.revoked',
  'agent.deleted',
  'agent.offline_alerted',
  'agent.rest_started',
  'agent.rest_cleared',
  'agent.update_rolled_back',
  'api_key.created',
  'api_key.revoked',
  'api_key.tool_denied',
  'social_account.created',
  'social_account.updated',
  'social_account.deleted',
  'social_account.granted',
  'social_account.grant_revoked',
  'social_account.locked',
  'social_account.unlocked',
  'social_account.test_read',
  'source.created',
  'source.updated',
  'source.deleted',
  'source.run',
  'source.suggested_added',
  'lead.settings_updated',
  'lead.approved',
  'lead.skipped',
  'lead.posted_manually',
  'lead.draft_edited',
  'lead.decide_denied',
  'lead.draft_edit_denied',
  'industry.moved',
  'outreach.settings_updated',
  'outreach.settings_denied',
  'outreach.tos_accepted',
  'outreach.write_limits_updated',
  'outreach.write_limits_denied',
  'outreach.unknown_resolved',
  'outreach.resolve_denied',
  'outreach.verify_requested',
  'outreach.double_post',
  'telegram.bot_configured',
  'telegram.bot_removed',
  'telegram.configure_denied',
  'discord.bot_configured',
  'discord.bot_removed',
  'discord.configure_denied',
  'zalo.bot_configured',
  'zalo.bot_removed',
  'zalo.configure_denied',
  'llm.provider_created',
  'llm.provider_updated',
  'llm.provider_deleted',
  'llm.routing_updated',
] as const;

export type KnownAuditAction = (typeof KNOWN_AUDIT_ACTIONS)[number];

const KNOWN = new Set<string>(KNOWN_AUDIT_ACTIONS);

export const isKnownAuditAction = (action: string): action is KnownAuditAction => KNOWN.has(action);

/**
 * What to call a target the hub could not name (deleted since, or never named), by the action's
 * area: each kind has a phrase under `audit.targets.<kind>`. Chat apps are named by their brand.
 */
export type AuditTargetKind = 'workspace' | 'member' | 'agent' | 'account' | 'source' | 'lead' | 'provider' | 'apiKey';

const CHAT_APPS: Record<string, string> = { telegram: 'Telegram', discord: 'Discord', zalo: 'Zalo' };

export type AuditTarget = { name: string } | { kind: AuditTargetKind } | null;

export function auditTarget(entry: Pick<AuditEntry, 'action' | 'target' | 'targetName'>): AuditTarget {
  if (entry.targetName) return { name: entry.targetName };
  const area = entry.action.split('.')[0]!;
  const chat = CHAT_APPS[area];
  if (chat) return { name: chat };
  if (!entry.target) return null;
  if (area === 'workspace' || entry.action === 'secret.key_created') return { kind: 'workspace' };
  if (area === 'member' || entry.action === 'invitation.accepted') return { kind: 'member' };
  if (area === 'api_key') return { kind: 'apiKey' };
  if (area === 'agent') return { kind: 'agent' };
  if (area === 'social_account' || entry.action === 'outreach.write_limits_updated') return { kind: 'account' };
  if (area === 'source' && entry.action !== 'source.suggested_added') return { kind: 'source' };
  if (area === 'lead' && entry.action !== 'lead.settings_updated') return { kind: 'lead' };
  if (entry.action.startsWith('llm.provider_')) return { kind: 'provider' };
  return null;
}

const isRole = (value: unknown): value is WorkspaceRole => typeof value === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(value);

/** A `{ from, to }` pair of strings, as setting changes record them. */
function change(value: unknown): { from: string; to: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { from, to } = value as Record<string, unknown>;
  return typeof from === 'string' && typeof to === 'string' ? { from, to } : null;
}

/**
 * The parts of an entry's metadata worth a sentence, read defensively (rows are history: old shapes
 * stay). Anything else in the metadata is not shown.
 */
export type AuditDetail =
  | { kind: 'roleChange'; from: WorkspaceRole; to: WorkspaceRole }
  | { kind: 'role'; role: WorkspaceRole }
  | { kind: 'renamed'; from: string; to: string }
  | { kind: 'timezone'; from: string; to: string }
  | { kind: 'reason'; reason: string }
  /** Done by an AI assistant with a key of the actor, not by the actor themselves. */
  | { kind: 'assistant' };

export function auditDetails(entry: Pick<AuditEntry, 'action' | 'metadata'>): AuditDetail[] {
  const m = entry.metadata;
  if (entry.action === 'member.role_changed') return isRole(m.from) && isRole(m.to) ? [{ kind: 'roleChange', from: m.from, to: m.to }] : [];
  if (entry.action.startsWith('member.') || entry.action === 'invitation.accepted') return isRole(m.role) ? [{ kind: 'role', role: m.role }] : [];
  if (entry.action === 'workspace.settings_updated') {
    const name = change(m.name);
    const timezone = change(m.timezone);
    return [...(name ? [{ kind: 'renamed' as const, ...name }] : []), ...(timezone ? [{ kind: 'timezone' as const, ...timezone }] : [])];
  }
  if (entry.action === 'system.write' && typeof m.reason === 'string' && m.reason.trim() !== '') return [{ kind: 'reason', reason: m.reason }];
  if (entry.action.startsWith('lead.') && m.via === 'mcp') return [{ kind: 'assistant' }];
  return [];
}
