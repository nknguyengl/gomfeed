import {
  type DeleteWorkspaceRequest,
  OutreachSettings,
  type OutreachSettingsInput,
  WorkspaceSettings,
  type WorkspaceSettingsPatch,
} from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';

/** `GET /api/w/:ws/settings/workspace`: every member may read it. */
export const getWorkspaceSettings = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/settings/workspace', WorkspaceSettings, signal);

/** `PATCH /api/w/:ws/settings/workspace` (`organization:update`): only the fields that changed. */
export const updateWorkspaceSettings = (fetcher: HubFetcher, ws: string, patch: WorkspaceSettingsPatch) =>
  wsHub(fetcher, ws).patch('/settings/workspace', WorkspaceSettings, patch);

/** `GET /api/w/:ws/settings/outreach` (`lead:read`). */
export const getOutreachSettings = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/settings/outreach', OutreachSettings, signal);

/** `PUT /api/w/:ws/settings/outreach` (`lead:configure`): replaces the whole settings. */
export const saveOutreachSettings = (fetcher: HubFetcher, ws: string, input: OutreachSettingsInput) =>
  wsHub(fetcher, ws).put('/settings/outreach', OutreachSettings, input);

/**
 * `POST /api/w/:ws/delete` (`organization:delete`): the owner deletes the workspace, retyping its
 * name and their password. Locked at once, purged after `WORKSPACE_RETENTION_DAYS`.
 */
export const deleteWorkspace = (fetcher: HubFetcher, ws: string, input: DeleteWorkspaceRequest) => wsHub(fetcher, ws).post('/delete', NoContent, input);
