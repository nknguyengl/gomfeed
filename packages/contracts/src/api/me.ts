import { z } from 'zod';
import { UserId, WorkspaceId } from '../ids.ts';
import { Permission, WorkspaceRole } from './common.ts';

export const MyWorkspace = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  slug: z.string(),
  role: WorkspaceRole,
  /** Every permission the role grants in this workspace. */
  permissions: z.array(Permission),
});
export type MyWorkspace = z.infer<typeof MyWorkspace>;

/** `GET /api/me`. */
export const Me = z.strictObject({
  user: z.strictObject({ id: UserId, email: z.string(), name: z.string() }),
  workspaces: z.array(MyWorkspace),
  /** Opened at `/`: the session's last active workspace if still a member, else the first one. */
  defaultWorkspaceId: WorkspaceId.nullable(),
  /** Workspaces may add their own LLM providers (`/api/w/:ws/llm/*`); false: every workspace runs on the hub's. */
  workspaceLlm: z.boolean(),
  /** The hub can read a website or fanpage link for an industry suggestion; false: description only. */
  siteReading: z.boolean(),
  /** Present, and true, only for a system admin (`HUB_SYSTEM_ADMINS`): the back office is open to them. */
  systemAdmin: z.literal(true).optional(),
});
export type Me = z.infer<typeof Me>;
