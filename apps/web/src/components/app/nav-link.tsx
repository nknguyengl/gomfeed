'use client';

import type { LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { SidebarMenuButton, useSidebar } from '@/components/ui/sidebar';

import { activeNavItem, navHref, type NavItem, type NavKey, navItem } from './nav-config';

/**
 * One sidebar row: a link, marked `aria-current` while its screen is open. On the icon rail the
 * tooltip carries the name the clipped label no longer shows.
 */
function NavEntry({ icon: Icon, label, href, active }: { icon: LucideIcon; label: string; href: string; active: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuButton
      render={<Link href={href} />}
      isActive={active}
      tooltip={label}
      aria-current={active ? 'page' : undefined}
      // A count beside the row menu sits further in, so the label stops before both.
      className="data-active:shadow-subtle group-has-data-[sidebar=menu-action]/menu-item:group-has-data-[sidebar=menu-badge]/menu-item:pr-14"
      onClick={() => setOpenMobile(false)}
    >
      <Icon aria-hidden />
      <span>{label}</span>
    </SidebarMenuButton>
  );
}

/** The sidebar entry for one screen. */
export function NavLink({ navKey, ws }: { navKey: NavKey; ws: string }) {
  const t = useTranslations();
  const item = navItem(navKey);
  const active = activeNavItem(usePathname(), ws)?.key === item.key;
  return <NavEntry icon={item.icon} label={t(`nav.${item.key}`)} href={navHref(ws, item.segment)} active={active} />;
}

/**
 * One entry for a group of pages that carry their own menu, such as Settings: it opens the first
 * page the member may see and stays active on every page of the group.
 */
export function NavGroupLink({ label, icon, items, ws }: { label: string; icon: LucideIcon; items: readonly NavItem[]; ws: string }) {
  const current = activeNavItem(usePathname(), ws);
  const first = items[0];
  if (!first) return null;
  return <NavEntry icon={icon} label={label} href={navHref(ws, first.segment)} active={items.some((item) => item.key === current?.key)} />;
}
