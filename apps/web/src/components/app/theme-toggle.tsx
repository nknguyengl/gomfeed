'use client';

import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';

import { Button } from '@/components/ui/button';
import { useHydrated } from '@/lib/use-hydrated';

const ORDER = ['system', 'dark', 'light'] as const;
type ThemeChoice = (typeof ORDER)[number];

const ICON = { system: MonitorIcon, dark: MoonIcon, light: SunIcon } satisfies Record<ThemeChoice, unknown>;

const isChoice = (value: string | undefined): value is ThemeChoice =>
  ORDER.includes(value as ThemeChoice);

/** Cycles system → dark → light. The stored choice is unknown on the server, so it renders as system until hydrated. */
export function ThemeToggle() {
  const t = useTranslations('shell.theme');
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const current: ThemeChoice = hydrated && isChoice(theme) ? theme : 'system';
  const next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length] ?? 'system';
  const Icon = ICON[current];
  const label = t(current);

  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      onClick={() => setTheme(next)}
    >
      <Icon aria-hidden />
    </Button>
  );
}
