import {
  AGENT_JOB_SORT_FIELDS,
  AGENT_SORT_FIELDS,
  AgentStatus,
  AUDIT_SCOPES,
  AUDIT_SORT_FIELDS,
  AuditAction,
  CHANNELS,
  GROUP_CANDIDATE_STATES,
  INVITATION_SORT_FIELDS,
  ITEM_MATCHES,
  ITEM_SORT_FIELDS,
  JOB_KINDS,
  JOB_STATES,
  LEAD_STATUSES,
  LLM_PROVIDER_KINDS,
  LLM_PROVIDER_SORT_FIELDS,
  MEMBER_SORT_FIELDS,
  OUTREACH_BUDGET_SORT_FIELDS,
  OUTREACH_POST_STATES,
  OUTREACH_SORT_FIELDS,
  POOL_FEED_SORT_FIELDS,
  SearchText,
  SYSTEM_AUDIT_SORT_FIELDS,
  SYSTEM_GROUP_CANDIDATE_SORT_FIELDS,
  SYSTEM_INDUSTRY_SORT_FIELDS,
  SYSTEM_INDUSTRY_SOURCE_SORT_FIELDS,
  SYSTEM_USER_SORT_FIELDS,
  SYSTEM_WORKSPACE_SORT_FIELDS,
  IndustryStatus,
  WORKSPACE_STATES,
  SOCIAL_ACCOUNT_SORT_FIELDS,
  SOCIAL_PLATFORMS,
  WRITE_PLATFORMS,
  SOURCE_SORT_FIELDS,
  TOPIC_KEYS,
  WORKSPACE_ROLES,
} from '@gomfeed/contracts';
import { createParser, parseAsBoolean, parseAsString, parseAsStringLiteral, throttle } from 'nuqs/server';
import { z } from 'zod';

import { createDataTableConfig } from './data-table-config';
import type { HubTable } from './data-table-hub-query';
import { LEAD_STAGES } from './lead-stage';

// URL state shared by the screens. Imported from nuqs/server so server pages can load the same
// parsers. A value the parser does not know reads as the default (or null), never as an error.
// Values equal to their default are left out of the URL.

/** Free-text search: typing replaces the history entry, and the URL catches up at most every 300ms. */
export const searchParser = parseAsString
  .withDefault('')
  .withOptions({ shallow: true, history: 'replace', limitUrlUpdates: throttle(300), clearOnDefault: true });

// Absent means every channel or topic.
export const channelParser = parseAsStringLiteral(CHANNELS);
export const topicParser = parseAsStringLiteral(TOPIC_KEYS);
/** `industry`: only the posts that may be clients of the workspace's industry. */
export const matchParser = parseAsStringLiteral(ITEM_MATCHES);

export const stageParser = parseAsStringLiteral(LEAD_STAGES).withDefault('all').withOptions({ clearOnDefault: true });

/** The URL keeps the preset; the cut-off is computed when the list is read, so a reload stays meaningful. */
export const SINCE_PRESETS = ['24h', '7d', '30d', 'all'] as const;
export type SincePreset = (typeof SINCE_PRESETS)[number];
const SINCE_MS = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 } as const;
export const sinceParser = parseAsStringLiteral(SINCE_PRESETS).withDefault('all').withOptions({ clearOnDefault: true });

/** The oldest time a preset still shows, or null for every item. */
export function sinceCutoff(preset: SincePreset, now: number): Date | null {
  return preset === 'all' ? null : new Date(now - SINCE_MS[preset]);
}

export const ENABLED_FILTERS = ['any', 'on', 'off'] as const;
export const enabledParser = parseAsStringLiteral(ENABLED_FILTERS).withDefault('any').withOptions({ clearOnDefault: true });

/** Opens an add sheet (a source, an account) as a history entry, so Back closes it. */
export const newSheetParser = parseAsBoolean.withDefault(false).withOptions({ clearOnDefault: true, history: 'push' });

/** How the add-source sheet starts reading: `account` picks a kind read with an account. */
export const viaParser = parseAsStringLiteral(['account'] as const).withOptions({ history: 'push' });

const rowId = z.uuid();

/**
 * The selected row: each selection is a history entry, so Back closes the detail panel. Only a
 * uuid is kept, lowercased as the hub writes ids, since the value becomes part of a hub path.
 */
export const selectedParser = createParser({
  parse: (value) => (rowId.safeParse(value).success ? value.toLowerCase() : null),
  serialize: (value: string) => value,
}).withOptions({ history: 'push' });

/** A row id kept as a filter: no history entry of its own, like the other filters. */
export const idFilterParser = createParser({
  parse: (value) => (rowId.safeParse(value).success ? value.toLowerCase() : null),
  serialize: (value: string) => value,
});

