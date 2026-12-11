'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { AccountMenu } from '@/components/app/account-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from '@/components/ui/sidebar';
import type { AccountProfile } from '@/lib/workspace-profile';

import { ADMIN_NAV, activeAdminItem } from './admin-nav';

/**
 * The back office's navigation, drawn like the workspace sidebar but reading no workspace: the
 * product mark with the area's name, its sections, and the account menu at the foot.
 */
export function AdminSidebar({ account }: { account: AccountProfile }) {
  const t = useTranslations();
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const active = activeAdminItem(pathname)?.key;
  return (
    <Sidebar variant="inset" collapsible="icon" mobileTitle={t('admin.title')} mobileDescription={t('admin.navDescription')}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link href="/admin" />} onClick={() => setOpenMobile(false)}>
              <BrandMark className="size-8" />
              <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:sr-only">
                <span className="truncate text-sm font-semibold">{t('admin.title')}</span>
                <span className="text-muted-foreground truncate text-xs">{t('common.appName')}</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t('admin.navLabel')}>
          <SidebarGroup className="py-1">
            <SidebarGroupContent>
              <SidebarMenu>
                {ADMIN_NAV.map(({ key, icon: Icon, href }) => (
                  <SidebarMenuItem key={key}>
                    <SidebarMenuButton
                      render={<Link href={href} />}
                      isActive={active === key}
                      tooltip={t(`admin.nav.${key}`)}
                      aria-current={active === key ? 'page' : undefined}
                      className="data-active:shadow-subtle"
                      onClick={() => setOpenMobile(false)}
                    >
                      <Icon aria-hidden />
                      <span>{t(`admin.nav.${key}`)}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <SidebarSeparator className="mx-0" />
        <AccountMenu account={account} inBackOffice />
      </SidebarFooter>
      <SidebarRail aria-label={t('shell.toggleNav')} title={t('shell.toggleNav')} />
    </Sidebar>
  );
}
