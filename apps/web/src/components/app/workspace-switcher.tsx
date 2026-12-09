'use client';

import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { useHubFetcher } from '@/data/data-source-context';
import { meQuery } from '@/data/queries';
import { initials } from '@/lib/initials';
import type { WorkspaceProfile } from '@/lib/workspace-profile';
import { BrandMark } from '@/components/app/brand-mark';

import { navHref } from './nav-config';

/**
 * The sidebar head: the product mark, the workspace on screen and the viewer's role in it, opening
 * the list of the user's workspaces (from `/api/me`, which the layout already read) and the way to
 * create another. The trigger has no `aria-label`: its accessible name is the workspace it shows.
 */
export function WorkspaceSwitcher({ workspace }: { workspace: WorkspaceProfile }) {
  const t = useTranslations('shell');
  const { setOpenMobile } = useSidebar();
  const { data: me } = useQuery(meQuery(useHubFetcher()));
  const workspaces = me?.workspaces ?? [{ id: workspace.id, name: workspace.name }];
  const close = () => setOpenMobile(false);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground"
              />
            }
          >
            <BrandMark className="size-8" />
            <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:sr-only">
              <span className="truncate text-sm font-semibold">{workspace.name}</span>
              <span className="text-muted-foreground truncate text-xs">{t(`role.${workspace.role}`)}</span>
            </span>
            <ChevronsUpDownIcon aria-hidden className="text-muted-foreground ml-auto group-data-[collapsible=icon]:hidden" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="start" className="w-(--anchor-width) min-w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('workspaces')}</DropdownMenuLabel>
              {workspaces.map((item) => {
                const current = item.id === workspace.id;
                return (
                  <DropdownMenuItem
                    key={item.id}
                    render={<Link href={navHref(item.id, '')} />}
                    aria-current={current ? 'true' : undefined}
                    onClick={close}
                  >
                    <Avatar size="sm">
                      <AvatarFallback aria-hidden>{initials(item.name)}</AvatarFallback>
                    </Avatar>
                    <span className="truncate">{item.name}</span>
                    {current ? <CheckIcon aria-hidden className="ml-auto" /> : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem render={<Link href="/new-workspace" />} onClick={close}>
                <PlusIcon aria-hidden />
                <span className="truncate">{t('newWorkspace')}</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
