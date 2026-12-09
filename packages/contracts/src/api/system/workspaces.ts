import { z } from 'zod';
import { AgentId, IndustryId, UserId, WorkspaceId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { IndustryStatus } from '../industries.ts';
import { pageOf, pageQuery, SearchText } from '../paging.ts';
import { SourceParams } from '../sources.ts';

export const SYSTEM_WORKSPACE_SORT_FIELDS = ['createdAt', 'name'] as const;

/** `active`: not deleted; `deleted`: in its retention period, restorable until `purgeAfter`. */
export const WORKSPACE_STATES = ['active', 'deleted'] as const;
export const WorkspaceState = z.enum(WORKSPACE_STATES);
export type WorkspaceState = z.infer<typeof WorkspaceState>;

/**
 * Query of `GET /api/system/workspaces`: every workspace, newest first by default. `q` matches the
 * name or the slug.
 */
export const SystemWorkspaceQuery = pageQuery(SYSTEM_WORKSPACE_SORT_FIELDS, { field: 'createdAt', dir: 'desc' }).extend({
  q: SearchText.optional(),
  state: WorkspaceState.optional(),
  industryId: IndustryId.optional(),
});
export type SystemWorkspaceQuery = z.infer<typeof SystemWorkspaceQuery>;

export const SystemWorkspace = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  slug: z.string(),
  createdAt: Timestamp,
  industry: z.strictObject({ id: IndustryId, nameVi: z.string(), nameEn: z.string() }).nullable(),
  memberCount: z.number().int().min(0),
  /** Set while the workspace is deleted and still restorable. */
  deletedAt: Timestamp.nullable(),
  purgeAfter: Timestamp.nullable(),
});
export type SystemWorkspace = z.infer<typeof SystemWorkspace>;

export const SystemWorkspacePage = pageOf(SystemWorkspace);
export type SystemWorkspacePage = z.infer<typeof SystemWorkspacePage>;

const Count = z.number().int().min(0);

/** The most failing sources one workspace's health lists, most failures first. */
export const HEALTH_FAILING_SOURCES = 20;

/**
 * How a workspace runs: its sources (the failing ones with their parameters and latest error), its
 * agents, its social accounts with their locks, and what it collected over the last 7 days.
 */
export const SystemWorkspaceHealth = z.strictObject({
  sources: z.strictObject({
    total: Count,
    enabled: Count,
    /** Enabled sources whose latest reads failed. */
    failing: Count,
    /** When the latest read of any source started; null before the first. */
    lastReadAt: Timestamp.nullable(),
    failingList: z
      .array(
        z.strictObject({
          id: z.uuid(),
          channel: z.string(),
          action: z.string(),
          params: SourceParams,
          label: z.string().nullable(),
          /** Reads in a row that failed. */
          failCount: Count,
          emptyCount: Count,
          nextRunAt: Timestamp.nullable(),
          /** Error code of the latest finished read. */
          lastErrorCode: z.string().nullable(),
        }),
      )
      .max(HEALTH_FAILING_SOURCES),
  }),
  /** The workspace's subscription to its industry's pool: what the system reads for it. */
  pool: z.strictObject({
    subscribed: z.boolean(),
    /** When the pool last delivered a post; null before the first. */
    lastDeliveredAt: Timestamp.nullable(),
    /** Catalog feeds the workspace switched off. */
    optOuts: Count,
  }),
  /** Agents not revoked, offline first. */
  agents: z.array(
    z.strictObject({
      id: AgentId,
      hostname: z.string(),
      os: z.string(),
      version: z.string(),
      online: z.boolean(),
      lastSeenAt: Timestamp.nullable(),
      /** Posting turned on by the machine's owner. */
      writes: z.boolean(),
      runningJobs: Count,
    }),
  ),
  accounts: z.array(
    z.strictObject({
      id: z.uuid(),
      platform: z.string(),
      handle: z.string(),
      label: z.string().nullable(),
      /** Hostname of the agent the account is assigned to; null when unassigned. */
      agentHostname: z.string().nullable(),
      /** Set while a checkpoint lock holds the account. */
      lockedUntil: Timestamp.nullable(),
      strikes: Count,
      lastErrorCode: z.string().nullable(),
      lastErrorAt: Timestamp.nullable(),
      /** Reads today in the workspace's time zone. */
      runsToday: Count,
      dailyRunCap: Count,
    }),
  ),
  last7Days: z.strictObject({
    newItems: Count,
    leads: Count,
    /** Leads scored at least `SIGNAL_HOT_SCORE`. */
    hotLeads: Count,
    /** Latest post or lead of the workspace, of any age. */
    lastItemAt: Timestamp.nullable(),
    lastLeadAt: Timestamp.nullable(),
  }),
});
export type SystemWorkspaceHealth = z.infer<typeof SystemWorkspaceHealth>;

/**
 * `GET /api/system/workspaces/:id`: the row, this month's model calls on the hub's provider (for
 * cost; nothing stops at any count), the industry, the owners and how it runs (`health`). Each
 * request is audited as `workspace.viewed`.
 */
export const SystemWorkspaceDetail = SystemWorkspace.extend({
  usage: z.strictObject({
    classify: Count,
    lead: Count,
    /** Start of this month in the workspace's time zone. */
    countedFrom: Timestamp,
    resetsAt: Timestamp,
  }),
  industry: z.strictObject({ id: IndustryId, nameVi: z.string(), nameEn: z.string(), status: IndustryStatus }).nullable(),
  timezone: z.string(),
  owners: z.array(z.strictObject({ id: UserId, name: z.string(), email: z.string() })),
  health: SystemWorkspaceHealth,
});
export type SystemWorkspaceDetail = z.infer<typeof SystemWorkspaceDetail>;
