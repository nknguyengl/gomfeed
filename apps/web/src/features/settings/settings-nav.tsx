'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { activeNavItem, navHref, type NavItem, visibleNavGroups } from '@/components/app/nav-config';
import { OptionSelect } from '@/components/app/option-select';
import { usePermissionCheck } from '@/lib/permissions';
import { useWorkspace } from '@/providers/workspace-provider';

/** The settings pages the member may open, with the sidebar's own gates. */
export function useSettingsItems(): readonly NavItem[] {
  const allowed = usePermissionCheck();
  return visibleNavGroups(allowed, useWorkspace()).find((group) => group.key === 'settings')?.items ?? [];
}

/** Links between the settings pages: a column beside the page on wide screens, a select above it on narrow ones. */
export function SettingsNav() {
  const t = useTranslations('nav');
  const ts = useTranslations('settings');
  const ws = useWorkspace().id;
  const pathname = usePathname();
  const router = useRouter();
  const items = useSettingsItems();
  const current = activeNavItem(pathname, ws);
  const value = items.some((item) => item.key === current?.key) ? current?.segment : undefined;

  return (
    <>
      <div className="lg:hidden">
        <OptionSelect
          aria-label={ts('pickPage')}
          className="w-full"
          value={value ?? ''}
          options={items.map((item) => ({ value: item.segment, label: t(item.key) }))}
          onValueChange={(segment) => router.push(navHref(ws, segment))}
        />
      </div>
      <nav aria-label={ts('navLabel')} className="hidden lg:block">
        <ul className="flex flex-col gap-0.5">
          {items.map((item) => {
            const Icon = item.icon;
            const active = item.segment === value;
            return (
              <li key={item.key}>
                <Link
                  href={navHref(ws, item.segment)}
                  aria-current={active ? 'page' : undefined}
                  // The sidebar's own row: the open page sits on the raised surface.
                  className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:focus-mark aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground flex h-9 items-center gap-2 rounded-sm px-2.5 text-sm transition-colors outline-none aria-[current=page]:font-medium [&_svg]:size-4 [&_svg]:shrink-0"
                >
                  <Icon aria-hidden />
                  {t(item.key)}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
