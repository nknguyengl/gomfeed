import { describe, expect, it } from 'vitest';

import { can } from './permissions';

const me = {
  workspaces: [
    { id: 'ws-1', name: 'A', slug: 'a', role: 'owner' as const, permissions: ['source:manage', 'lead:read'] },
    { id: 'ws-2', name: 'B', slug: 'b', role: 'viewer' as const, permissions: ['lead:read'] },
  ],
};

describe('can', () => {
  it('follows the permissions /api/me lists for each workspace, not the role name', () => {
    expect(can(me as never, 'ws-1', 'source:manage')).toBe(true);
    expect(can(me as never, 'ws-2', 'source:manage')).toBe(false);
    expect(can(me as never, 'ws-2', 'lead:read')).toBe(true);
  });

  it('grants nothing in a workspace the user is not a member of', () => {
    expect(can(me as never, 'ws-3', 'lead:read')).toBe(false);
  });
});
