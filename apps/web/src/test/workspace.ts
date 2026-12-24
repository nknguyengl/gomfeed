import { type Me, MemberId, UserId, WorkspaceId } from '@gomfeed/contracts';

import type { WorkspaceProfile } from '@/lib/workspace-profile';

/** The workspace the fixtures belong to; the fake fetcher answers FORBIDDEN for any other. */
export const TEST_WORKSPACE_ID = WorkspaceId.parse('6f1c2a8e-4b3d-4e5f-9a7b-1c2d3e4f5a6b');

/** Every permission the hub grants an owner, as `/api/me` lists them. */
export const OWNER_PERMISSIONS = [
  'organization:update',
  'organization:delete',
  'member:create',
  'member:update',
  'member:delete',
  'invitation:create',
  'invitation:cancel',
  'team:create',
  'team:update',
  'team:delete',
  'ac:create',
  'ac:read',
  'ac:update',
  'ac:delete',
  'workspace:read',
  'agent:manage',
  'secret:manage',
  'socialAccount:manage',
  'source:manage',
  'llm:manage',
  'audit:read',
  'lead:read',
  'lead:claim',
  'lead:configure',
  'draft:edit',
  'draft:approve',
  'draft:publish',
  'apiKey:manage',
];

/** The signed-in member of the fixtures: leads they hold read "Bạn đang nhận". */
export const TEST_MEMBER_ID = MemberId.parse('e0000000-0000-4000-8000-000000000001');

export const TEST_USER_ID = UserId.parse('c5000000-0000-4000-8000-0000000000aa');

export const TEST_ME: Me = {
  user: { id: TEST_USER_ID, email: 'minhanh@example.com', name: 'Trần Minh Anh' },
  workspaces: [
    { id: TEST_WORKSPACE_ID, name: 'Nhà Đất Thủ Đức', slug: 'nha-dat-thu-duc', role: 'owner', permissions: OWNER_PERMISSIONS },
    {
      id: WorkspaceId.parse('7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d'),
      name: 'Studio Ảnh Sài Gòn',
      slug: 'studio-anh-sai-gon',
      role: 'viewer',
      permissions: ['workspace:read', 'lead:read'],
    },
  ],
  defaultWorkspaceId: TEST_WORKSPACE_ID,
  workspaceLlm: true,
  siteReading: true,
};

export const TEST_WORKSPACE: WorkspaceProfile = {
  id: TEST_WORKSPACE_ID,
  name: 'Nhà Đất Thủ Đức',
  role: 'owner',
  permissions: OWNER_PERMISSIONS,
  memberId: TEST_MEMBER_ID,
  userId: TEST_USER_ID,
  memberName: 'Trần Minh Anh',
  memberEmail: 'minhanh@example.com',
  workspaceLlm: true,
  gettingStartedHidden: false,
  supportUrl: null,
  systemAdmin: false,
};

/** The signed-in member holding only these permissions in the test workspace, for `renderWithApp`. */
export function withPermissions(permissions: readonly string[]): { workspace: WorkspaceProfile; me: Me } {
  const granted = [...permissions];
  return {
    workspace: { ...TEST_WORKSPACE, permissions: granted },
    me: { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => (w.id === TEST_WORKSPACE_ID ? { ...w, permissions: granted } : w)) },
  };
}
