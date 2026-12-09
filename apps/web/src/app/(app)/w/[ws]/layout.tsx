import { cookies } from 'next/headers';
import { dehydrate, HydrationBoundary } from '@tanstack/react-query';

import { meQuery } from '@/data/queries';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { getMemberId, requireWorkspace } from '@/data/session';
import { getSupportUrl } from '@/data/support';
import { getQueryClient } from '@/data/server-query-client';
import { gettingStartedCookie } from '@/features/dashboard/getting-started-cookie';
import { toWorkspaceProfile } from '@/lib/workspace-profile';
import { HubEventsProvider } from '@/providers/hub-events-provider';
import { WorkspaceProvider } from '@/providers/workspace-provider';

/**
 * What every workspace page needs, whatever frame it is drawn in: the workspace and the member, the
 * `me` the request already read, and the tab's event stream of the workspace, which keeps every
 * screen's data current. The app shell (`(app)`) and the setup frame (`(setup)`) sit inside. A `ws`
 * that is not a workspace id is a 404; one the user is not a member of opens the workspace picker.
 */
export default async function WorkspaceLayout({ children, params }: LayoutProps<'/w/[ws]'>) {
  const { ws } = await params;
  const { me, workspace } = await requireWorkspace(ws);
  const memberId = await getMemberId(workspace.id, me.user.id);
  const profile = toWorkspaceProfile(me, workspace, memberId, await getSupportUrl(), (await cookies()).get(gettingStartedCookie(me.user.id, workspace.id))?.value === '1');
  // The shell reads the workspace list and permissions from the `me` this request already read.
  const client = getQueryClient();
  const meKey = meQuery(serverFetcher).queryKey;
  client.setQueryData(meKey, me);
  // Only `me`: the page hands over its own reads with its content. The request's client may
  // already hold them, and hydrated here, with the shell, the stream's catch-up would mark them
  // stale before the page that shows them hydrates.
  const shellState = dehydrate(client, { shouldDehydrateQuery: (query) => query.queryHash === JSON.stringify(meKey) });

  return (
    <HydrationBoundary state={shellState}>
      <WorkspaceProvider workspace={profile}>
        {/* Another workspace starts every screen's own state, and the event stream, afresh. */}
        <HubEventsProvider key={workspace.id} ws={workspace.id} userId={me.user.id}>
          {children}
        </HubEventsProvider>
      </WorkspaceProvider>
    </HydrationBoundary>
  );
}
