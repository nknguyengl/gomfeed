import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';

import { SidebarInset } from '@/components/ui/sidebar';
import type { AccountProfile } from '@/lib/workspace-profile';

import { AdminFrame } from './admin-frame';
import { AdminSidebar } from './admin-sidebar';
import { AdminTopbar } from './admin-topbar';

/**
 * The back office's frame, the workspace shell's layout without a workspace: no workspace provider,
 * no event stream, no quota banner. The screens read the hub only when they open.
 */
export async function AdminShell({ account, defaultOpen, children }: { account: AccountProfile; defaultOpen: boolean; children: ReactNode }) {
  const t = await getTranslations('shell');
  return (
    <AdminFrame defaultOpen={defaultOpen} sidebar={<AdminSidebar account={account} />}>
      <a
        href="#main-content"
        className="bg-background focus:shadow-elevated sr-only z-(--z-toast) rounded-md px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      <SidebarInset className="min-w-0 md:overflow-hidden">
        <AdminTopbar />
        <div id="main-content" tabIndex={-1} className="flex w-full flex-1 flex-col gap-5 p-4 outline-none *:shrink-0 sm:p-6 md:overflow-y-auto">
          {children}
        </div>
      </SidebarInset>
    </AdminFrame>
  );
}
