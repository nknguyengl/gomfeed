import { cookies } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import type { CSSProperties } from 'react';

import { AccountAlerts } from '@/components/app/account-alerts';
import { AppSidebar } from '@/components/app/app-sidebar';
import { AppTopbar } from '@/components/app/app-topbar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { getMemberId, requireWorkspace } from '@/data/session';
import { getSupportUrl } from '@/data/support';
import { gettingStartedCookie } from '@/features/dashboard/getting-started-cookie';
import { toWorkspaceProfile } from '@/lib/workspace-profile';

// The generated sidebar defaults to 16rem; the design system's width lives in a token.
const SIDEBAR_STYLE = { '--sidebar-width': 'var(--sidebar-w)' } as CSSProperties;

/** The cookie the generated sidebar writes when it is hidden or shown. */
const SIDEBAR_COOKIE = 'sidebar_state';

/**
 * The app shell around every workspace screen: the sidebar on its own colour and the screen in an
 * inset card beside it. From the `md` breakpoint up the card holds the viewport height and its content scrolls
 * inside it, under a fixed bar; below that the page scrolls and the bar sticks. The workspace and
 * the event stream come from the workspace layout above; the reads here are the request's cached ones.
 */
export default async function AppShellLayout({ children, params }: LayoutProps<'/w/[ws]'>) {
  const { ws } = await params;
  const { me, workspace } = await requireWorkspace(ws);
  const memberId = await getMemberId(workspace.id, me.user.id);
  const jar = await cookies();
  const profile = toWorkspaceProfile(me, workspace, memberId, await getSupportUrl(), jar.get(gettingStartedCookie(me.user.id, workspace.id))?.value === '1');
  const t = await getTranslations('shell');
  const defaultOpen = jar.get(SIDEBAR_COOKIE)?.value !== 'false';

  return (
    <SidebarProvider defaultOpen={defaultOpen} style={SIDEBAR_STYLE} className="md:h-svh md:overflow-hidden">
      <a
        href="#main-content"
        className="bg-background focus:shadow-elevated sr-only z-(--z-toast) rounded-md px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      <AppSidebar workspace={profile} />
      <SidebarInset className="min-w-0 md:overflow-hidden">
        <AppTopbar workspace={profile} />
        <div id="main-content" tabIndex={-1} className="flex w-full flex-1 flex-col gap-5 p-4 outline-none *:shrink-0 sm:p-6 md:overflow-y-auto">
          <AccountAlerts />
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
