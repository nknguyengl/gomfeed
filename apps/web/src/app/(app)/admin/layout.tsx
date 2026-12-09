import { cookies } from 'next/headers';
import type { ReactNode } from 'react';

import { requireSystemAdmin } from '@/data/session';
import { getSupportUrl } from '@/data/support';
import { AdminShell } from '@/features/admin/shell/admin-shell';
import { toAccountProfile } from '@/lib/workspace-profile';

/** The cookie the generated sidebar writes when it is hidden or shown, shared with the workspace shell. */
const SIDEBAR_COOKIE = 'sidebar_state';

/**
 * The back office, for system admins only: anyone else gets the app's not-found page. It opens no
 * event stream and reads no workspace; each page checks the admin again, since a layout does not
 * run on client navigation.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireSystemAdmin();
  const defaultOpen = (await cookies()).get(SIDEBAR_COOKIE)?.value !== 'false';
  return (
    <AdminShell account={toAccountProfile(me, await getSupportUrl())} defaultOpen={defaultOpen}>
      {children}
    </AdminShell>
  );
}
