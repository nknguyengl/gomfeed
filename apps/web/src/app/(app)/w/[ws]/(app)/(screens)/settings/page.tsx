import { redirect } from 'next/navigation';

import { navHref } from '@/components/app/nav-config';

/** Every member may open the workspace settings, so `/settings` lands there. */
export default async function SettingsIndex({ params }: PageProps<'/w/[ws]/settings'>) {
  const { ws } = await params;
  redirect(navHref(ws, 'settings/workspace'));
}
