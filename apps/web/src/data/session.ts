import 'server-only';

import { type Me, type MemberId, type MyWorkspace, type Permission, WorkspaceId } from '@gomfeed/contracts';
import { headers } from 'next/headers';
import { forbidden, notFound, redirect, unstable_rethrow } from 'next/navigation';
import { cache } from 'react';

import { loginHref } from '@/lib/hard-navigate';

import { isHubError } from './hub/errors';
import { getMe as readMe, getMyMemberId } from './hub/me';
import { serverFetcher } from './hub/server-fetcher';
import { REQUEST_URL_HEADER } from './session-header';

/**
 * `/api/me` for this request, read once however many layouts and pages ask: null without a session.
 * Any other failure is thrown for the error boundary.
 */
export const getMe = cache(async (): Promise<Me | null> => {
  try {
    return await readMe(serverFetcher);
  } catch (error) {
    unstable_rethrow(error);
    if (isHubError(error, 'NEED_LOGIN')) return null;
    throw error;
  }
});

/** The signed-in user's id, or null when there is none or the hub cannot say. Never throws a hub error. */
export async function getSessionUserId(): Promise<string | null> {
  try {
    return (await getMe())?.user.id ?? null;
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}

/** The path and query of the page being rendered, to come back to after signing in. */
async function requestPath(): Promise<string> {
  return (await headers()).get(REQUEST_URL_HEADER) ?? '/';
}

/** The signed-in user; without a session, the login page that returns to `next` (this page by default). */
export async function requireMe(next?: string): Promise<Me> {
  const me = await getMe();
  if (!me) redirect(loginHref(next ?? (await requestPath())));
  return me;
}

export interface WorkspaceSession {
  me: Me;
  workspace: MyWorkspace;
}

/**
 * The signed-in user and workspace `ws`, for every layout and page under `/w/[ws]` (a layout is not
 * rendered again on client navigation, so each page checks too). Not an id: not found; an id in
 * capitals: the same URL in lower case. Without a session it is the login page; for a workspace the
 * user is not a member of, the workspace picker.
 */
export async function requireWorkspace(ws: string): Promise<WorkspaceSession> {
  // Not an id: no page, whichever of the layout and the page renders first.
  if (!WorkspaceId.safeParse(ws).success) notFound();
  // One spelling of each id, so the page's query keys and hub calls match the shell's.
  const id = ws.toLowerCase();
  if (id !== ws) redirect((await requestPath()).replace(`/w/${ws}`, `/w/${id}`));
  const me = await requireMe();
  const workspace = me.workspaces.find((w) => w.id === id);
  if (!workspace) redirect('/select-workspace');
  return { me, workspace };
}

/** `requireWorkspace`, then the forbidden page unless the role grants `permission`. */
export async function requirePermission(ws: string, permission: Permission): Promise<WorkspaceSession> {
  const session = await requireWorkspace(ws);
  if (!session.workspace.permissions.includes(permission)) forbidden();
  return session;
}

/** The signed-in member's row id in `ws`, read once per request. */
export const getMemberId = cache(async (ws: string, userId: string): Promise<MemberId | null> => getMyMemberId(serverFetcher, ws, userId));

/**
 * The signed-in system admin, for the back office's layout and each of its pages (a layout is not
 * rendered again on client navigation). Without a session it is the login page; anyone else gets
 * the app's not-found page, so the back office does not show it exists.
 */
export async function requireSystemAdmin(): Promise<Me> {
  const me = await requireMe();
  if (me.systemAdmin !== true) notFound();
  return me;
}
