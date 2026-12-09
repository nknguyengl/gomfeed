import { z } from 'zod';
import { WorkspaceId } from '../ids.ts';
import { Timezone, WorkspaceName, WorkspaceRole } from './common.ts';

export const WorkspaceSummary = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  slug: z.string(),
  role: WorkspaceRole,
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

/** `GET /api/workspaces`: the signed-in user's workspaces. */
export const WorkspaceList = z.strictObject({ workspaces: z.array(WorkspaceSummary) });
export type WorkspaceList = z.infer<typeof WorkspaceList>;

/**
 * Form for creating a workspace. The SPA sends it to better-auth
 * (`organization/create` with `metadata.timezone`); the hub provisions settings in a hook.
 */
export const CreateWorkspaceInput = z.strictObject({ name: WorkspaceName, timezone: Timezone });
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceInput>;