export const sourcesSearchParams = {
  q: searchParser,
  enabled: enabledParser,
  new: newSheetParser,
  /** The add sheet opens on a kind read with an account, that way chosen. */
  via: viaParser,
  /** The source whose edit sheet is open. */
  edit: selectedParser,
};

export const itemsSearchParams = {
  q: searchParser,
  channel: channelParser,
  topic: topicParser,
  match: matchParser,
  since: sinceParser,
  /** The source that read the items, from its row on Sources. */
  source: idFilterParser,
  item: selectedParser,
};

/** A lead status, as the hub filters by it; absent means every status. */
export const leadStatusParser = parseAsStringLiteral(LEAD_STATUSES);

/** `me`, `none` (the shared pool) or a member id, lowercased as the hub writes ids. */
export const assigneeParser = createParser({
  parse: (value) => (value === 'me' || value === 'none' ? value : rowId.safeParse(value).success ? value.toLowerCase() : null),
  serialize: (value: string) => value,
});

/** The lowest score shown, in [0, 1]; anything else reads as no minimum. */
export const minScoreParser = createParser({
  parse: (value) => {
    const n = value.trim() === '' ? Number.NaN : Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
  },
  serialize: (value: number) => String(value),
});

export const leadsSearchParams = {
  status: leadStatusParser,
  assignee: assigneeParser,
  minScore: minScoreParser,
  channel: channelParser,
  since: sinceParser,
  lead: selectedParser,
};

export const accountsSearchParams = {
  /** Opens the add-account sheet. */
  new: newSheetParser,
  /** The account whose edit sheet is open. */
  account: selectedParser,
};

export const repliesSearchParams = {
  /** Only the replies nobody marked seen. */
  unseen: parseAsBoolean.withDefault(false).withOptions({ clearOnDefault: true }),
};

const isRowId = (value: string) => rowId.safeParse(value).success;
const isAuditAction = (value: string) => AuditAction.safeParse(value).success;
const isSearchText = (value: string) => SearchText.safeParse(value).success;

// The server tables. Page, page size, sort and the column filters belong to the data-table hook and
// keep the keys the screens had (`channel`, `state`, …), so old links still filter; the screen's own
// keys (`extras`) are written through `useTableExtraFilters`. `map` is the hub endpoint's contract.

/** Items, newest first; a link's `match`, `since`, `source` and `q` are the screen's own filters. */
export const ITEMS_TABLE = {
  config: createDataTableConfig({
    columns: {
      postedAt: {},
      channel: { variant: 'select', enableSorting: false },
      topic: { variant: 'select', enableSorting: false },
    },
  }),
  extras: { q: searchParser, match: matchParser, since: sinceParser, source: idFilterParser },
  map: {
    sortFields: ITEM_SORT_FIELDS,
    defaultSort: { field: 'firstSeenAt', dir: 'desc' },
    filters: { channel: { kind: 'csv', values: CHANNELS }, topic: { kind: 'csv', values: TOPIC_KEYS } },
    extras: {
      q: { values: isSearchText },
      match: { values: ITEM_MATCHES },
      // `all` is no cut-off; a preset becomes an instant when the page is read.
      since: { values: SINCE_PRESETS.filter((preset) => preset !== 'all') },
      source: { values: isRowId, param: 'sourceId' },
    },
  },
} satisfies HubTable;

/** The audit trail, newest first, by action and by day. */
export const AUDIT_TABLE = {
  config: createDataTableConfig({
    columns: {
      at: { variant: 'date' },
      action: { variant: 'select', enableSorting: false },
    },
  }),
  extras: {},
  map: {
    sortFields: AUDIT_SORT_FIELDS,
    defaultSort: { field: 'at', dir: 'desc' },
    filters: { action: { kind: 'csv', values: isAuditAction }, at: { kind: 'dateRange', from: 'from', to: 'to' } },
  },
} satisfies HubTable;

/** The posting history; the only table of its URL, so its keys have no prefix. */
export const OUTREACH_HISTORY_TABLE = {
  config: createDataTableConfig({
    columns: {
      notBefore: {},
      finishedAt: {},
      state: { variant: 'select', enableSorting: false },
      accountId: { variant: 'select', enableSorting: false },
    },
  }),
  extras: {},
  map: {
    sortFields: OUTREACH_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'desc' },
    filters: { state: { kind: 'csv', values: OUTREACH_POST_STATES }, accountId: { kind: 'one', values: isRowId } },
  },
} satisfies HubTable;

