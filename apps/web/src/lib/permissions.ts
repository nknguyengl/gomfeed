'use client';

import type { Me, Permission } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';

import { useHubFetcher } from '@/data/data-source-context';
import { meQuery } from '@/data/queries';
import { useWorkspace } from '@/providers/workspace-provider';

/**
 * Whether the signed-in user holds `permission` in workspace `ws`, as `/api/me` lists it. There is
 * no role table on the client: the hub decides what a role grants and enforces it on every call.
 */
export function can(me: Pick<Me, 'workspaces'>, ws: string, permission: Permission): boolean {
  return me.workspaces.find((w) => w.id === ws)?.permissions.includes(permission) ?? false;
}

/**
 * `can` for the workspace on screen. It reads the live `me` (refreshed on focus and after a
 * FORBIDDEN), and the permissions the page was rendered with until that has loaded.
 */
export function useCan(permission: Permission): boolean {
  return usePermissionCheck()(permission);
}

/** `useCan` as a function, for a list filtered by several permissions in one render. */
export function usePermissionCheck(): (permission: Permission) => boolean {
  const workspace = useWorkspace();
  const { data: me } = useQuery(meQuery(useHubFetcher()));
  return (permission) => (me ? can(me, workspace.id, permission) : workspace.permissions.includes(permission));
}
