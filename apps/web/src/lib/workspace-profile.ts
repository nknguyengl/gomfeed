import type { Me, MemberId, MyWorkspace, Permission, WorkspaceId, WorkspaceRole } from '@gomfeed/contracts';

/** The signed-in user as the account menu shows them, inside a workspace or in the back office. */
export interface AccountProfile {
  /** The signed-in user, the same in every workspace: keys what the browser keeps for them. */
  userId: string;
  /** The signed-in user's name and email, shown in the account menu. */
  memberName: string;
  memberEmail: string;
  /** The hub's support channel (`HUB_SUPPORT_URL`), offered in the account menu; null hides it. */
  supportUrl: string | null;
  /** A system admin (`/api/me`): the account menu leads to the back office. */
  systemAdmin: boolean;
}

/** The account menu's view of `me`. */
export function toAccountProfile(me: Me, supportUrl: string | null): AccountProfile {
  return { userId: me.user.id, memberName: me.user.name || me.user.email, memberEmail: me.user.email, supportUrl, systemAdmin: me.systemAdmin === true };
}

/** The workspace on screen as the shell and the screens see it, for the signed-in member. */
export interface WorkspaceProfile extends AccountProfile {
  id: WorkspaceId;
  name: string;
  role: WorkspaceRole;
  /** What the role grants here, from `/api/me`; the hub enforces it, the app only hides controls. */
  permissions: Permission[];
  /** The signed-in member: leads they hold read "Bạn đang nhận". Null if the member list missed them. */
  memberId: MemberId | null;
  /** The hub lets workspaces use their own LLM providers; false hides the LLM settings. */
  workspaceLlm: boolean;
  /** The member hid the getting-started card here: the server reads it from a cookie and draws the page without it. */
  gettingStartedHidden: boolean;
}

export function toWorkspaceProfile(
  me: Me,
  workspace: MyWorkspace,
  memberId: MemberId | null,
  supportUrl: string | null,
  gettingStartedHidden: boolean,
): WorkspaceProfile {
  return {
    id: workspace.id,
    name: workspace.name,
    role: workspace.role,
    permissions: workspace.permissions,
    memberId,
    workspaceLlm: me.workspaceLlm,
    gettingStartedHidden,
    ...toAccountProfile(me, supportUrl),
  };
}
