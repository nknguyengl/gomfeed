import { ActivityIcon, ArchiveIcon, GlobeIcon, KeyRoundIcon, type LucideIcon, RefreshCwIcon, UsersIcon } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { cn } from '@/lib/utils';
import { useStrings } from '../lib/i18n';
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

/** The app's mark: the rounded ink square with its gathering arc. */
/** The app's mark in ink on light, and turned around on dark so it does not sink into the sidebar. */
function Logo() {
  return (
    <svg viewBox="0 0 1024 1024" className="size-[26px] shrink-0" aria-hidden>
      <path d="M280 0H744C954 0 1024 70 1024 280V744C1024 954 954 1024 744 1024H280C70 1024 0 954 0 744V280C0 70 70 0 280 0Z" className="fill-foreground" />
      <path d="M742 512A230 230 0 1 1 609.2 303.5" fill="none" className="stroke-background" strokeWidth="120" strokeLinecap="round" />
      <circle cx="512" cy="512" r="78" className="fill-background" />
    </svg>
  );
}

/**
 * The control center's left column: the app's name and the server's state, one entry per tab, and the
 * version and the data kept at its foot. Up and down arrows move between the tabs.
 */
export function Sidebar(props: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  status: ReactNode;
  badges: Partial<Record<Tab, NavBadge>>;
  version: string;
  data: string | null;
}) {
  const s = useStrings().control;
  const items = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  const onKey = (e: KeyboardEvent, at: Tab) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = TABS[(TABS.indexOf(at) + step + TABS.length) % TABS.length]!;
    props.onTab(next);
    items.current[next]?.focus();
  };

  return (
    <nav aria-label={s.navLabel} className="flex min-h-0 flex-col gap-1 border-r border-subtle bg-surface-raised px-3 py-4">
      <div className="flex flex-col gap-2 px-2 pt-1 pb-3">
        <div className="flex items-center gap-2.5 text-h2 font-semibold">
          <Logo />
          Gomfeed
        </div>
        <div aria-live="polite">{props.status}</div>
      </div>
      <p className="px-2 pt-2 pb-1.5 text-xs text-subtle">{s.title}</p>
      {TABS.map((tab) => {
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
              'flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sidebar-foreground transition-colors duration-150 ease-(--ease) outline-none hover:bg-accent hover:text-foreground focus-visible:focus-mark-inset',
              current && 'bg-card font-medium text-foreground shadow-card hover:bg-card',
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
      })}
      <dl className="mt-auto flex flex-col gap-2.5 border-t border-subtle px-2 pt-3 text-xs text-muted-foreground">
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
  );
}
