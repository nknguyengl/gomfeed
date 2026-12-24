import { describe, expect, it } from 'vitest';

import { auditDetails, auditTarget, isKnownAuditAction } from './audit-actions';

const ID = '1a000000-0000-4000-8000-000000000001';

describe('auditTarget', () => {
  it('prefers the name the hub sent', () => {
    expect(auditTarget({ action: 'agent.revoked', target: ID, targetName: 'office-mac' })).toEqual({ name: 'office-mac' });
  });

  it('names a target the hub could not by the area of the action, never by its id', () => {
    expect(auditTarget({ action: 'agent.deleted', target: ID, targetName: null })).toEqual({ kind: 'agent' });
    expect(auditTarget({ action: 'member.removed', target: ID, targetName: null })).toEqual({ kind: 'member' });
    expect(auditTarget({ action: 'invitation.accepted', target: ID, targetName: null })).toEqual({ kind: 'member' });
    expect(auditTarget({ action: 'outreach.write_limits_updated', target: ID, targetName: null })).toEqual({ kind: 'account' });
    expect(auditTarget({ action: 'lead.approved', target: ID, targetName: null })).toEqual({ kind: 'lead' });
    expect(auditTarget({ action: 'workspace.settings_updated', target: ID, targetName: null })).toEqual({ kind: 'workspace' });
    expect(auditTarget({ action: 'zalo.bot_removed', target: 'zalo', targetName: null })).toEqual({ name: 'Zalo' });
  });

  it('shows nothing for a target with no name and no known area', () => {
    expect(auditTarget({ action: 'lead.settings_updated', target: 'lead_settings', targetName: null })).toBeNull();
    expect(auditTarget({ action: 'source.suggested_added', target: 'industry:x', targetName: null })).toBeNull();
    expect(auditTarget({ action: 'future.thing', target: ID, targetName: null })).toBeNull();
    expect(auditTarget({ action: 'member.link_failed', target: null, targetName: null })).toBeNull();
  });
});

describe('auditDetails', () => {
  it('reads role changes, roles, renames and time zones', () => {
    expect(auditDetails({ action: 'member.role_changed', metadata: { from: 'viewer', to: 'admin' } })).toEqual([{ kind: 'roleChange', from: 'viewer', to: 'admin' }]);
    expect(auditDetails({ action: 'member.invited', metadata: { role: 'operator' } })).toEqual([{ kind: 'role', role: 'operator' }]);
    expect(
      auditDetails({ action: 'workspace.settings_updated', metadata: { name: { from: 'A', to: 'B' }, timezone: { from: 'UTC', to: 'Asia/Ho_Chi_Minh' } } }),
    ).toEqual([
      { kind: 'renamed', from: 'A', to: 'B' },
      { kind: 'timezone', from: 'UTC', to: 'Asia/Ho_Chi_Minh' },
    ]);
    expect(auditDetails({ action: 'system.write', metadata: { reason: 'fix import' } })).toEqual([{ kind: 'reason', reason: 'fix import' }]);
  });

  it('tells what an AI assistant did for a member from what they did themselves', () => {
    expect(auditDetails({ action: 'lead.draft_edited', metadata: { via: 'mcp', apiKeyId: ID } })).toEqual([{ kind: 'assistant' }]);
    expect(auditDetails({ action: 'lead.approved', metadata: { via: 'own' } })).toEqual([]);
  });

  it('skips old or unexpected shapes instead of showing them raw', () => {
    expect(auditDetails({ action: 'member.role_changed', metadata: { from: 'viewer', to: 'member' } })).toEqual([]);
    expect(auditDetails({ action: 'workspace.settings_updated', metadata: { fields: ['timezone'] } })).toEqual([]);
    expect(auditDetails({ action: 'source.created', metadata: { channel: 'facebook' } })).toEqual([]);
    expect(auditDetails({ action: 'system.write', metadata: { reason: '  ' } })).toEqual([]);
  });
});

describe('isKnownAuditAction', () => {
  it('knows the verbs the hub writes and nothing else', () => {
    expect(isKnownAuditAction('agent.revoked')).toBe(true);
    expect(isKnownAuditAction('agent.unknown')).toBe(false);
  });
});
