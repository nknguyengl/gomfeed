import { z } from 'zod';
import { WorkspaceId } from '../ids.ts';
import { Timestamp, Timezone, WorkspaceName } from './common.ts';

/** `GET /api/w/:ws/settings/workspace`. */
export const WorkspaceSettings = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  updatedAt: Timestamp,
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettings>;

/** `PATCH /api/w/:ws/settings/workspace`: at least one field. */
export const WorkspaceSettingsPatch = z
  .strictObject({ name: WorkspaceName.optional(), timezone: Timezone.optional() })
  .refine((patch) => patch.name !== undefined || patch.timezone !== undefined, 'nothing to change');
export type WorkspaceSettingsPatch = z.infer<typeof WorkspaceSettingsPatch>;

/**
 * Days a deleted workspace is kept, locked, before its data is removed for good. Within them a
 * system admin can restore it (`hub system restore-workspace`).
 */
export const WORKSPACE_RETENTION_DAYS = 30;

/**
 * `POST /api/w/:ws/delete` (owner only): the workspace's current name, typed again. Answers 204;
 * a wrong name is 400 `NAME_MISMATCH`.
 */
export const DeleteWorkspaceRequest = z.strictObject({
  name: z.string().trim().min(1).max(200),
});
export type DeleteWorkspaceRequest = z.infer<typeof DeleteWorkspaceRequest>;
