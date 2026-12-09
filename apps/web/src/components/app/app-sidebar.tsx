import { useTranslations } from 'next-intl';

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  SidebarSeparator,
} from '@/components/ui/sidebar';
import type { WorkspaceProfile } from '@/lib/workspace-profile';

import { AccountMenu } from './account-menu';
import { NavGroups } from './nav-groups';
import { WorkspaceSwitcher } from './workspace-switcher';

/**
 * The app's navigation, on the sidebar colour beside the inset content: the workspace switcher,
 * the nav groups with their counts and row menus, and the account menu at the foot. Hidden from
 * the md breakpoint up, it narrows to a rail of icons whose names show as tooltips; counts, row
 * menus and group labels give way with the labels.
 */
export function AppSidebar({ workspace }: { workspace: WorkspaceProfile }) {
  const t = useTranslations();
  return (
    <Sidebar variant="inset" collapsible="icon" mobileTitle={t('shell.navTitle')} mobileDescription={t('shell.navDescription')}>
      <SidebarHeader>
        <WorkspaceSwitcher workspace={workspace} />
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t('nav.label')}>
          <NavGroups ws={workspace.id} />
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <SidebarSeparator className="mx-0" />
        <AccountMenu account={workspace} ws={workspace.id} guideHiddenOnServer={workspace.gettingStartedHidden} />
      </SidebarFooter>
      {/* A mouse strip on the edge; the top bar's button is the keyboard path, so the strip takes no tab stop. */}
      <SidebarRail aria-label={t('shell.toggleNav')} title={t('shell.toggleNav')} />
    </Sidebar>
  );
}
