'use client';

import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { BrandMark } from '@/components/app/brand-mark';
import { LinkButton } from '@/components/app/link-button';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { SidebarTrigger, useSidebar } from '@/components/ui/sidebar';

import { ADMIN_NAV, activeAdminItem, SIGNAL_ROOM_PATH } from './admin-nav';

/**
 * The back office's bar: the sidebar toggle, the area and the section on screen, and the way back
 * to the app. On the signal room, which has no sidebar, it lists the sections itself.
 */
export function AdminTopbar() {
  const pathname = usePathname();
  return pathname === SIGNAL_ROOM_PATH ? <SectionBar pathname={pathname} /> : <Bar pathname={pathname} />;
}

function SectionBar({ pathname }: { pathname: string }) {
  const t = useTranslations();
  return (
    <header className="flex h-(--topbar-h) shrink-0 items-center gap-2 border-b border-subtle px-3 sm:gap-4 sm:px-5">
      <BrandMark className="size-7 shrink-0" />
      <nav aria-label={t('admin.title')} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
        <ul className="flex items-center gap-1">
          {ADMIN_NAV.map((item) => (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={pathname === item.href ? 'page' : undefined}
                className="text-muted-foreground hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground focus-visible:focus-mark block rounded-sm px-2.5 py-1.5 text-sm whitespace-nowrap transition-colors aria-[current=page]:font-medium"
              >
                {t(`admin.nav.${item.key}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {/* `/app` opens the user's default workspace. */}
      <LinkButton href="/app" variant="ghost" aria-label={t('admin.backToApp')} className="shrink-0">
        <ArrowLeftIcon data-icon="inline-start" aria-hidden />
        <span className="max-sm:hidden">{t('admin.backToApp')}</span>
      </LinkButton>
    </header>
  );
}

function Bar({ pathname }: { pathname: string }) {
  const t = useTranslations();
  const { isMobile, open, openMobile } = useSidebar();
  const current = activeAdminItem(pathname);
  const onSection = current !== null && pathname === current.href;

  return (
    <header className="bg-background/82 sticky top-0 z-(--z-topbar) flex h-(--topbar-h) shrink-0 items-center gap-2 border-b border-subtle px-3 backdrop-blur sm:px-4 md:static md:rounded-t-xl md:bg-transparent md:backdrop-blur-none">
      <SidebarTrigger aria-label={t('shell.toggleNav')} aria-expanded={isMobile ? openMobile : open} className="-ml-1" />
      <Breadcrumb aria-label={t('shell.breadcrumb')} className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className="hidden min-w-0 sm:inline-flex">
            <span className="truncate">{t('admin.title')}</span>
          </BreadcrumbItem>
          {current ? (
            <>
              <BreadcrumbSeparator className="hidden sm:inline-flex" />
              <BreadcrumbItem className="min-w-0">
                {onSection ? (
                  <BreadcrumbPage className="truncate font-medium">{t(`admin.nav.${current.key}`)}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={current.href} />} className="truncate">
                    {t(`admin.nav.${current.key}`)}
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </>
          ) : null}
        </BreadcrumbList>
      </Breadcrumb>
      {/* `/app` opens the user's default workspace. */}
      <LinkButton href="/app" variant="ghost" className="shrink-0">
        <ArrowLeftIcon data-icon="inline-start" aria-hidden />
        {t('admin.backToApp')}
      </LinkButton>
    </header>
  );
}
