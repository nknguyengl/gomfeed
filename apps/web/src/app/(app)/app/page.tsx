import { redirect } from 'next/navigation';

import { getMe } from '@/data/session';

/**
 * The way into the app from anywhere: the user's default workspace, else their first, else the
 * workspace picker; without a session, the login page.
 */
export default async function AppHomePage() {
  const me = await getMe();
  if (!me) redirect('/login');
  const ws = me.defaultWorkspaceId ?? me.workspaces[0]?.id;
  redirect(ws ? `/w/${ws}` : '/select-workspace');
}
