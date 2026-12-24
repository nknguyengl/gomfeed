import type { Permission, WorkspaceId } from '@gomfeed/contracts';
import {
  BotIcon,
  CircleHelpIcon,
  CpuIcon,
  HomeIcon,
  InboxIcon,
  KeyRoundIcon,
  Link2Icon,
  type LucideIcon,
  MessageSquareIcon,
  PlugIcon,
  RssIcon,
  ScrollTextIcon,
  SendIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  TargetIcon,
  UserIcon,
  UsersIcon,
} from 'lucide-react';

export type NavKey =
  | 'dashboard'
  | 'sources'
  | 'items'
  | 'leads'
  | 'outreach'
  | 'unknownPosts'
  | 'replies'
  | 'agents'
  | 'accounts'
  | 'members'
  | 'workspace'
  | 'leadSettings'
  | 'outreachSettings'
  | 'llm'
  | 'integrations'
  | 'apiKeys'
  | 'myLinks'
  | 'audit';

export type NavGroupKey = 'collect' | 'leads' | 'operations' | 'settings';

/** A message key under `nav.shortcuts`. */
export type NavShortcutKey = 'addSource' | 'enabledOn' | 'enabledOff' | 'day' | 'week' | 'month' | 'review' | 'pending' | 'posted';

/** A filtered view of a screen, offered from the menu on its sidebar row. */
export interface NavShortcut {
  key: NavShortcutKey;
  /** The search string the screen reads, without the `?`. */
  query: string;
  /** The permission the view needs beyond the screen's own. */
  gate?: Permission;
}

/** A count the sidebar shows beside an entry, read from the same lists as the screens. */
export type NavCountKey = 'failingSources' | 'pendingLeads' | 'unseenReplies';

export interface NavItem {
  /** The message key under `nav` and the item's identity. */
  key: NavKey;
  icon: LucideIcon;
  /** The path below `/w/<ws>`: `''` is the dashboard. */
  segment: string;
  /**
   * What the member needs for the entry to show. Without one every member sees it: the hub
   * answers a role it does not grant with 403, and the page says so.
   */
  gate?: Permission;
  shortcuts?: readonly NavShortcut[];
  count?: NavCountKey;
  /** The hub feature the entry needs: without it the page does not exist, whatever the role. */
  feature?: keyof HubFeatures;
}

/** What this hub offers, from `/api/me`. */
export interface HubFeatures {
  workspaceLlm: boolean;
}

export interface NavGroup {
  /**
   * The message key under `nav.groups`; the first group has no heading. The settings group is the
   * settings pages' own menu: the sidebar shows it as one entry into those pages.
   */
  key?: NavGroupKey;
  items: readonly NavItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  { items: [{ key: 'dashboard', icon: HomeIcon, segment: '' }] },
  {
    key: 'collect',
    items: [
      {
        key: 'sources',
        icon: RssIcon,
        segment: 'sources',
        count: 'failingSources',
        shortcuts: [
          { key: 'addSource', query: 'new=true', gate: 'source:manage' },
          { key: 'enabledOn', query: 'enabled=on' },
          { key: 'enabledOff', query: 'enabled=off' },
        ],
      },
      {
        key: 'items',
        icon: InboxIcon,
        segment: 'items',
        shortcuts: [
          { key: 'day', query: 'since=24h' },
          { key: 'week', query: 'since=7d' },
          { key: 'month', query: 'since=30d' },
        ],
      },
    ],
  },
  {
    key: 'leads',
    items: [
      {
        key: 'leads',
        icon: TargetIcon,
        segment: 'leads',
        gate: 'lead:read',
        count: 'pendingLeads',
        shortcuts: [
          { key: 'review', query: 'status=drafted' },
          { key: 'pending', query: 'status=pending_approval' },
          { key: 'posted', query: 'status=posted' },
        ],
      },
      { key: 'outreach', icon: SendIcon, segment: 'outreach', gate: 'lead:read' },
      { key: 'unknownPosts', icon: CircleHelpIcon, segment: 'outreach/unknown', gate: 'lead:read' },
      { key: 'replies', icon: MessageSquareIcon, segment: 'replies', gate: 'lead:read', count: 'unseenReplies' },
    ],
  },
  {
    key: 'operations',
    items: [
      { key: 'agents', icon: BotIcon, segment: 'agents' },
      { key: 'accounts', icon: UserIcon, segment: 'accounts' },
      { key: 'audit', icon: ScrollTextIcon, segment: 'audit', gate: 'audit:read' },
    ],
  },
  {
    key: 'settings',
    items: [
      { key: 'members', icon: UsersIcon, segment: 'settings/members' },
      { key: 'workspace', icon: SettingsIcon, segment: 'settings/workspace' },
      { key: 'leadSettings', icon: SlidersHorizontalIcon, segment: 'settings/topics', gate: 'lead:read' },
      { key: 'outreachSettings', icon: SlidersHorizontalIcon, segment: 'settings/outreach', gate: 'lead:read' },
      { key: 'llm', icon: CpuIcon, segment: 'settings/llm', gate: 'llm:manage', feature: 'workspaceLlm' },
      { key: 'integrations', icon: PlugIcon, segment: 'settings/integrations', gate: 'secret:manage' },
      { key: 'apiKeys', icon: KeyRoundIcon, segment: 'settings/api-keys' },
      { key: 'myLinks', icon: Link2Icon, segment: 'profile/links' },
    ],
  },
];

/** The groups with only the entries `allowed` grants and the hub offers; a group left empty goes too. */
export function visibleNavGroups(allowed: (permission: Permission) => boolean, features: HubFeatures): NavGroup[] {
  const shown = (item: NavItem) => (!item.gate || allowed(item.gate)) && (!item.feature || features[item.feature]);
  return NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter(shown) })).filter((group) => group.items.length > 0);
}

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

export function navHref(ws: WorkspaceId | string, segment: string): string {
  return segment ? `/w/${ws}/${segment}` : `/w/${ws}`;
}

/**
 * The item a path belongs to: the dashboard only on its own path, every other screen also on the
 * paths below it (a lead's detail keeps Leads active). The longest match wins, so the unknown posts
 * below Outreach mark only their own entry.
 */
export function activeNavItem(pathname: string, ws: WorkspaceId | string): NavItem | undefined {
  const path = pathname.replace(/\/+$/, '');
  let found: NavItem | undefined;
  for (const item of NAV_ITEMS) {
    const href = navHref(ws, item.segment);
    const matches = item.segment === '' ? path === href : path === href || path.startsWith(`${href}/`);
    if (matches && (!found || item.segment.length > found.segment.length)) found = item;
  }
  return found;
}

/** The entry for a key. Server components pass the key, since an icon component cannot cross to the client. */
export function navItem(key: NavKey): NavItem {
  const item = NAV_ITEMS.find((entry) => entry.key === key);
  if (!item) throw new Error(`Unknown nav item: ${key}`);
  return item;
}
