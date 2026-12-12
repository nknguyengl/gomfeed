import { ActivityIcon, ArchiveIcon, ChevronDownIcon, GlobeIcon, KeyRoundIcon, type LucideIcon, RefreshCwIcon, UsersIcon } from 'lucide-react';
import { Fragment, type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { LangPref } from '../lib/bridge';
import { type Strings, useStrings } from '../lib/i18n';
import { isMac } from '../lib/platform';
import { Pill, type Tone } from '../steps';

export const TABS = ['status', 'accounts', 'update', 'backup', 'share', 'env'] as const;
export type Tab = (typeof TABS)[number];

const ICONS: Record<Tab, LucideIcon> = {
  status: ActivityIcon,
  env: KeyRoundIcon,
  accounts: UsersIcon,
  update: RefreshCwIcon,
  backup: ArchiveIcon,
  share: GlobeIcon,
};

/** A tab of the sidebar: what it is called and its icon. */
export interface NavItem<T extends string> {
  id: T;
  name: string;
  icon: LucideIcon;
}

/** A titled group of tabs. One that `folds` starts folded: its tabs show once opened, or while one is the page. */
export interface NavGroup<T extends string> {
  key: string;
  label: string;
  tabs: NavItem<T>[];
  folds?: true;
}

/** A line at the sidebar's foot: what it is, and its value. */
export type SidebarFact = { label: string; value: string };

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

/**
 * The server's tabs in their groups, in the order of `TABS`, so the arrows walk them as shown. The
 * advanced group starts folded.
 */
const SERVER_GROUPS: { label: 'server' | 'maintenance' | 'remote' | 'advanced'; tabs: Tab[]; folds?: true }[] = [
  { label: 'server', tabs: ['status', 'accounts'] },
  { label: 'maintenance', tabs: ['update', 'backup'] },
  { label: 'remote', tabs: ['share'] },
  { label: 'advanced', tabs: ['env'], folds: true },
];

/** The server window's groups in the window's words. */
export function serverGroups(s: Strings): NavGroup<Tab>[] {
  return SERVER_GROUPS.map((g) => ({
    key: g.label,
    label: s.control.navGroups[g.label],
    folds: g.folds,
    tabs: g.tabs.map((id) => ({ id, name: s.control.nav[id], icon: ICONS[id] })),
  }));
}

/**
 * The control center's left column: a panel inset from the window's edge with the app's name and the
 * server's state, the tabs in their groups, and the language, the version and one fact at its foot. On macOS
 * the strip above the panel holds the window's traffic lights and moves the window. Up and down
 * arrows move between the tabs.
 */
export function Sidebar<T extends string>(props: {
  /** The tabs in their groups; without them, the server window's. */
  groups?: NavGroup<T>[];
  tab: T;
  onTab: (tab: T) => void;
  status: ReactNode;
  badges: Partial<Record<T, NavBadge>>;
  version: string;
  language: LangPref;
  onLanguage: (language: LangPref) => Promise<void>;
  fact: SidebarFact | null;
}) {
  const strings = useStrings();
  const s = strings.control;
  const groups = props.groups ?? (serverGroups(strings) as NavGroup<string>[] as NavGroup<T>[]);
  const items = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const mac = isMac();
  const languageId = useId();
  const [changing, setChanging] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const groupId = useId();
  const shows = (group: NavGroup<T>) => !group.folds || unfolded || group.tabs.some((t) => t.id === props.tab);
  const shown = groups.filter(shows).flatMap((g) => g.tabs.map((t) => t.id));

  const chooseLanguage = async (language: LangPref) => {
    if (language === props.language) return;
    setChanging(true);
    try {
      await props.onLanguage(language);
    } finally {
      setChanging(false);
    }
  };

  const onKey = (e: KeyboardEvent, at: T) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = shown[(shown.indexOf(at) + step + shown.length) % shown.length]!;
    props.onTab(next);
    items.current[next]?.focus();
  };

  const item = ({ id: tab, name, icon: Icon }: NavItem<T>) => {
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
        <span className="min-w-0 flex-1 truncate">{name}</span>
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
        {groups.map((group) => (
          <Fragment key={group.key}>
            {group.folds ? (
              <button
                type="button"
                aria-expanded={shows(group)}
                aria-controls={`${groupId}-${group.key}`}
                onClick={() => setUnfolded((open) => !open)}
                className="flex items-center gap-1 rounded-md px-2.5 pt-3.5 pb-1.5 text-left text-xs text-subtle outline-none hover:text-foreground focus-visible:focus-mark-inset"
              >
                {group.label}
                <ChevronDownIcon className={cn('size-3 transition-transform duration-200 ease-(--ease)', shows(group) && 'rotate-180')} aria-hidden />
              </button>
            ) : (
              <p role="presentation" className="px-2.5 pt-3.5 pb-1.5 text-xs text-subtle">
                {group.label}
              </p>
            )}
            <div id={`${groupId}-${group.key}`} className="contents">
              {shows(group) && group.tabs.map(item)}
            </div>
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
                {/* The foot sits at the window's bottom: opening over the trigger would squeeze the list into a scroll. */}
                <SelectContent side="top" alignItemWithTrigger={false}>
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
          {props.fact && (
            <div className="flex justify-between gap-2">
              <dt>{props.fact.label}</dt>
              <dd className="tabular-nums">{props.fact.value}</dd>
            </div>
          )}
        </dl>
      </nav>
    </div>
  );
}
