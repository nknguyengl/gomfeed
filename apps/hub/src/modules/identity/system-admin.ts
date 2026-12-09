import { IndustryId, IndustryProfile, type IndustryProfileUpdate, type IndustryStatus, type SourceParams, TIKTOK_SEARCH_SOURCES_MAX, WorkspaceId, YOUTUBE_SEARCH_SOURCES_MAX } from '@gomfeed/contracts';
import { and, asc, desc, eq, exists, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type pg from 'pg';
import { recordAudit } from '../../platform/audit.ts';
import { canonicalJson } from '../../platform/canonical-json.ts';
import { secrets as secretsTable } from '../../platform/db/platform-schema.ts';
import { createPool } from '../../platform/db/pool.ts';
import { createSystemDb, SYSTEM_POOL_MAX, type SystemDb } from '../../platform/db/with-system.ts';
import type { Logger } from '../../platform/logger.ts';
import type { Tx } from '../../platform/db/with-tenant.ts';
import { SecretDecryptError, type Secrets } from '../../platform/secrets.ts';
import { checkSystemSource, industrySources, poolFeeds, poolItemFeeds } from '../collect/system.ts';
import { GROUP_REVIEW_DAYS } from '../discovery/system.ts';
import { industries, industryNameKey, leadSettings } from '../leads/system.ts';
import { member, organization, user } from './auth-schema.ts';
import { purgeAfter, purgeCutoff } from './domain/workspace-retention.ts';

/**
 * What a system admin error means to a caller that is not the CLI: the web back office maps it to
 * an HTTP status (`not_found`: 404).
 */
export type SystemErrorKind = 'not_found' | 'conflict' | 'invalid';

export class WorkspaceNotFoundError extends Error {
  readonly kind: SystemErrorKind = 'not_found';
  constructor(ref: string) {
    super(`workspace not found: ${ref}`);
    this.name = 'WorkspaceNotFoundError';
  }
}

/** Restore asked for a workspace that is not deleted, or whose retention period is over. */
export class WorkspaceNotRestorableError extends Error {
  readonly kind: SystemErrorKind = 'conflict';
  constructor(ref: string, why: 'not deleted' | 'retention period over') {
    super(`workspace ${ref} cannot be restored: ${why}`);
    this.name = 'WorkspaceNotRestorableError';
  }
}

/** A workspace in its retention period, as the operator sees it. */
export interface DeletedWorkspace {
  id: string;
  name: string;
  slug: string;
  deletedAt: Date;
  /** When the daily purge removes it; restorable until then. */
  purgeAfter: Date;
  deletedBy: string | null;
}

export interface RestoreWorkspaceInput {
  /** Workspace id (uuid) or slug. */
  workspace: string;
  reason: string;
  actor: string;
}

export interface SecretCheck {
  readable: number;
  /** Error messages of `SecretDecryptError`, which never contain a secret value. */
  failures: { workspaceId: string; name: string; error: string }[];
}

/** One catalog row as the operator sees it. */
export interface IndustryListing {
  id: string;
  nameEn: string;
  nameVi: string;
  status: IndustryStatus;
  createdByWorkspaceId: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
  reviewedBy: string | null;
  /** Workspaces (not deleted) on it; the group finder searches an approved industry only when some are or it is priority. */
  workspaces: number;
  /** Kept warm before any workspace picks it: group discovery searches it and the pool reads its catalog. */
  priority: boolean;
}

/** One catalog row with the profile every workspace that picks it sends to the model. */
/** How well the hub reads an industry: its enabled catalog sources and what the pool got from them in 7 days. */
export interface IndustryCoverage {
  /** Enabled sources by `channel.action`. */
  sources: Record<string, number>;
  /** Enabled Facebook groups. */
  groups: number;
  posts7d: number;
  /** Posts first seen in 7 days the pool labelled for it, and those it found buyers. */
  labelled7d: number;
  buyers7d: number;
  lastSearchedAt: Date | null;
}

type CoverageRow = {
  industry_id: string;
  sources: Record<string, number>;
  groups: number;
  posts: number;
  labelled: number;
  buyers: number;
  last_searched_at: string | Date | null;
};

export interface IndustryDetail extends IndustryListing {
  leadDefinition: string;
  scoreCriteria: unknown;
  defaultKeywords: string[];
  defaultExcludeKeywords: string[];
  defaultServiceProfile: unknown;
}

export interface ReviewIndustryInput {
  id: string;
  decision: 'approved' | 'rejected';
  reason: string;
  actor: string;
}

export class IndustryNotPendingError extends Error {
  readonly kind: SystemErrorKind;
  constructor(id: string, status: IndustryStatus | null) {
    super(status === null ? `industry not found: ${id}` : `industry ${id} is ${status}, not pending`);
    this.name = 'IndustryNotPendingError';
    this.kind = status === null ? 'not_found' : 'conflict';
  }
}

/** An industry the operator cannot update or retire as asked (missing, or in the wrong status). */
export class IndustryChangeError extends Error {
  readonly kind: SystemErrorKind;
  constructor(message: string, kind: SystemErrorKind) {
    super(message);
    this.name = 'IndustryChangeError';
    this.kind = kind;
  }
}

export interface UpdateIndustryInput {
  id: string;
  /** Without `defaultExcludeKeywords`, the industry keeps its own. */
  profile: IndustryProfileUpdate;
  reason: string;
  actor: string;
}

export interface SetIndustryPriorityInput {
  id: string;
  priority: boolean;
  reason: string;
  actor: string;
}

export interface CreateIndustryInput {
  profile: IndustryProfile;
  /** Public reads for its catalog, checked as `addIndustrySource` checks one. */
  sources: { channel: string; action: string; params: SourceParams; note?: string }[];
  priority: boolean;
  reason: string;
  actor: string;
}

export interface CreateIndustryResult {
  industry: IndustryListing;
  /** Catalog sources added with it. */
  sources: number;
}

export interface RewriteIndustryKeywordsInput {
  id: string;
  keywords: string[];
  excludeKeywords: string[];
  /** Also give these lists to every workspace on the industry, its own keywords replaced. */
  workspaces: boolean;
  reason: string;
  actor: string;
}

export interface RewriteIndustryKeywordsResult {
  industry: IndustryListing;
  changed: string[];
  /** Workspaces whose keywords were replaced. */
  workspaces: number;
}

export interface RetireIndustryInput {
  id: string;
  /** An approved industry the workspaces on this one move to; absent, they keep the retired one. */
  moveTo?: string;
  reason: string;
  actor: string;
}

export interface RetireIndustryResult {
  industry: IndustryListing;
  /** Workspaces moved to `moveTo` (0 without it); each is subscribed to its new industry's pool from its head. */
  moved: number;
}

/** One source of an industry's catalog as the operator sees it. */
export interface IndustrySourceListing {
  id: string;
  industryId: string;
  channel: string;
  action: string;
  params: SourceParams;
  note: string | null;
  enabled: boolean;
  createdAt: Date;
  createdBy: string;
}

type PoolFeedRow = {
  id: string;
  channel: string;
  action: string;
  params: SourceParams;
  industry_ids: string[];
  posts: number;
  next_run_at: string;
  last_run_at: string | null;
  last_fetched: number | null;
  fail_count: number;
  empty_count: number;
  last_error_code: string | null;
};

/** The industry cannot be searched: unknown, not approved, or neither used by a workspace nor priority. */
export class GroupDiscoveryError extends Error {
  readonly kind: SystemErrorKind;
  constructor(message: string, kind: SystemErrorKind) {
    super(message);
    this.name = 'GroupDiscoveryError';
    this.kind = kind;
  }
}

export interface GroupReportCandidate {
  key: string;
  title: string | null;
  state: string;
  foundBy: string;
  probeCount: number;
  lastProbedAt: Date | null;
  /** The latest score per industry; empty while the group was never measured. */
  scores: { industryId: string; industry: string; kind: string; buyerPosts: number; sampleSize: number; newPosts: number | null; verdict: string; reason: string; scoredAt: Date }[];
}

export interface GroupReportSearch {
  industryId: string;
  query: string;
  engine: string;
  ok: boolean;
  errorCode: string | null;
  resultCount: number;
  searchedAt: Date;
}

export interface GroupReport {
  candidates: GroupReportCandidate[];
  /** The searches of the last GROUP_REVIEW_DAYS days, newest first. */
  searches: GroupReportSearch[];
}

/** The pool feeds to make due now: all of a channel's, or one by id; exactly one of the two. */
export interface PoolFeedsDueInput {
  channel?: string;
  feedId?: string;
  reason: string;
  actor: string;
}

export interface PoolFeedsDueResult {
  /** The feeds made due, by id. */
  feedIds: string[];
}

/** The channels whose pool feeds an operator may make due at once. */
export const DUE_POOL_CHANNELS: readonly string[] = ['tiktok'];

/** One pool feed with its read state, for the operator (read-only). */
export interface PoolFeedListing {
  id: string;
  channel: string;
  action: string;
  params: SourceParams;
  /** Industries whose enabled catalog lists the key (0: no longer read). */
  industries: number;
  /** Their ids, sorted. */
  industryIds: string[];
  posts: number;
  nextRunAt: Date;
  lastRunAt: Date | null;
  lastFetched: number | null;
  failCount: number;
  emptyCount: number;
  lastErrorCode: string | null;
}

export interface AddIndustrySourceInput {
  industryId: string;
  channel: string;
  action: string;
  params: SourceParams;
  note?: string;
  reason: string;
  actor: string;
}

/**
 * The searches the catalog caps, each by its own ceiling: every enabled one spends one of the
 * day's counted searches of its network.
 */
const SEARCH_CAPS = [
  { channel: 'youtube', name: 'YouTube', max: YOUTUBE_SEARCH_SOURCES_MAX, lock: 'youtube-search-sources' },
  { channel: 'tiktok', name: 'TikTok', max: TIKTOK_SEARCH_SOURCES_MAX, lock: 'tiktok-search-sources' },
] as const;

/**
 * Refuses to enable the `adding` sources once the whole catalog would list more enabled searches
 * of one network than its ceiling. Counted under a hub-wide lock per network (always taken in the
 * same order), so two operators adding at once cannot both pass.
 */
async function requireSearchSourceRoom(tx: Tx, adding: readonly { channel: string; action: string }[]): Promise<void> {
  for (const cap of SEARCH_CAPS) {
    const count = adding.filter((s) => s.channel === cap.channel && s.action === 'search').length;
    if (count === 0) continue;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${cap.lock}))`);
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(industrySources)
      .where(and(eq(industrySources.channel, cap.channel), eq(industrySources.action, 'search'), eq(industrySources.enabled, true)));
    if ((row?.n ?? 0) + count > cap.max) {
      throw new IndustrySourceError(`the catalog already lists ${row?.n ?? 0} enabled ${cap.name} searches (at most ${cap.max})`, 'conflict');
    }
  }
}

/** An industry source the catalog cannot take, or one it does not have. */
export class IndustrySourceError extends Error {
  readonly kind: SystemErrorKind;

  constructor(message: string, kind: SystemErrorKind = 'invalid') {
    super(message);
    this.name = 'IndustrySourceError';
    this.kind = kind;
  }
}

export interface SyncIndustrySourcesResult {
  industryId: string;
  /** Workspaces subscribed to the industry's pool: the catalog serves them as it now stands. */
  workspaces: number;
}

/** An account as the operator sees it. */
export interface UserListing {
  id: string;
  email: string;
  name: string;
  createdAt: Date;
  /** Workspaces it is a member of. */
  workspaces: number;
}

export interface SystemAdmin {
  /** Every account, oldest first (audited as `user.listed`). */
  listUsers(input: { actor: string }): Promise<UserListing[]>;
  /**
   * Deletes the YouTube posts posted or first stored before `cutoff`, in every workspace (their leads, lead
   * checks and versions go with them) and in the industry pool (with their labels), and the search
   * counts of days before it: YouTube's terms keep its data 30 days at most.
   */
  purgeYoutubeData(input: { cutoff: Date; actor: string }): Promise<{ items: number; poolItems: number }>;
  /** The catalog sources of one industry, disabled ones included (read-only, not audited). */
  listIndustrySources(industryId: string): Promise<IndustrySourceListing[]>;
  /**
   * Adds a public source to an industry's catalog (audited as `industry_source.added`). Workspaces
   * on the industry get its new posts by delivery.
   */
  addIndustrySource(input: AddIndustrySourceInput): Promise<IndustrySourceListing>;
  /** Switches a catalog source on or off (audited as `industry_source.updated`). */
  setIndustrySource(input: { id: string; enabled: boolean; reason: string; actor: string }): Promise<IndustrySourceListing>;
  /** Takes a source out of the catalog (audited as `industry_source.removed`). */
  removeIndustrySource(input: { id: string; reason: string; actor: string }): Promise<IndustrySourceListing>;
  /**
   * Reports how many workspaces the industry's catalog serves through their pool subscription
   * (read-only, so no audit row). Nothing is written to a workspace: catalog changes reach them by
   * delivery.
   */
  syncIndustrySources(input: { industryId: string; reason: string; actor: string }): Promise<SyncIndustrySourcesResult>;
  /** Every pool feed with its read state and post count, soonest due first (read-only, not audited). */
  listPoolFeeds(): Promise<PoolFeedListing[]>;
  /**
   * Makes pool feeds due now, so the next pool tick reads them: every TikTok feed (`channel`), or
   * the one TikTok feed `feedId`. Only TikTok feeds, which wait a day between reads. Audited
   * (`system.write`) with the reason when a feed moved. Answers the feeds moved.
   */
  markPoolFeedsDue(input: PoolFeedsDueInput): Promise<PoolFeedsDueResult>;
  /**
   * Asks for the industry's Facebook group search on the next discovery run; audited (`system.write`)
   * with the reason. `now`: the caller starts the run itself, and the audit says so.
   */
  requestGroupSearch(input: { industryId: string; reason: string; actor: string; now?: boolean }): Promise<{ industryId: string; industry: string; requestedAt: Date }>;
  /** Group candidates with their latest score per industry, and the recent searches (read-only). `industryId` narrows both. */
  groupDiscoveryReport(input?: { industryId?: string }): Promise<GroupReport>;
  /** The catalog, newest first; `status` narrows it. */
  listIndustries(status?: IndustryStatus): Promise<IndustryListing[]>;
  /** Every industry's coverage, by id, in one pass (read-only, not audited); an industry with nothing yet is left out. */
  industryCoverage(): Promise<Map<string, IndustryCoverage>>;
  /** One industry with its whole profile, to read before a review (read-only, not audited). */
  showIndustry(id: string): Promise<IndustryDetail>;
  /**
   * Approves (every workspace may then pick it) or rejects (only its proposer still sees it, and
   * keeps using it until it picks another) a pending industry; audited as `industry.approved` or
   * `industry.rejected` on the proposing workspace.
   */
  reviewIndustry(input: ReviewIndustryInput): Promise<IndustryListing>;
  /**
   * Replaces the profile of an approved or retired industry (every workspace on it sends the new one
   * to the model from its next call); audited as `industry.updated` with the fields that changed.
   */
  updateIndustry(input: UpdateIndustryInput): Promise<IndustryListing & { changed: string[] }>;
  /**
   * Marks an approved industry priority or not; audited as `industry.updated` with `changed: ['priority']`.
   * Unchanged, nothing is written.
   */
  setIndustryPriority(input: SetIndustryPriorityInput): Promise<IndustryListing & { changed: string[] }>;
  /**
   * Adds an industry to the catalog as approved by the operator, with its catalog sources, audited
   * as `industry.created` (and `industry_source.added` per source). Refused when an industry that
   * is not rejected already has its Vietnamese or English name.
   */
  createIndustry(input: CreateIndustryInput): Promise<CreateIndustryResult>;
  /**
   * Replaces the default keywords and exclude keywords of an approved or retired industry, audited
   * as `industry.updated`; with `workspaces`, in the same transaction, the keywords of every
   * workspace on it that is not deleted too, audited as `lead.settings_updated` on each. Their own
   * keywords are lost: only for a catalog whose workspaces have no real users yet.
   */
  rewriteIndustryKeywords(input: RewriteIndustryKeywordsInput): Promise<RewriteIndustryKeywordsResult>;
  /**
   * Takes an approved or pending industry out of the catalog: no workspace can pick it any more,
   * and those on it keep it, or with `moveTo` move to that approved industry with its catalog
   * sources (none listed: they keep theirs), their keywords and service profile unchanged. Audited
   * as `industry.retired`, and `industry.moved` on each moved workspace.
   */
  retireIndustry(input: RetireIndustryInput): Promise<RetireIndustryResult>;
  /**
   * Decrypts every stored secret with `secrets` (each read audited as `secret.read` by `actor`) to
   * prove the KEK opens the data, e.g. after a restore. Values are dropped at once.
   */
  checkSecrets(secrets: Secrets<Tx>, actor: string): Promise<SecretCheck>;
  /** Workspaces marked deleted and not purged yet, oldest deletion first (read-only, not audited). */
  listDeletedWorkspaces(): Promise<DeletedWorkspace[]>;
  /**
   * Lifts the deletion of a workspace still in its retention period (audited as
   * `workspace.restored`): members, agents and schedules reach it again. Invitations cancelled by
   * the deletion stay cancelled.
   */
  restoreWorkspace(input: RestoreWorkspaceInput): Promise<{ workspaceId: string; deletedAt: Date }>;
}

const LISTING = {
  id: industries.id,
  nameEn: industries.nameEn,
  nameVi: industries.nameVi,
  status: industries.status,
  createdByWorkspaceId: industries.createdByWorkspaceId,
  createdAt: industries.createdAt,
  reviewedAt: industries.reviewedAt,
  reviewedBy: industries.reviewedBy,
  priority: industries.priority,
  // Written out: drizzle renders a column bare inside a select's sql, and a bare "id" here is o.id.
  workspaces: sql<number>`(select count(*)::int from ${leadSettings} ls join ${organization} o on o.id = ls.workspace_id and o.deleted_at is null
    where ls.industry_id = "industries"."id")`.mapWith(Number),
};

const SOURCE_LISTING = {
  id: industrySources.id,
  industryId: industrySources.industryId,
  channel: industrySources.channel,
  action: industrySources.action,
  params: industrySources.params,
  note: industrySources.note,
  enabled: industrySources.enabled,
  createdAt: industrySources.createdAt,
  createdBy: industrySources.createdBy,
};

/** The audit row of an action on accounts, which belong to no workspace. */
function auditUsers(tx: Tx, actor: string, action: string, metadata: Record<string, unknown>): Promise<void> {
  return recordAudit(tx, { workspaceId: null, actor: { type: 'system', id: actor }, action, target: null, metadata });
}

function requireReason(raw: string): string {
  const reason = raw.trim();
  if (reason.length < 3) throw new TypeError('a reason (at least 3 characters) is required');
  return reason;
}

/** The audit row of a change to an industry's catalog, which belongs to no workspace; `metadata` follows the industry id. */
function auditIndustrySource(tx: Tx, actor: string, action: string, row: IndustrySourceListing, metadata: Record<string, unknown>): Promise<void> {
  return recordAudit(tx, {
    workspaceId: null,
    actor: { type: 'system', id: actor },
    action,
    target: `industry_source:${row.id}`,
    metadata: { industryId: row.industryId, ...metadata },
  });
}

export interface SystemAdminOptions {
  /** Opens a pool for one multi-workspace write (sync, retire with a move), closed after it. */
  openBulkPool?: () => pg.Pool;
}

/** A connection of the back office left idle this long is closed, so an unused back office holds none. */
const SYSTEM_ADMIN_IDLE_MS = 10_000;

/** The hub_system pool of the web back office: small, and closing idle connections quickly. */
export function createSystemAdminPool(connectionString: string, logger?: Logger): pg.Pool {
  return createPool(
    { connectionString, max: SYSTEM_POOL_MAX, applicationName: 'hub-system-admin', idleTimeoutMillis: SYSTEM_ADMIN_IDLE_MS },
    logger,
  );
}

/**
 * System administration across workspaces, the only module code allowed to use `withSystem`
 * (BYPASSRLS on the hub_system pool). Every write is audited: `withSystem` appends
 * `system.write` with the reason, and each action adds its own row with before/after values.
 */
export function createSystemAdmin(systemPool: pg.Pool, options: SystemAdminOptions = {}): SystemAdmin {
  const system = createSystemDb(systemPool);

  /**
   * Runs a write that walks every workspace of an industry (`bulk`) on a pool of its own when the
   * caller gives one (the web back office), so its long transaction leaves the shared pool to reads.
   */
  async function onPoolFor<T>(bulk: boolean, fn: (db: SystemDb) => Promise<T>): Promise<T> {
    if (!bulk || !options.openBulkPool) return fn(system);
    const pool = options.openBulkPool();
    try {
      return await fn(createSystemDb(pool));
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  /** One sync or retirement of an industry at a time; a second one is refused, not queued. */
  async function lockIndustryRun(tx: Tx, industryId: string): Promise<void> {
    const { rows } = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext('industry-run'), hashtext(${industryId})) as locked`,
    );
    if (!rows[0]?.locked) throw new IndustryChangeError(`industry ${industryId} is being synced or retired right now; try again when it is done`, 'conflict');
  }

  /**
   * Subscribes workspaces just moved to `industryId` to its pool from scratch, as picking the
   * industry does: the cursor at the industry's head, opt-outs of the old catalog dropped.
   */
  async function resubscribe(tx: Tx, industryId: string, workspaceIds: readonly string[]): Promise<void> {
    const ids = sql.join(workspaceIds.map((id) => sql`${id}::uuid`), sql`, `);
    await tx.execute(sql`
      insert into pool_subscriptions (workspace_id, rev, next_run_at, created_at)
      select w.id,
             (select coalesce(max(l.rev), 0) from pool_item_labels l where l.industry_id = ${industryId}::uuid and l.rev is not null),
             now(), now()
      from unnest(array[${ids}]) as w(id)
      on conflict (workspace_id) do update
        set rev = excluded.rev, next_run_at = now(), created_at = now(), last_delivered_at = null`);
    await tx.execute(sql`delete from pool_feed_optouts where workspace_id in (${ids})`);
  }

  /** Resolve the slug first (read-only, so not audited) to attach the workspace to both audit rows. */
  async function resolveWorkspace(ref: string, purpose: string): Promise<string> {
    const byId = WorkspaceId.safeParse(ref);
    const workspaceId = await system.withSystem(`resolve workspace for ${purpose}`, async (tx) => {
      const [org] = await tx
        .select({ id: organization.id })
        .from(organization)
        .where(byId.success ? eq(organization.id, byId.data) : eq(organization.slug, ref))
        .limit(1);
      return org?.id;
    });
    if (!workspaceId) throw new WorkspaceNotFoundError(ref);
    return workspaceId;
  }

  /**
   * The industry with its profile, for an update or a retirement; a missing one is refused, as
   * `missing` (the industry the request is about is not found; one it only names is invalid).
   */
  async function findIndustry(id: string, missing: SystemErrorKind = 'not_found') {
    const [row] = IndustryId.safeParse(id).success
      ? await system.withSystem('find an industry of the catalog', (tx) => tx.select().from(industries).where(eq(industries.id, id)))
      : [];
    if (!row) throw new IndustryChangeError(`industry not found: ${id}`, missing);
    return row;
  }

  async function requireIndustry(id: string): Promise<void> {
    const found = IndustryId.safeParse(id).success
      ? await system.withSystem('find the industry of a source catalog', (tx) => tx.select({ id: industries.id }).from(industries).where(eq(industries.id, id)))
      : [];
    if (found.length === 0) throw new IndustrySourceError(`industry not found: ${id}`, 'not_found');
  }

  function requireSourceId(id: string): void {
    // Same shape as an industry id: a uuid.
    if (!IndustryId.safeParse(id).success) throw new IndustrySourceError(`industry source not found: ${id}`, 'not_found');
  }

  return {
    listUsers(input) {
      return system.withSystem(
        'list accounts',
        async (tx) => {
          const workspaces = sql<number>`(select count(*)::int from ${member} where ${member.userId} = ${user.id})`;
          const rows = await tx
            .select({ id: user.id, email: user.email, name: user.name, createdAt: user.createdAt, workspaces })
            .from(user)
            .orderBy(asc(user.createdAt), asc(user.id));
          await auditUsers(tx, input.actor, 'user.listed', { count: rows.length });
          return rows;
        },
        { actor: input.actor },
      );
    },

    purgeYoutubeData(input) {
      return system.withSystem(
        'delete YouTube data past its 30 days',
        async (tx) => {
          const cutoff = input.cutoff.toISOString();
          // By the earlier of when it was posted and first stored: a post the pool seeded into a new
          // workspace is no younger there than in the pool.
          const items = await tx.execute(sql`delete from items where channel = 'youtube' and least(posted_at, first_seen_at) < ${cutoff}::timestamptz`);
          const poolItems = await tx.execute(sql`delete from pool_items where channel = 'youtube' and least(posted_at, first_seen_at) < ${cutoff}::timestamptz`);
          await tx.execute(sql`delete from youtube_search_days where day < (${cutoff}::timestamptz at time zone 'America/Los_Angeles')::date`);
          return { items: items.rowCount ?? 0, poolItems: poolItems.rowCount ?? 0 };
        },
        { actor: input.actor },
      );
    },

    listIndustries(status) {
      return system.withSystem('list the industry catalog', (tx) =>
        tx
          .select(LISTING)
          .from(industries)
          .where(status ? eq(industries.status, status) : undefined)
          .orderBy(desc(industries.createdAt)),
      );
    },

    async industryCoverage() {
      const { rows } = await system.withSystem('read the coverage of the industry catalog', (tx) =>
        tx.execute<CoverageRow>(sql`
          with kinds as (
            select industry_id, jsonb_object_agg(kind, n) as sources, coalesce(sum(n) filter (where kind = 'facebook.group'), 0)::int as groups
            from (select industry_id, channel || '.' || action as kind, count(*)::int as n from industry_sources where enabled group by 1, 2) k
            group by industry_id
          ),
          posts as (
            select s.industry_id, count(distinct pf.pool_item_id)::int as posts
            from industry_sources s
            join pool_feeds f on f.channel = s.channel and f.action = s.action and f.params = s.params
            join pool_item_feeds pf on pf.feed_id = f.id and pf.first_seen_at > now() - interval '7 days'
            where s.enabled
            group by s.industry_id
          ),
          labels as (
            select l.industry_id, count(*)::int as labelled, count(*) filter (where l.industry_match)::int as buyers
            from pool_item_labels l join pool_items i on i.id = l.pool_item_id
            where l.rev is not null and l.industry_match is not null and i.first_seen_at > now() - interval '7 days'
            group by l.industry_id
          ),
          ids as (select industry_id from kinds union select industry_id from posts union select industry_id from labels
                  union select industry_id from group_discovery_industries where last_searched_at is not null)
          select ids.industry_id, coalesce(k.sources, '{}') as sources, coalesce(k.groups, 0) as groups, coalesce(p.posts, 0) as posts,
                 coalesce(l.labelled, 0) as labelled, coalesce(l.buyers, 0) as buyers, d.last_searched_at
          from ids
          left join kinds k using (industry_id)
          left join posts p using (industry_id)
          left join labels l using (industry_id)
          left join group_discovery_industries d using (industry_id)`),
      );
      return new Map(
        rows.map((r) => [
          r.industry_id,
          {
            sources: r.sources,
            groups: r.groups,
            posts7d: r.posts,
            labelled7d: r.labelled,
            buyers7d: r.buyers,
            lastSearchedAt: r.last_searched_at === null ? null : new Date(r.last_searched_at),
          },
        ]),
      );
    },

    async showIndustry(id) {
      if (!IndustryId.safeParse(id).success) throw new IndustryNotPendingError(id, null);
      const [row] = await system.withSystem('show an industry of the catalog', (tx) =>
        tx
          .select({
            ...LISTING,
            leadDefinition: industries.leadDefinition,
            scoreCriteria: industries.scoreCriteria,
            defaultKeywords: industries.defaultKeywords,
            defaultExcludeKeywords: industries.defaultExcludeKeywords,
            defaultServiceProfile: industries.defaultServiceProfile,
          })
          .from(industries)
          .where(eq(industries.id, id)),
      );
      if (!row) throw new IndustryNotPendingError(id, null);
      return row;
    },

    async reviewIndustry(input) {
      const reason = requireReason(input.reason);
      if (!IndustryId.safeParse(input.id).success) throw new IndustryNotPendingError(input.id, null);
      // Read first (not audited) so the audit rows name the proposing workspace.
      const [found] = await system.withSystem('find the industry to review', (tx) =>
        tx.select(LISTING).from(industries).where(eq(industries.id, input.id)),
      );
      if (!found) throw new IndustryNotPendingError(input.id, null);
      const workspaceId = found.createdByWorkspaceId;
      return system.withSystem(
        `review industry: ${reason}`,
        async (tx) => {
          const [row] = await tx
            .update(industries)
            .set({ status: input.decision, reviewedAt: new Date(), reviewedBy: input.actor })
            .where(and(eq(industries.id, input.id), eq(industries.status, 'pending')))
            .returning(LISTING);
          if (!row) throw new IndustryNotPendingError(input.id, found.status);
          await recordAudit(tx, {
            workspaceId,
            actor: { type: 'system', id: input.actor },
            action: input.decision === 'approved' ? 'industry.approved' : 'industry.rejected',
            target: `industry:${row.id}`,
            metadata: { nameEn: row.nameEn, nameVi: row.nameVi, reason },
          });
          return row;
        },
        { actor: input.actor, workspaceId: workspaceId ?? undefined },
      );
    },

    async updateIndustry(input) {
      const reason = requireReason(input.reason);
      const before = await findIndustry(input.id);
      if (before.status !== 'approved' && before.status !== 'retired') {
        throw new IndustryChangeError(`industry ${input.id} is ${before.status}: only an approved or retired one is updated`, 'conflict');
      }
      const profile: IndustryProfile = { ...input.profile, defaultExcludeKeywords: input.profile.defaultExcludeKeywords ?? before.defaultExcludeKeywords };
      const changed = (Object.keys(profile) as (keyof IndustryProfile)[]).filter(
        (key) => canonicalJson(profile[key]) !== canonicalJson(before[key]),
      );
      return system.withSystem(
        `update industry: ${reason}`,
        async (tx) => {
          const [row] = await tx.update(industries).set(profile).where(eq(industries.id, input.id)).returning(LISTING);
          await recordAudit(tx, {
            workspaceId: row!.createdByWorkspaceId,
            actor: { type: 'system', id: input.actor },
            action: 'industry.updated',
            target: `industry:${row!.id}`,
            metadata: { nameEn: row!.nameEn, nameVi: row!.nameVi, changed, reason },
          });
          return { ...row!, changed };
        },
        { actor: input.actor, workspaceId: before.createdByWorkspaceId ?? undefined },
      );
    },

    async setIndustryPriority(input) {
      const reason = requireReason(input.reason);
      const before = await findIndustry(input.id);
      if (before.status !== 'approved') {
        throw new IndustryChangeError(`industry ${input.id} is ${before.status}: only an approved one is made priority`, 'conflict');
      }
      // Already so: nothing is written, so nothing is audited.
      if (before.priority === input.priority) {
        const [row] = await system.withSystem('read an industry of the catalog', (tx) => tx.select(LISTING).from(industries).where(eq(industries.id, input.id)));
        return { ...row!, changed: [] };
      }
      // Audited with no workspace: the flag is the operator's, and the workspace that proposed the
      // industry reads its own audit log.
      return system.withSystem(
        `set industry priority: ${reason}`,
        async (tx) => {
          const [row] = await tx
            .update(industries)
            .set({ priority: input.priority })
            .where(and(eq(industries.id, input.id), eq(industries.status, 'approved'), ne(industries.priority, input.priority)))
            .returning(LISTING);
          if (!row) throw new IndustryChangeError(`industry ${input.id} changed meanwhile; read it again`, 'conflict');
          await recordAudit(tx, {
            workspaceId: null,
            actor: { type: 'system', id: input.actor },
            action: 'industry.updated',
            target: `industry:${row.id}`,
            metadata: { nameEn: row.nameEn, nameVi: row.nameVi, changed: ['priority'], priority: input.priority, reason },
          });
          return { ...row, changed: ['priority'] };
        },
        { actor: input.actor },
      );
    },

    async createIndustry(input) {
      const reason = requireReason(input.reason);
      const profile = IndustryProfile.parse(input.profile);
      const specs = input.sources.map((source) => {
        const checked = checkSystemSource(source);
        if (!checked.ok) throw new IndustrySourceError(checked.message);
        return { ...checked.spec, note: source.note?.trim() || null };
      });
      return system.withSystem(
        `create industry: ${reason}`,
        async (tx) => {
          // As a workspace's new industry: one at a time across the hub, so a name is never added twice.
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext('industry-create'))`);
          const keys = new Set([industryNameKey(profile.nameVi), industryNameKey(profile.nameEn)].filter((key) => key !== ''));
          const known = await tx.select({ id: industries.id, nameVi: industries.nameVi, nameEn: industries.nameEn, status: industries.status }).from(industries).where(ne(industries.status, 'rejected'));
          const same = known.find((row) => keys.has(industryNameKey(row.nameVi)) || keys.has(industryNameKey(row.nameEn)));
          if (same) throw new IndustryChangeError(`industry ${same.id} (${same.nameVi}, ${same.status}) already has this name`, 'conflict');
          const [row] = await tx
            .insert(industries)
            .values({
              ...profile,
              // Where one business serves and what it notes are its own, never the shared defaults.
              defaultServiceProfile: { ...profile.defaultServiceProfile, area: '', notes: '' },
              status: 'approved',
              reviewedBy: input.actor,
              reviewedAt: sql`now()`,
              createdByWorkspaceId: null,
              priority: input.priority,
            })
            .returning(LISTING);
          await recordAudit(tx, {
            workspaceId: null,
            actor: { type: 'system', id: input.actor },
            action: 'industry.created',
            target: `industry:${row!.id}`,
            metadata: { nameEn: row!.nameEn, nameVi: row!.nameVi, priority: input.priority, reason },
          });
          await requireSearchSourceRoom(tx, specs);
          let added = 0;
          for (const spec of specs) {
            const [source] = await tx
              .insert(industrySources)
              .values({ industryId: row!.id, ...spec, createdBy: input.actor })
              .onConflictDoNothing()
              .returning(SOURCE_LISTING);
            if (!source) continue;
            added++;
            await auditIndustrySource(tx, input.actor, 'industry_source.added', source, { channel: source.channel, action: source.action, params: source.params, reason });
          }
          return { industry: row!, sources: added };
        },
        { actor: input.actor },
      );
    },

    async rewriteIndustryKeywords(input) {
      const reason = requireReason(input.reason);
      const before = await findIndustry(input.id);
      if (before.status !== 'approved' && before.status !== 'retired') {
        throw new IndustryChangeError(`industry ${input.id} is ${before.status}: only an approved or retired one is updated`, 'conflict');
      }
      const lists = { defaultKeywords: input.keywords, defaultExcludeKeywords: input.excludeKeywords };
      const changed = (Object.keys(lists) as (keyof typeof lists)[]).filter((key) => canonicalJson(lists[key]) !== canonicalJson(before[key]));
      return system.withSystem(
        `rewrite industry keywords: ${reason}`,
        async (tx) => {
          const [row] = await tx.update(industries).set(lists).where(eq(industries.id, input.id)).returning(LISTING);
          await recordAudit(tx, {
            workspaceId: row!.createdByWorkspaceId,
            actor: { type: 'system', id: input.actor },
            action: 'industry.updated',
            target: `industry:${row!.id}`,
            metadata: { nameEn: row!.nameEn, nameVi: row!.nameVi, changed, reason },
          });
          if (!input.workspaces) return { industry: row!, changed, workspaces: 0 };
          const settings = { keywords: input.keywords, excludeKeywords: input.excludeKeywords };
          const replaced = await tx
            .update(leadSettings)
            .set({ ...settings, updatedAt: new Date() })
            .where(
              and(
                eq(leadSettings.industryId, input.id),
                exists(tx.select({ id: organization.id }).from(organization).where(and(eq(organization.id, leadSettings.workspaceId), isNull(organization.deletedAt)))),
              ),
            )
            .returning({ workspaceId: leadSettings.workspaceId });
          for (const { workspaceId } of replaced) {
            await recordAudit(tx, {
              workspaceId,
              actor: { type: 'system', id: input.actor },
              action: 'lead.settings_updated',
              target: 'lead_settings',
              metadata: { ...settings, industryId: input.id, reason },
            });
          }
          return { industry: row!, changed, workspaces: replaced.length };
        },
        { actor: input.actor, workspaceId: before.createdByWorkspaceId ?? undefined },
      );
    },

    async retireIndustry(input) {
      const reason = requireReason(input.reason);
      const found = await findIndustry(input.id);
      if (found.status !== 'approved' && found.status !== 'pending') {
        throw new IndustryChangeError(`industry ${input.id} is ${found.status}: only an approved or pending one is retired`, 'conflict');
      }
      const moveTo = input.moveTo;
      if (moveTo !== undefined) {
        if (moveTo === input.id) throw new IndustryChangeError('--move-to names the industry being retired', 'invalid');
        const target = await findIndustry(moveTo, 'invalid');
        if (target.status !== 'approved') throw new IndustryChangeError(`industry ${moveTo} is ${target.status}: workspaces move only to an approved one`, 'invalid');
      }
      return onPoolFor(moveTo !== undefined, (db) => db.withSystem(
        `retire industry: ${reason}`,
        async (tx) => {
          await lockIndustryRun(tx, input.id);
          if (moveTo !== undefined) await lockIndustryRun(tx, moveTo);
          const [row] = await tx
            .update(industries)
            .set({ status: 'retired', reviewedAt: new Date(), reviewedBy: input.actor })
            .where(and(eq(industries.id, input.id), inArray(industries.status, ['approved', 'pending'])))
            .returning(LISTING);
          if (!row) throw new IndustryChangeError(`industry ${input.id} changed status meanwhile; read it again`, 'conflict');
          await recordAudit(tx, {
            workspaceId: row.createdByWorkspaceId,
            actor: { type: 'system', id: input.actor },
            action: 'industry.retired',
            target: `industry:${row.id}`,
            metadata: { nameEn: row.nameEn, nameVi: row.nameVi, moveTo: moveTo ?? null, reason },
          });
          const result: RetireIndustryResult = { industry: row, moved: 0 };
          if (moveTo === undefined) return result;
          const moved = await tx
            .update(leadSettings)
            .set({ industryId: moveTo, updatedAt: new Date() })
            .where(eq(leadSettings.industryId, input.id))
            .returning({ workspaceId: leadSettings.workspaceId });
          for (const { workspaceId } of moved) {
            await recordAudit(tx, {
              workspaceId,
              actor: { type: 'system', id: input.actor },
              action: 'industry.moved',
              target: 'lead_settings',
              metadata: { from: input.id, to: moveTo, reason },
            });
          }
          if (moved.length > 0) await resubscribe(tx, moveTo, moved.map((m) => m.workspaceId));
          result.moved = moved.length;
          return result;
        },
        { actor: input.actor, workspaceId: found.createdByWorkspaceId ?? undefined },
      ));
    },

    async requestGroupSearch({ industryId, reason, actor, now = false }) {
      return system.withSystem(
        `${now ? 'run a group discovery search now' : 'request a group discovery search'}: ${reason}`,
        async (tx) => {
          // The finder searches approved industries that a workspace (not deleted) has picked or the operator made priority.
          const { rows } = await tx.execute<{ name_vi: string; status: string; used: boolean }>(sql`
            select i.name_vi, i.status,
                   i.priority or exists (select 1 from lead_settings ls join organization o on o.id = ls.workspace_id and o.deleted_at is null
                           where ls.industry_id = i.id) as used
            from industries i where i.id::text = ${industryId}`);
          const industry = rows[0];
          if (!industry) throw new GroupDiscoveryError(`no industry ${industryId}`, 'not_found');
          if (industry.status !== 'approved') throw new GroupDiscoveryError(`industry ${industryId} is ${industry.status}, only approved industries are searched`, 'conflict');
          if (!industry.used) throw new GroupDiscoveryError(`no workspace uses industry ${industryId} and it is not priority, so it is not searched`, 'conflict');
          const saved = await tx.execute<{ requested_at: string }>(sql`
            insert into group_discovery_industries (industry_id, requested_at) values (${industryId}::uuid, now())
            on conflict (industry_id) do update set requested_at = now()
            returning requested_at`);
          return { industryId, industry: industry.name_vi, requestedAt: new Date(saved.rows[0]!.requested_at) };
        },
        { actor },
      );
    },

    async groupDiscoveryReport(input = {}) {
      const industryId = input.industryId ?? null;
      if (industryId !== null && !IndustryId.safeParse(industryId).success) throw new GroupDiscoveryError(`no industry ${industryId}`, 'not_found');
      return system.withSystem('read the group discovery report', async (tx) => {
        const candidates = await tx.execute<{
          id: string;
          group_key: string;
          title: string | null;
          state: string;
          found_by: string;
          probe_count: number;
          last_probed_at: string | null;
          scores: { industryId: string; industry: string; kind: string; buyerPosts: number; sampleSize: number; newPosts: number | null; verdict: string; reason: string; scoredAt: string }[] | null;
        }>(sql`
          select c.id, c.group_key, c.title, c.state, c.found_by, c.probe_count, c.last_probed_at,
                 (select json_agg(json_build_object(
                           'industryId', s.industry_id, 'industry', i.name_vi, 'kind', s.kind, 'buyerPosts', s.buyer_posts,
                           'sampleSize', s.sample_size, 'newPosts', s.new_posts, 'verdict', s.verdict, 'reason', s.reason, 'scoredAt', s.scored_at)
                         order by i.name_vi)
                  from (select distinct on (x.industry_id) x.* from group_candidate_scores x
                        where x.candidate_id = c.id order by x.industry_id, x.scored_at desc, x.id desc) s
                  join industries i on i.id = s.industry_id) as scores
          from group_candidates c
          where ${industryId}::uuid is null
             or c.found_industry_id = ${industryId}::uuid
             or exists (select 1 from group_candidate_scores x where x.candidate_id = c.id and x.industry_id = ${industryId}::uuid)
          order by c.created_at desc, c.group_key`);
        const searches = await tx.execute<{
          industry_id: string;
          query: string;
          engine: string;
          ok: boolean;
          error_code: string | null;
          result_count: number;
          searched_at: string;
        }>(sql`
          select industry_id, query, engine, ok, error_code, result_count, searched_at from group_searches
          where searched_at > now() - make_interval(days => ${GROUP_REVIEW_DAYS})
            and (${industryId}::uuid is null or industry_id = ${industryId}::uuid)
          order by searched_at desc, id`);
        return {
          candidates: candidates.rows.map((r) => ({
            key: r.group_key,
            title: r.title,
            state: r.state,
            foundBy: r.found_by,
            probeCount: r.probe_count,
            lastProbedAt: r.last_probed_at === null ? null : new Date(r.last_probed_at),
            // A score of one industry narrows to it; the other industries' scores of the group stay visible.
            scores: (r.scores ?? []).map((s) => ({ ...s, scoredAt: new Date(s.scoredAt) })),
          })),
          searches: searches.rows.map((r) => ({
            industryId: r.industry_id,
            query: r.query,
            engine: r.engine,
            ok: r.ok,
            errorCode: r.error_code,
            resultCount: r.result_count,
            searchedAt: new Date(r.searched_at),
          })),
        };
      });
    },

    async listPoolFeeds() {
      return system.withSystem('list the pool feeds', async (tx) => {
        const { rows } = await tx.execute<PoolFeedRow>(sql`
          select f.id, f.channel, f.action, f.params,
                 coalesce((select array_agg(distinct s.industry_id::text order by s.industry_id::text) from ${industrySources} s
                   where s.enabled and s.channel = f.channel and s.action = f.action and s.params = f.params), '{}') as industry_ids,
                 (select count(*)::int from ${poolItemFeeds} pf where pf.feed_id = f.id) as posts,
                 f.next_run_at, f.last_run_at, f.last_fetched, f.fail_count, f.empty_count, f.last_error_code
          from ${poolFeeds} f
          order by f.next_run_at`);
        return rows.map((r) => ({
          id: r.id,
          channel: r.channel,
          action: r.action,
          params: r.params,
          industries: r.industry_ids.length,
          industryIds: r.industry_ids,
          posts: r.posts,
          nextRunAt: new Date(r.next_run_at),
          lastRunAt: r.last_run_at === null ? null : new Date(r.last_run_at),
          lastFetched: r.last_fetched,
          failCount: r.fail_count,
          emptyCount: r.empty_count,
          lastErrorCode: r.last_error_code,
        }));
      });
    },

    markPoolFeedsDue(input) {
      const reason = requireReason(input.reason);
      const { channel, feedId } = input;
      if ((channel === undefined) === (feedId === undefined)) throw new IndustrySourceError('name either a channel or one feed id');
      const target = feedId !== undefined ? eq(poolFeeds.id, feedId) : eq(poolFeeds.channel, channel ?? '');
      if (channel !== undefined && !DUE_POOL_CHANNELS.includes(channel)) {
        throw new IndustrySourceError(`only the pool feeds of ${DUE_POOL_CHANNELS.join(', ')} can be made due`);
      }
      // Same shape as an industry id: a uuid.
      if (feedId !== undefined && !IndustryId.safeParse(feedId).success) throw new IndustrySourceError(`pool feed not found: ${feedId}`, 'not_found');
      return system.withSystem(
        `make pool feeds due: ${reason}`,
        async (tx) => {
          if (feedId !== undefined) {
            const [feed] = await tx.select({ channel: poolFeeds.channel }).from(poolFeeds).where(eq(poolFeeds.id, feedId));
            if (!feed) throw new IndustrySourceError(`pool feed not found: ${feedId}`, 'not_found');
            if (!DUE_POOL_CHANNELS.includes(feed.channel)) {
              throw new IndustrySourceError(`only the pool feeds of ${DUE_POOL_CHANNELS.join(', ')} can be made due`);
            }
          }
          const rows = await tx
            .update(poolFeeds)
            .set({ nextRunAt: sql`now()` })
            .where(
              and(
                target,
                // A feed due already keeps its place in the queue.
                sql`${poolFeeds.nextRunAt} > now()`,
              ),
            )
            .returning({ id: poolFeeds.id });
          const result: PoolFeedsDueResult = { feedIds: rows.map((r) => r.id).sort() };
          return result;
        },
        { actor: input.actor },
      );
    },

    async listIndustrySources(industryId) {
      await requireIndustry(industryId);
      return system.withSystem('list the sources of an industry', (tx) =>
        tx.select(SOURCE_LISTING).from(industrySources).where(eq(industrySources.industryId, industryId)).orderBy(asc(industrySources.createdAt)),
      );
    },

    async addIndustrySource(input) {
      const reason = requireReason(input.reason);
      await requireIndustry(input.industryId);
      const checked = checkSystemSource(input);
      if (!checked.ok) throw new IndustrySourceError(checked.message);
      const { spec } = checked;
      return system.withSystem(
        `add industry source: ${reason}`,
        async (tx) => {
          await requireSearchSourceRoom(tx, [spec]);
          const [row] = await tx
            .insert(industrySources)
            .values({ industryId: input.industryId, ...spec, note: input.note?.trim() || null, createdBy: input.actor })
            .onConflictDoNothing()
            .returning(SOURCE_LISTING);
          if (!row) throw new IndustrySourceError('the industry already has this source', 'conflict');
          await auditIndustrySource(tx, input.actor, 'industry_source.added', row, {
            channel: row.channel,
            action: row.action,
            params: row.params,
            reason,
          });
          return row;
        },
        { actor: input.actor },
      );
    },

    setIndustrySource(input) {
      const reason = requireReason(input.reason);
      requireSourceId(input.id);
      return system.withSystem(
        `set industry source: ${reason}`,
        async (tx) => {
          if (input.enabled) {
            const [current] = await tx
              .select({
                channel: industrySources.channel,
                action: industrySources.action,
                params: industrySources.params,
                enabled: industrySources.enabled,
              })
              .from(industrySources)
              .where(eq(industrySources.id, input.id));
            if (current && !current.enabled) {
              await requireSearchSourceRoom(tx, [current]);
            }
          }
          const [row] = await tx.update(industrySources).set({ enabled: input.enabled }).where(eq(industrySources.id, input.id)).returning(SOURCE_LISTING);
          if (!row) throw new IndustrySourceError(`industry source not found: ${input.id}`, 'not_found');
          await auditIndustrySource(tx, input.actor, 'industry_source.updated', row, { enabled: row.enabled, reason });
          return row;
        },
        { actor: input.actor },
      );
    },

    removeIndustrySource(input) {
      const reason = requireReason(input.reason);
      requireSourceId(input.id);
      return system.withSystem(
        `remove industry source: ${reason}`,
        async (tx) => {
          const [row] = await tx.delete(industrySources).where(eq(industrySources.id, input.id)).returning(SOURCE_LISTING);
          if (!row) throw new IndustrySourceError(`industry source not found: ${input.id}`, 'not_found');
          await auditIndustrySource(tx, input.actor, 'industry_source.removed', row, { channel: row.channel, action: row.action, params: row.params, reason });
          return row;
        },
        { actor: input.actor },
      );
    },

    async syncIndustrySources(input) {
      const reason = requireReason(input.reason);
      await requireIndustry(input.industryId);
      const { industryId } = input;
      return system.withSystem(
        `sync industry sources: ${reason}`,
        async (tx) => {
          // Workspaces are served the catalog through their pool subscription: nothing is copied
          // into them, so a sync only reports how many the catalog now serves. A deleted workspace
          // keeps its subscription for a restore but is not served.
          const { rows } = await tx.execute<{ n: number }>(sql`
            select count(*)::int as n from pool_subscriptions ps
            join lead_settings ls on ls.workspace_id = ps.workspace_id
            join organization o on o.id = ps.workspace_id and o.deleted_at is null
            where ls.industry_id = ${industryId}::uuid`);
          const result: SyncIndustrySourcesResult = { industryId, workspaces: rows[0]?.n ?? 0 };
          return result;
        },
        { actor: input.actor },
      );
    },

    async listDeletedWorkspaces() {
      const rows = await system.withSystem('list deleted workspaces', (tx) =>
        tx
          .select({ id: organization.id, name: organization.name, slug: organization.slug, deletedAt: organization.deletedAt, deletedBy: organization.deletedBy })
          .from(organization)
          .where(isNotNull(organization.deletedAt))
          .orderBy(asc(organization.deletedAt)),
      );
      return rows.flatMap((row) => (row.deletedAt ? [{ ...row, deletedAt: row.deletedAt, purgeAfter: purgeAfter(row.deletedAt) }] : []));
    },

    async restoreWorkspace(input) {
      const reason = requireReason(input.reason);
      const workspaceId = await resolveWorkspace(input.workspace, 'restore workspace');
      return system.withSystem(
        `restore workspace: ${reason}`,
        async (tx) => {
          const [current] = await tx
            .select({ deletedAt: organization.deletedAt })
            .from(organization)
            .where(eq(organization.id, workspaceId))
            .for('update');
          const deletedAt = current?.deletedAt;
          if (!deletedAt) throw new WorkspaceNotRestorableError(input.workspace, 'not deleted');
          const [restored] = await tx
            .update(organization)
            .set({ deletedAt: null, deletedBy: null })
            .where(and(eq(organization.id, workspaceId), gte(organization.deletedAt, purgeCutoff())))
            .returning({ id: organization.id });
          if (!restored) throw new WorkspaceNotRestorableError(input.workspace, 'retention period over');
          await recordAudit(tx, {
            workspaceId,
            actor: { type: 'system', id: input.actor },
            action: 'workspace.restored',
            target: workspaceId,
            metadata: { deletedAt: deletedAt.toISOString(), reason },
          });
          return { workspaceId, deletedAt };
        },
        { actor: input.actor, workspaceId },
      );
    },

    checkSecrets(secrets, actorId) {
      const actor = { type: 'system' as const, id: actorId };
      return system.withSystem(
        'check-secrets: verify the KEK decrypts every stored secret',
        async (tx) => {
          const rows = await tx
            .select({ workspaceId: secretsTable.workspaceId, name: secretsTable.name })
            .from(secretsTable)
            .orderBy(asc(secretsTable.workspaceId), asc(secretsTable.name));
          const result: SecretCheck = { readable: 0, failures: [] };
          for (const row of rows) {
            try {
              if ((await secrets.get(tx, { ...row, actor })) !== null) result.readable++;
            } catch (err) {
              if (!(err instanceof SecretDecryptError)) throw err;
              result.failures.push({ ...row, error: err.message });
            }
          }
          return result;
        },
        { actor: actorId },
      );
    },
  };
}
