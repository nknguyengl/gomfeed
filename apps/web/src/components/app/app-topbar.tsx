'use client';

import Link from 'next/link';
import { MessageSquareIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { SidebarTrigger, useSidebar } from '@/components/ui/sidebar';
import { formatCount } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import type { WorkspaceProfile } from '@/lib/workspace-profile';

import { CommandMenuButton } from './command-menu-button';
import { LinkButton } from './link-button';
import { LiveChip } from './live-chip';
import { activeNavItem, navHref } from './nav-config';
import { useUnseenReplies } from './nav-count';

/** Below `md` the sidebar mounts only while open, so the unseen replies also show in the bar. */
function MobileUnseenReplies({ ws }: { ws: string }) {
  const t = useTranslations('nav');
  const format = useFormatter();
  const { count, more } = useUnseenReplies(ws);
  if (count === 0) return null;
  return (
    <LinkButton href={navHref(ws, 'replies')} variant="ghost" size="icon" className="relative shrink-0 md:hidden">
      <MessageSquareIcon aria-hidden />
      <span aria-hidden className="bg-tone-info-bg text-tone-info absolute -end-0.5 -top-0.5 min-w-4 rounded-full px-1 text-center text-xs leading-4">
        {formatCount(format, count)}
        {more ? '+' : ''}
      </span>
      <span className="sr-only">{t(`counts.${more ? 'unseenRepliesMore' : 'unseenReplies'}`, { count })}</span>
    </LinkButton>
  );
}

/**
 * The bar at the top of the inset: the button that hides or shows the sidebar (the drawer below the
 * `md` breakpoint), where you are, and the live chip.
 */
export function AppTopbar({ workspace }: { workspace: WorkspaceProfile }) {
  const t = useTranslations();
  const pathname = usePathname();
  const { isMobile, open, openMobile } = useSidebar();
  const current = activeNavItem(pathname, workspace.id);
  const home = navHref(workspace.id, '');
  const onHome = current?.key === 'dashboard';
  const canReadLeads = useCan('lead:read');

  return (
    <header className="bg-background/82 sticky top-0 z-(--z-topbar) flex h-(--topbar-h) shrink-0 items-center gap-2 border-b border-subtle px-3 backdrop-blur sm:px-4 md:static md:rounded-t-xl md:bg-transparent md:backdrop-blur-none">
      {/* The generated trigger names itself in English; the aria-label replaces that name. */}
      <SidebarTrigger aria-label={t('shell.toggleNav')} aria-expanded={isMobile ? openMobile : open} className="-ml-1" />
      <Breadcrumb aria-label={t('shell.breadcrumb')} className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className={onHome ? 'min-w-0' : 'hidden min-w-0 sm:inline-flex'}>
            {onHome ? (
              <BreadcrumbPage className="truncate font-medium">{workspace.name}</BreadcrumbPage>
            ) : (
              <BreadcrumbLink render={<Link href={home} />} className="truncate">
                {workspace.name}
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          {current && !onHome ? (
            <>
              <BreadcrumbSeparator className="hidden sm:inline-flex" />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="truncate font-medium">{t(`nav.${current.key}`)}</BreadcrumbPage>
              </BreadcrumbItem>
            </>
          ) : null}
        </BreadcrumbList>
      </Breadcrumb>
      <CommandMenuButton ws={workspace.id} />
      {canReadLeads ? <MobileUnseenReplies ws={workspace.id} /> : null}
      <LiveChip />
    </header>
  );
}