/** Agent jobs; the agents table shares the URL, so this one's keys read `jobs.page`, `jobs.state`, … */
export const AGENT_JOBS_TABLE = {
  config: createDataTableConfig({
    id: 'jobs',
    columns: {
      createdAt: {},
      finishedAt: {},
      state: { variant: 'select', enableSorting: false },
      kind: { variant: 'select', enableSorting: false },
      agentId: { variant: 'select', enableSorting: false },
    },
  }),
  extras: {},
  map: {
    sortFields: AGENT_JOB_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'desc' },
    filters: {
      state: { kind: 'csv', values: JOB_STATES },
      kind: { kind: 'csv', values: Object.keys(JOB_KINDS) },
      agentId: { kind: 'one', values: isRowId },
    },
  },
} satisfies HubTable;

/** A yes/no filter: a select of one value, sent as the hub's `true`/`false`. */
export const BOOLEAN_FILTER_VALUES = ['true', 'false'] as const;
const booleanFilter = { kind: 'one', values: BOOLEAN_FILTER_VALUES } as const;

/** Social accounts, by platform then handle unless sorted; `q` searches the handle. */
export const ACCOUNTS_TABLE = {
  config: createDataTableConfig({
    columns: {
      platform: { variant: 'select' },
      handle: {},
      health: { variant: 'select', enableSorting: false },
      assigned: { variant: 'select', enableSorting: false },
    },
  }),
  extras: { q: searchParser },
  map: {
    sortFields: SOCIAL_ACCOUNT_SORT_FIELDS,
    filters: {
      platform: { kind: 'csv', values: SOCIAL_PLATFORMS },
      health: { kind: 'csv', values: ['ready', 'locked'] },
      assigned: booleanFilter,
    },
    extras: { q: { values: isSearchText } },
  },
} satisfies HubTable;

/** Sources, by channel then creation unless sorted; `q` and `enabled` keep the keys old links carry. */
export const SOURCES_TABLE = {
  config: createDataTableConfig({
    columns: {
      channel: { variant: 'select', enableSorting: false },
      name: {},
      everyMinutes: {},
      itemCount: {},
      nextRunAt: {},
    },
  }),
  extras: { q: searchParser, enabled: enabledParser },
  map: {
    sortFields: SOURCE_SORT_FIELDS,
    filters: { channel: { kind: 'csv', values: CHANNELS } },
    extras: {
      q: { values: isSearchText },
      // The URL says `on`/`off` (`any` is no filter); the hub reads a boolean.
      enabled: { values: ['on', 'off'], encode: (value) => String(value === 'on') },
    },
  },
} satisfies HubTable;

/** Agents, newest first unless sorted; the jobs table shares the URL under `jobs.`. */
export const AGENTS_TABLE = {
  config: createDataTableConfig({
    columns: {
      hostname: {},
      status: { variant: 'select', enableSorting: false },
      writes: { variant: 'select', enableSorting: false },
      lastSeenAt: {},
      createdAt: {},
    },
  }),
  extras: {},
  map: {
    sortFields: AGENT_SORT_FIELDS,
    filters: { status: { kind: 'csv', values: AgentStatus.options }, writes: booleanFilter },
  },
} satisfies HubTable;

/** LLM providers, oldest first unless sorted. */
export const LLM_PROVIDERS_TABLE = {
  config: createDataTableConfig({
    columns: {
      name: {},
      kind: { variant: 'select', enableSorting: false },
      createdAt: {},
    },
  }),
  extras: {},
  map: {
    sortFields: LLM_PROVIDER_SORT_FIELDS,
    filters: { kind: { kind: 'csv', values: LLM_PROVIDER_KINDS } },
  },
} satisfies HubTable;

/** Posting budgets; the history table owns the unprefixed keys, so these read `budgets.page`, … */
export const OUTREACH_BUDGETS_TABLE = {
  config: createDataTableConfig({
    id: 'budgets',
    columns: {
      handle: {},
      platform: { variant: 'select', enableSorting: false },
      usedToday: {},
      nextSlotAt: {},
    },
  }),
  extras: {},
  map: {
    sortFields: OUTREACH_BUDGET_SORT_FIELDS,
    filters: { platform: { kind: 'csv', values: WRITE_PLATFORMS } },
  },
} satisfies HubTable;

/** Members, oldest first; `q` searches name and email. */
export const MEMBERS_TABLE = {
  config: createDataTableConfig({
    columns: {
      name: {},
      role: { variant: 'select', enableSorting: false },
      createdAt: {},
    },
  }),
  extras: { q: searchParser },
  map: {
    sortFields: MEMBER_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'asc' },
    filters: { role: { kind: 'csv', values: WORKSPACE_ROLES } },
    extras: { q: { values: isSearchText } },
  },
} satisfies HubTable;

/** Pending invitations, soonest to expire first; they share the members URL under `invitations.`. */
export const INVITATIONS_TABLE = {
  config: createDataTableConfig({
    id: 'invitations',
    columns: {
      expiresAt: {},
      role: { variant: 'select', enableSorting: false },
    },
  }),
  extras: {},
  map: {
    sortFields: INVITATION_SORT_FIELDS,
    defaultSort: { field: 'expiresAt', dir: 'asc' },
    filters: { role: { kind: 'csv', values: WORKSPACE_ROLES } },
  },
} satisfies HubTable;

