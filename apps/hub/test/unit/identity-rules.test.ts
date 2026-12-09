import { describe, expect, it } from 'vitest';
import { hasPermission } from '../../src/modules/identity/access-control.ts';
import {
  canCreateInvitationToday,
  InvitableRole,
  INVITATIONS_PER_DAY,
  parseRoles,
  Timezone,
  workspaceSlug,
} from '../../src/modules/identity/domain/workspace-rules.ts';

describe('invitations', () => {
  it('allows ten invitations a workspace creates in 24 hours, then refuses', () => {
    expect(INVITATIONS_PER_DAY).toBe(10);
    expect(canCreateInvitationToday({ createdInWindow: 0 }).ok).toBe(true);
    expect(canCreateInvitationToday({ createdInWindow: 9 }).ok).toBe(true);
    const full = canCreateInvitationToday({ createdInWindow: 10 });
    expect(full.ok).toBe(false);
    expect(full.ok ? '' : full.reason).toContain('10 invitations a day');
    expect(canCreateInvitationToday({ createdInWindow: 25 }).ok).toBe(false);
  });
});

describe('workspace values', () => {
  it('accepts IANA time zones only', () => {
    expect(Timezone.safeParse('Asia/Ho_Chi_Minh').success).toBe(true);
    expect(Timezone.safeParse('Europe/Berlin').success).toBe(true);
    expect(Timezone.safeParse('Mars/Olympus').success).toBe(false);
    expect(Timezone.safeParse('+07:00').success).toBe(false);
    expect(Timezone.safeParse('').success).toBe(false);
  });

  it('builds a url slug from a Vietnamese name', () => {
    expect(workspaceSlug('Đội Bán Hàng Miền Nam', 'a1b2c3')).toBe('doi-ban-hang-mien-nam-a1b2c3');
    expect(workspaceSlug('!!!', 'x')).toBe('workspace-x');
  });

  it('never lets an invitation grant ownership', () => {
    expect(InvitableRole.safeParse('owner').success).toBe(false);
    expect(InvitableRole.safeParse('viewer').success).toBe(true);
  });

  it('parses stored roles and drops unknown ones', () => {
    expect(parseRoles('admin, operator,member')).toEqual(['admin', 'operator']);
  });
});

describe('role permissions', () => {
  it.each([
    ['owner', true, true, true],
    ['admin', true, true, true],
    ['operator', false, false, false],
    ['viewer', false, false, false],
  ])('%s: invite=%s update=%s remove=%s', (role, invite, update, remove) => {
    expect(hasPermission(role, { invitation: ['create'] })).toBe(invite);
    expect(hasPermission(role, { member: ['update'] })).toBe(update);
    expect(hasPermission(role, { member: ['delete'] })).toBe(remove);
  });

  it('lets operators work leads and drafts but not publish secrets or agents', () => {
    expect(hasPermission('operator', { lead: ['claim'], draft: ['edit'] })).toBe(true);
    expect(hasPermission('operator', { secret: ['manage'] })).toBe(false);
    expect(hasPermission('viewer', { draft: ['edit'] })).toBe(false);
    expect(hasPermission('viewer', { workspace: ['read'] })).toBe(true);
  });

  it('reserves deleting the workspace for the owner', () => {
    expect(hasPermission('owner', { organization: ['delete'] })).toBe(true);
    expect(hasPermission('admin', { organization: ['delete'] })).toBe(false);
  });

  it('denies unknown roles', () => {
    expect(hasPermission('member', { workspace: ['read'] })).toBe(false);
    expect(hasPermission('', { workspace: ['read'] })).toBe(false);
  });
});
