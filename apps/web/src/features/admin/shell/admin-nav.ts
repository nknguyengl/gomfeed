import { ActivityIcon, BuildingIcon, FactoryIcon, type LucideIcon, RssIcon, ScrollTextIcon, SearchIcon, UsersIcon } from 'lucide-react';

/** A back-office section: a message key under `admin.nav`. */
export type AdminNavKey = 'signals' | 'workspaces' | 'users' | 'industries' | 'discovery' | 'pool' | 'audit';

export interface AdminNavItem {
  key: AdminNavKey;
  icon: LucideIcon;
  href: `/admin/${string}`;
}

/** The back office's sections, in the sidebar's order. */
export const ADMIN_NAV: readonly AdminNavItem[] = [
  { key: 'signals', icon: ActivityIcon, href: '/admin/signals' },
  { key: 'workspaces', icon: BuildingIcon, href: '/admin/workspaces' },
  { key: 'users', icon: UsersIcon, href: '/admin/users' },
  { key: 'industries', icon: FactoryIcon, href: '/admin/industries' },
  { key: 'discovery', icon: SearchIcon, href: '/admin/discovery' },
  { key: 'pool', icon: RssIcon, href: '/admin/pool' },
  { key: 'audit', icon: ScrollTextIcon, href: '/admin/audit' },
];

/** The signal room: on it the back office has no sidebar and turns dark (see admin-frame.tsx). */
export const SIGNAL_ROOM_PATH = '/admin/signals';

/** The section `pathname` is in, its detail pages included; null outside the sections. */
export function activeAdminItem(pathname: string): AdminNavItem | null {
  return ADMIN_NAV.find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`)) ?? null;
}