// The back office's tables. Each hub list takes one value per filter, so every select is `one`.

/** Every workspace, newest first unless sorted; `q` searches the name and the slug. */
export const SYSTEM_WORKSPACES_TABLE = {
  config: createDataTableConfig({
    columns: {
      name: {},
      state: { variant: 'select', enableSorting: false },
      industryId: { variant: 'select', enableSorting: false },
      createdAt: {},
    },
  }),
  extras: { q: searchParser },
  map: {
    sortFields: SYSTEM_WORKSPACE_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'desc' },
    filters: {
      state: { kind: 'one', values: WORKSPACE_STATES },
      industryId: { kind: 'one', values: isRowId },
    },
    extras: { q: { values: isSearchText } },
  },
} satisfies HubTable;

/** Every account, oldest first unless sorted; `q` searches the email and the name. */
export const SYSTEM_USERS_TABLE = {
  config: createDataTableConfig({
    columns: {
      email: {},
      createdAt: {},
    },
  }),
  extras: { q: searchParser },
  map: {
    sortFields: SYSTEM_USER_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'asc' },
    extras: { q: { values: isSearchText } },
  },
} satisfies HubTable;

/** The industry catalog, newest first unless sorted; `q` searches both names. */
export const SYSTEM_INDUSTRIES_TABLE = {
  config: createDataTableConfig({
    columns: {
      nameVi: {},
      status: { variant: 'select', enableSorting: false },
      createdAt: {},
    },
  }),
  extras: { q: searchParser },
  map: {
    sortFields: SYSTEM_INDUSTRY_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'desc' },
    filters: { status: { kind: 'one', values: IndustryStatus.options } },
    extras: { q: { values: isSearchText } },
  },
} satisfies HubTable;

/** An industry's catalog sources, oldest first unless sorted. */
export const SYSTEM_INDUSTRY_SOURCES_TABLE = {
  config: createDataTableConfig({
    columns: {
      channel: { variant: 'select' },
      enabled: { variant: 'select', enableSorting: false },
      createdAt: {},
    },
  }),
  extras: {},
  map: {
    sortFields: SYSTEM_INDUSTRY_SOURCE_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'asc' },
    filters: { channel: { kind: 'one', values: CHANNELS }, enabled: booleanFilter },
  },
} satisfies HubTable;

/** The shared pool's feeds, next to run first unless sorted. */
export const POOL_FEEDS_TABLE = {
  config: createDataTableConfig({
    columns: {
      industryId: { variant: 'select', enableSorting: false },
      postCount: {},
      nextRunAt: {},
    },
  }),
  extras: {},
  map: {
    sortFields: POOL_FEED_SORT_FIELDS,
    defaultSort: { field: 'nextRunAt', dir: 'asc' },
    filters: { industryId: { kind: 'one', values: isRowId } },
  },
} satisfies HubTable;

/** The groups the group finder found, newest first; filtered by industry and state. */
export const GROUP_CANDIDATES_TABLE = {
  config: createDataTableConfig({
    columns: {
      industryId: { variant: 'select', enableSorting: false },
      state: { variant: 'select', enableSorting: false },
      createdAt: {},
    },
  }),
  extras: {},
  map: {
    sortFields: SYSTEM_GROUP_CANDIDATE_SORT_FIELDS,
    defaultSort: { field: 'createdAt', dir: 'desc' },
    filters: { industryId: { kind: 'one', values: isRowId }, state: { kind: 'one', values: GROUP_CANDIDATE_STATES } },
  },
} satisfies HubTable;

export const AUDIT_ACTOR_TYPES = ['user', 'system', 'agent'] as const;

/** The audit trail across workspaces, newest first; `workspace` narrows it to one workspace. */
export const SYSTEM_AUDIT_TABLE = {
  config: createDataTableConfig({
    columns: {
      at: { variant: 'date' },
      scope: { variant: 'select', enableSorting: false },
      actorType: { variant: 'select', enableSorting: false },
      action: { variant: 'select', enableSorting: false },
    },
  }),
  extras: { workspace: idFilterParser },
  map: {
    sortFields: SYSTEM_AUDIT_SORT_FIELDS,
    defaultSort: { field: 'at', dir: 'desc' },
    filters: {
      at: { kind: 'dateRange', from: 'from', to: 'to' },
      scope: { kind: 'one', values: AUDIT_SCOPES },
      actorType: { kind: 'one', values: AUDIT_ACTOR_TYPES },
      action: { kind: 'csv', values: isAuditAction },
    },
    extras: { workspace: { values: isRowId, param: 'workspaceId' } },
  },
} satisfies HubTable;
