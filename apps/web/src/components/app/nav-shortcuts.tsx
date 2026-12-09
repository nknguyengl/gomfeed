'use client';

import { EllipsisIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarMenuAction, useSidebar } from '@/components/ui/sidebar';
import { usePermissionCheck } from '@/lib/permissions';

import { navHref, type NavKey, navItem } from './nav-config';

/**
 * The menu on a sidebar row: filtered views of that screen, each a plain link into its URL state.
 * From the `md` breakpoint up it shows on hover or focus; in the drawer it is always there.
 */
export function NavShortcuts({ navKey, ws }: { navKey: NavKey; ws: string }) {
  const t = useTranslations('nav');
  const { isMobile, setOpenMobile } = useSidebar();
  const allowed = usePermissionCheck();
  const item = navItem(navKey);
  const shortcuts = item.shortcuts?.filter((shortcut) => !shortcut.gate || allowed(shortcut.gate)) ?? [];
  if (!shortcuts.length || item.segment === undefined) return null;
  const href = navHref(ws, item.segment);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={t('shortcutsFor', { name: t(item.key) })} />}>
        <EllipsisIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent side={isMobile ? 'bottom' : 'right'} align={isMobile ? 'end' : 'start'} className="min-w-44">
        <DropdownMenuGroup>
          {shortcuts.map((shortcut) => (
            <DropdownMenuItem
              key={shortcut.key}
              render={<Link href={`${href}?${shortcut.query}`} />}
              onClick={() => setOpenMobile(false)}
            >
              {t(`shortcuts.${shortcut.key}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
