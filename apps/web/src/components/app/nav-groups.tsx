'use client';

import { PlusIcon, SettingsIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import { usePermissionCheck } from '@/lib/permissions';
import { useWorkspace } from '@/providers/workspace-provider';

import { type NavGroup, navHref, visibleNavGroups } from './nav-config';
import { NavCount } from './nav-count';
import { NavGroupLink, NavLink } from './nav-link';
import { NavShortcuts } from './nav-shortcuts';

/** The settings pages list themselves beside the open page, so the sidebar has one way in. */
function SettingsEntry({ group, ws }: { group: NavGroup; ws: string }) {
  const t = useTranslations('nav');
  return (
    <SidebarMenuItem>
      <NavGroupLink label={t('groups.settings')} icon={SettingsIcon} items={group.items} ws={ws} />
    </SidebarMenuItem>
  );
}

/** The sidebar's groups with the entries the member's role grants, their counts and row menus. */
export function NavGroups({ ws }: { ws: string }) {
  const t = useTranslations();
  const allowed = usePermissionCheck();
  const groups = visibleNavGroups(allowed, useWorkspace());
  // Settings closes the last group as its final row, so it keeps the rhythm of the rows above it.
  const settings = groups.find((group) => group.key === 'settings');
  const listed = groups.filter((group) => group.key !== 'settings');
  return (
    <>
      {listed.map((group, index) => (
        <SidebarGroup key={group.key ?? 'home'} className="py-1">
          {/* On the icon rail the label is pulled up over the row above and made invisible; it must not take that row's clicks. */}
          {group.key ? <SidebarGroupLabel className="group-data-[collapsible=icon]:pointer-events-none">{t(`nav.groups.${group.key}`)}</SidebarGroupLabel> : null}
          {/* A sibling of the label: the action is placed against the group, and inside the label it would take its clicks. */}
          {group.key === 'collect' && allowed('source:manage') ? (
            <SidebarGroupAction render={<Link href={`${navHref(ws, 'sources')}?new=true`} />} className="top-2.5">
              <PlusIcon aria-hidden />
              <span className="sr-only">{t('common.addSource')}</span>
            </SidebarGroupAction>
          ) : null}
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => (
                <SidebarMenuItem key={item.key}>
                  <NavLink navKey={item.key} ws={ws} />
                  {item.count ? <NavCount kind={item.count} ws={ws} beside={Boolean(item.shortcuts?.length)} /> : null}
                  {item.shortcuts ? <NavShortcuts navKey={item.key} ws={ws} /> : null}
                </SidebarMenuItem>
              ))}
              {settings && index === listed.length - 1 ? <SettingsEntry group={settings} ws={ws} /> : null}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  );
}
