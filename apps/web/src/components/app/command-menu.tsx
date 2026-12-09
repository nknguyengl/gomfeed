'use client';

import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';

import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command';
import { usePermissionCheck } from '@/lib/permissions';
import { useWorkspace } from '@/providers/workspace-provider';

import { navHref, visibleNavGroups } from './nav-config';

const THEMES = [
  { value: 'light', icon: SunIcon },
  { value: 'dark', icon: MoonIcon },
  { value: 'system', icon: MonitorIcon },
] as const;

/**
 * Cmd/Ctrl+K: the screens the member may open, as the sidebar lists them, and the theme. Loaded on
 * the first request so it stays out of the first page load.
 */
export default function CommandMenu({ ws, open, onOpenChange }: { ws: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations();
  const router = useRouter();
  const { setTheme } = useTheme();
  const groups = visibleNavGroups(usePermissionCheck(), useWorkspace());
  const run = (action: () => void) => {
    onOpenChange(false);
    action();
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title={t('shell.command.title')} description={t('shell.command.description')}>
      <Command>
        <CommandInput placeholder={t('shell.command.placeholder')} />
        <CommandList>
          <CommandEmpty>{t('shell.command.empty')}</CommandEmpty>
          {groups.map((group) => {
            const heading = group.key ? t(`nav.groups.${group.key}`) : t('shell.command.general');
            return (
              <CommandGroup key={group.key ?? 'home'} heading={heading}>
                {group.items.map(({ key, icon: Icon, segment }) => (
                  <CommandItem key={key} value={`${heading} ${t(`nav.${key}`)}`} onSelect={() => run(() => router.push(navHref(ws, segment)))}>
                    <Icon aria-hidden />
                    {t(`nav.${key}`)}
                  </CommandItem>
                ))}
              </CommandGroup>
            );
          })}
          <CommandSeparator />
          <CommandGroup heading={t('shell.appearance')}>
            {THEMES.map(({ value, icon: Icon }) => (
              <CommandItem key={value} value={`${t('shell.appearance')} ${t(`shell.themeOption.${value}`)}`} onSelect={() => run(() => setTheme(value))}>
                <Icon aria-hidden />
                {t(`shell.themeOption.${value}`)}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
