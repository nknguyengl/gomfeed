import { ActivityIcon, ArchiveIcon, GlobeIcon, KeyRoundIcon, type LucideIcon, RefreshCwIcon, UsersIcon } from 'lucide-react';
import { Fragment, type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { LangPref } from '../lib/bridge';
import { useStrings } from '../lib/i18n';
import { isMac } from '../lib/platform';
import { Pill, type Tone } from '../steps';

export const TABS = ['status', 'env', 'accounts', 'update', 'backup', 'share'] as const;
export type Tab = (typeof TABS)[number];

const ICONS: Record<Tab, LucideIcon> = {
  status: ActivityIcon,
  env: KeyRoundIcon,
  accounts: UsersIcon,
  update: RefreshCwIcon,
  backup: ArchiveIcon,
  share: GlobeIcon,
};

/** A word beside a tab, such as "New" on Update when a newer version is out. */
export type NavBadge = { text: string; tone: Tone };

/** The app's mark in ink on light, and turned around on dark so it does not sink into the sidebar. */
export function Logo({ className = 'size-[26px]' }: { className?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn(className, 'shrink-0')} aria-hidden>
      <path d="M280 0H744C954 0 1024 70 1024 280V744C1024 954 954 1024 744 1024H280C70 1024 0 954 0 744V280C0 70 70 0 280 0Z" className="fill-foreground" />
      <path d="M742 512A230 230 0 1 1 609.2 303.5" fill="none" className="stroke-background" strokeWidth="120" strokeLinecap="round" />
      <circle cx="512" cy="512" r="78" className="fill-background" />
    </svg>
  );
}

const LANGUAGES: LangPref[] = ['system', 'vi', 'en'];

/** The tabs in the sidebar's groups, in the order of `TABS`, so the arrows walk them as shown. */
const NAV_GROUPS: { label: 'server' | 'maintenance' | 'remote'; tabs: Tab[] }[] = [
  { label: 'server', tabs: ['status', 'env', 'accounts'] },
  { label: 'maintenance', tabs: ['update', 'backup'] },
  { label: 'remote', tabs: ['share'] },
];

/**
 * The control center's left column: a panel inset from the window's edge with the app's name and the
 * server's state, the tabs in their groups, and the language, the version and the data kept at its foot. On macOS
 * the strip above the panel holds the window's traffic lights and moves the window. Up and down
 * arrows move between the tabs.
 */
export function Sidebar(props: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  status: ReactNode;
  badges: Partial<Record<Tab, NavBadge>>;
  version: string;
  language: LangPref;
  onLanguage: (language: LangPref) => Promise<void>;
  data: string | null;
}) {
  const s = useStrings().control;
  const items = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const mac = isMac();
  const languageId = useId();
  const [changing, setChanging] = useState(false);

  const chooseLanguage = async (language: LangPref) => {
    if (language === props.language) return;
    setChanging(true);
    try {
      await props.onLanguage(language);
    } finally {
      setChanging(false);
    }
  };

  const onKey = (e: KeyboardEvent, at: Tab) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = TABS[(TABS.indexOf(at) + step + TABS.length) % TABS.length]!;
    props.onTab(next);
    items.current[next]?.focus();
  };

  const item = (tab: Tab) => {
    const Icon = ICONS[tab];
    const badge = props.badges[tab];
    const current = props.tab === tab;
    return (
      <button
        key={tab}
        ref={(el) => {
          items.current[tab] = el;
        }}
        type="button"
        aria-current={current ? 'page' : undefined}
        tabIndex={current ? 0 : -1}
        onClick={() => props.onTab(tab)}
        onKeyDown={(e) => onKey(e, tab)}
        className={cn(
          'flex h-9 w-full shrink-0 items-center gap-2.5 rounded-md px-2.5 text-left text-sidebar-foreground transition-colors duration-150 ease-(--ease) outline-none hover:bg-brand-subtle hover:text-foreground focus-visible:focus-mark-inset',
          current && 'bg-nav-selected font-medium text-foreground hover:bg-nav-selected',
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{s.nav[tab]}</span>
        {/* A space, so the name reads "Sharing On", not "SharingOn"; the flex row ignores it. */}
        {badge && ' '}
        {badge && (
          <Pill tone={badge.tone} dot={false}>
            {badge.text}
          </Pill>
        )}
      </button>
    );
  };

  return (
    <div className={cn('flex min-h-0 flex-col pb-3 pl-3', !mac && 'pt-3')}>
      {/* The window's title bar on macOS: the traffic lights sit here, and it moves the window. */}
      {mac && <div data-tauri-drag-region className="h-11 shrink-0" />}
      <nav
        aria-label={s.navLabel}
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto rounded-lg bg-surface-raised px-2.5 py-3 shadow-[inset_0_0_0_1px_var(--border-subtle)]"
      >
        <div className="flex items-center gap-3 px-2 pt-1.5 pb-3.5">
          <Logo className="size-9" />
          <div className="flex min-w-0 flex-col items-start gap-1">
            <span className="text-h2 leading-[1.2] font-semibold">Gomfeed</span>
            <div aria-live="polite">{props.status}</div>
          </div>
        </div>
        {NAV_GROUPS.map((group) => (
          <Fragment key={group.label}>
            <p role="presentation" className="px-2.5 pt-3.5 pb-1.5 text-xs text-subtle">
              {s.navGroups[group.label]}
            </p>
            {group.tabs.map(item)}
          </Fragment>
        ))}
        <dl className="mt-auto flex flex-col gap-2 border-t border-subtle px-2 pt-3 pb-1 text-xs text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <dt id={languageId}>{s.foot.language}</dt>
            <dd>
              <Select
                items={s.foot.languages}
                value={props.language}
                disabled={changing}
                onValueChange={(value) => void chooseLanguage(value as LangPref)}
              >
                <SelectTrigger size="sm" aria-labelledby={languageId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LANGUAGES.map((language) => (
                    <SelectItem key={language} value={language}>
                      {s.foot.languages[language]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{s.foot.version}</dt>
            <dd className="font-mono tabular-nums">{props.version}</dd>
          </div>
          {props.data && (
            <div className="flex justify-between gap-2">
              <dt>{s.foot.data}</dt>
              <dd className="tabular-nums">{props.data}</dd>
            </div>
          )}
        </dl>
      </nav>
    </div>
  );
}
