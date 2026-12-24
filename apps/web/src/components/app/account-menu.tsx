'use client';

import { BookOpenIcon, EllipsisIcon, LifeBuoyIcon, ListChecksIcon, LogOutIcon, MonitorIcon, MoonIcon, ShieldIcon, SunIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { useSyncExternalStore, useTransition } from 'react';

import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { useGettingStartedHidden } from '@/features/dashboard/getting-started-visibility';
import { type AppLocale, LOCALES } from '@/i18n/config';
import { useDescribeError } from '@/lib/describe-error';
import { initials } from '@/lib/initials';
import { supportLinkProps } from '@/lib/support-link';
import { useErrorToast } from '@/lib/use-error-toast';
import { useSignOut } from '@/lib/use-sign-out';
import type { AccountProfile } from '@/lib/workspace-profile';
import { useAppAdapter } from '@/providers/app-adapter';

const THEMES = [
  { value: 'system', icon: MonitorIcon },
  { value: 'light', icon: SunIcon },
  { value: 'dark', icon: MoonIcon },
] as const;

const noSubscribe = () => () => {};

/**
 * The sidebar foot: the signed-in member, opening their menu with the theme, the language, the guides (in a new tab), the
 * support channel when the hub has one, the back office for a system admin (outside it), and signing out. A failed sign-out leaves
 * the page as it is and says why. Inside a workspace whose getting-started card the member hid, it brings the card back. The
 * trigger has no `aria-label`: its name is the member it shows.
 */
export function AccountMenu({
  account,
  ws,
  guideHiddenOnServer = false,
  inBackOffice = false,
}: {
  account: AccountProfile;
  ws?: string;
  /** The workspace's getting-started cookie as the server read it, so the menu hydrates as it was drawn. */
  guideHiddenOnServer?: boolean;
  inBackOffice?: boolean;
}) {
  const t = useTranslations('shell');
  const tAdmin = useTranslations('admin');
  const tAuth = useTranslations('auth');
  const tHelp = useTranslations('help');
  const describe = useDescribeError();
  const errorToast = useErrorToast();
  const signOut = useSignOut();
  const { setLocale } = useAppAdapter();
  const { isMobile } = useSidebar();
  const { theme, setTheme } = useTheme();
  // The stored theme is unknown on the server, so the menu reads "auto" until hydrated.
  const hydrated = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const pathname = usePathname();
  const [guideHidden, setGuideHidden] = useGettingStartedHidden(account.userId, ws ?? '', guideHiddenOnServer);
  const showGuide = () => {
    setGuideHidden(false);
    if (ws && pathname !== `/w/${ws}`) router.push(`/w/${ws}`);
  };

  const chooseLocale = (next: AppLocale) => {
    if (next === locale) return;
    startTransition(async () => {
      await setLocale(next);
      router.refresh();
    });
  };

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
            <Avatar>
              <AvatarFallback aria-hidden>{initials(account.memberName)}</AvatarFallback>
            </Avatar>
            <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:sr-only">
              <span className="truncate text-sm font-medium">{account.memberName}</span>
              <span className="text-muted-foreground truncate text-xs">{account.memberEmail}</span>
            </span>
            <EllipsisIcon aria-hidden className="text-muted-foreground ml-auto group-data-[collapsible=icon]:hidden" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side={isMobile ? 'top' : 'right'} align="end" className="min-w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex flex-col">
                <span className="text-foreground truncate text-sm font-medium">{account.memberName}</span>
                <span className="truncate font-normal">{account.memberEmail}</span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('appearance')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={hydrated ? (theme ?? 'system') : 'system'} onValueChange={(value: string) => setTheme(value)}>
                {THEMES.map(({ value, icon: Icon }) => (
                  <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                    <Icon aria-hidden />
                    {t(`themeOption.${value}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('language')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={locale} onValueChange={(value: AppLocale) => chooseLocale(value)}>
                {LOCALES.map((value) => (
                  // Each language is named in itself, so it reads right whichever one is on.
                  <DropdownMenuRadioItem key={value} value={value} lang={value} disabled={pending} closeOnClick>
                    {t(`localeOption.${value}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {account.systemAdmin && !inBackOffice ? (
              <>
                <DropdownMenuGroup>
                  <DropdownMenuItem render={<Link href="/admin" />}>
                    <ShieldIcon aria-hidden />
                    {tAdmin('title')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuGroup>
              <DropdownMenuItem render={<a href="/docs" target="_blank" rel="noopener" />}>
                <BookOpenIcon aria-hidden />
                {tHelp('guides')}
              </DropdownMenuItem>
              {ws && !inBackOffice && guideHidden ? (
                <DropdownMenuItem onClick={showGuide}>
                  <ListChecksIcon aria-hidden />
                  {t('showGettingStarted')}
                </DropdownMenuItem>
              ) : null}
              {account.supportUrl ? (
                <DropdownMenuItem render={<a {...supportLinkProps(account.supportUrl)} />}>
                  <LifeBuoyIcon aria-hidden />
                  {tHelp('support')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                disabled={signOut.isPending}
                onClick={() =>
                  signOut.mutate(undefined, {
                    onError: (error) => errorToast(error, tAuth('signOutFailed', { message: describe(error) })),
                  })
                }
              >
                {signOut.isPending ? <Spinner aria-hidden role={undefined} aria-label={undefined} /> : <LogOutIcon aria-hidden />}
                {t('signOut')}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
