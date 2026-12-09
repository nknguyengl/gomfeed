import {
  GROUP_SEARCHES_LISTED,
  SystemAuditPage,
  type SystemAuditQuery,
  SystemGroupCandidatePage,
  type SystemGroupCandidateQuery,
  SystemGroupSearchList,
  type SystemGroupSearchQuery,
  SystemUserPage,
  type SystemUserQuery,
  SystemWorkspaceDetail,
  SystemWorkspacePage,
  type SystemWorkspaceQuery,
  WorkspaceId,
} from '@gomfeed/contracts';
import { and, count, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import { recordAudit } from '../../platform/audit.ts';
import { GROUP_REVIEW_DAYS } from '../discovery/system.ts';
import { auditLog } from '../../platform/db/platform-schema.ts';
import { createSystemDb } from '../../platform/db/with-system.ts';
import type { Tx } from '../../platform/db/with-tenant.ts';
import { boundListStatements, containsInsensitive, readPage, totalOver, type SortColumns } from '../../platform/paging.ts';
import { industries, leadSettings } from '../leads/system.ts';
import { member, organization, user } from './auth-schema.ts';
import { llmUsage } from '../llm/system.ts';
import { DEFAULT_TIMEZONE } from './domain/workspace-rules.ts';
import { purgeAfter } from './domain/workspace-retention.ts';
import { workspaceSettings } from './schema.ts';
import { WorkspaceNotFoundError } from './system-admin.ts';
import { readWorkspaceHealth } from './system-workspace-health.ts';

/**
 * The lists and pages of the web back office that `SystemAdmin` has no read for: workspaces, one
 * workspace, accounts and the audit trail across workspaces. Runs as hub_system (BYPASSRLS), so
 * every query about one workspace names `workspace_id` itself; nothing here calls tenant code that
 * relies on RLS to keep to a workspace.
 */
export interface SystemReads {
  listWorkspaces(query: SystemWorkspaceQuery): Promise<SystemWorkspacePage>;
  /** Audited as `workspace.viewed` (the page shows the owners' emails). */
  showWorkspace(id: string, actor: string, now?: Date): Promise<SystemWorkspaceDetail>;
  /** Audited as `user.listed` (the page shows emails across workspaces). */
  listUsers(query: SystemUserQuery, actor: string): Promise<SystemUserPage>;
  listAudit(query: SystemAuditQuery): Promise<SystemAuditPage>;
  /**
   * The groups the Facebook group finder found, with their latest score per industry. Not audited:
   * public group keys, scores and search terms, no member's data.
   */
  listGroupCandidates(query: SystemGroupCandidateQuery): Promise<SystemGroupCandidatePage>;
  /** The finder's searches of the last `GROUP_REVIEW_DAYS` days, newest first. Not audited. */
  listGroupSearches(query: SystemGroupSearchQuery): Promise<SystemGroupSearchList>;
}

type CandidateRow = {
  group_key: string;
  title: string | null;
  state: string;
  found_by: string;
  probe_count: number;
  last_probed_at: Date | null;
  created_at: Date;
  scores: { industryId: string; industry: string; kind: string; buyerPosts: number; sampleSize: number; newPosts: number | null; verdict: string; reason: string; scoredAt: string }[] | null;
  total: number;
}

// Correlated subqueries name their outer table: drizzle drops the table of a column when a select reads one table.
const MEMBER_COUNT = sql<number>`(select count(*)::int from member m where m.organization_id = "organization"."id")`;

const WORKSPACE_ROW = {
  id: organization.id,
  name: organization.name,
  slug: organization.slug,
  createdAt: organization.createdAt,
  industryId: industries.id,
  industryNameVi: industries.nameVi,
  industryNameEn: industries.nameEn,
  industryStatus: industries.status,
  memberCount: MEMBER_COUNT,
  deletedAt: organization.deletedAt,
};

type WorkspaceRow = {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  industryId: string | null;
  industryNameVi: string | null;
  industryNameEn: string | null;
  industryStatus: string | null;
  memberCount: number;
  deletedAt: Date | null;
};

/** The workspace with its industry: the industry is optional, hence the left joins. */
function fromWorkspaces(tx: Tx) {
  return tx
    .select({ ...WORKSPACE_ROW, total: totalOver() })
    .from(organization)
    .leftJoin(leadSettings, eq(leadSettings.workspaceId, organization.id))
    .leftJoin(industries, eq(industries.id, leadSettings.industryId));
}

function workspaceItem(row: WorkspaceRow) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    createdAt: row.createdAt.toISOString(),
    industry: row.industryId ? { id: row.industryId, nameVi: row.industryNameVi ?? '', nameEn: row.industryNameEn ?? '' } : null,
    memberCount: row.memberCount,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    purgeAfter: row.deletedAt ? purgeAfter(row.deletedAt).toISOString() : null,
  };
}

const WORKSPACE_SORT: SortColumns<SystemWorkspaceQuery['sort']['field']> = { createdAt: organization.createdAt, name: organization.name };

/** A timestamp the driver returned (a Date, or a string inside JSON) as ISO; null stays null. */
function iso(at: Date | string | null): string | null {
  return at === null ? null : new Date(at).toISOString();
}

/** Back-office reads append an audit row naming the admin as `web:<userId>`. */
function auditRead(tx: Tx, actor: string, action: string, workspaceId: string | null, metadata: Record<string, unknown>): Promise<void> {
  return recordAudit(tx, {
    workspaceId,
    actor: { type: 'system', id: actor },
    action,
    target: workspaceId ? `workspace:${workspaceId}` : null,
    metadata,
  });
}

export function createSystemReads(systemPool: pg.Pool): SystemReads {
  const system = createSystemDb(systemPool);

  return {
    listWorkspaces(query) {
      return system.withSystem('back office read: workspaces', async (tx) => {
        const where: SQL[] = [];
        if (query.q) where.push(or(containsInsensitive(organization.name, query.q), containsInsensitive(organization.slug, query.q))!);
        if (query.state === 'active') where.push(isNull(organization.deletedAt));
        if (query.state === 'deleted') where.push(isNotNull(organization.deletedAt));
        if (query.industryId) where.push(eq(leadSettings.industryId, query.industryId));
        const { rows, total } = await readPage(tx, query, {
          where: and(...where),
          sort: WORKSPACE_SORT,
          id: organization.id,
          rows: (filters, page) => fromWorkspaces(tx).where(filters).orderBy(...page.orderBy).limit(page.limit).offset(page.offset),
          count: async (filters) => {
            const [row] = await tx
              .select({ n: count() })
              .from(organization)
              .leftJoin(leadSettings, eq(leadSettings.workspaceId, organization.id))
              .where(filters);
            return row?.n ?? 0;
          },
        });
        return SystemWorkspacePage.parse({ items: rows.map(workspaceItem), total, page: query.page, perPage: query.perPage });
      });
    },

    async showWorkspace(id, actor, now = new Date()) {
      if (!WorkspaceId.safeParse(id).success) throw new WorkspaceNotFoundError(id);
      return system.withSystem(
        'back office read: workspace',
        async (tx) => {
          await boundListStatements(tx);
          const [row] = await fromWorkspaces(tx).where(eq(organization.id, id));
          if (!row) throw new WorkspaceNotFoundError(id);
          const [settings] = await tx.select({ timezone: workspaceSettings.timezone }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, id));
          const timezone = settings?.timezone ?? DEFAULT_TIMEZONE;
          const usage = await llmUsage(tx, id, timezone, now);
          const owners = await tx
            .select({ id: user.id, name: user.name, email: user.email })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(and(eq(member.organizationId, id), sql`'owner' = any(string_to_array(replace(${member.role}, ' ', ''), ','))`))
            .orderBy(user.email);
          const health = await readWorkspaceHealth(tx, id, timezone, now);
          await auditRead(tx, actor, 'workspace.viewed', id, {});
          const item = workspaceItem(row);
          return SystemWorkspaceDetail.parse({
            ...item,
            industry: row.industryId ? { ...item.industry, status: row.industryStatus } : null,
            usage: {
              classify: usage.classify,
              lead: usage.lead,
              countedFrom: usage.countedFrom.toISOString(),
              resetsAt: usage.resetsAt.toISOString(),
            },
            timezone,
            owners,
            health,
          });
        },
        { actor, workspaceId: id },
      );
    },

    listUsers(query, actor) {
      return system.withSystem(
        'back office read: accounts',
        async (tx) => {
          const where: SQL[] = [];
          if (query.q) where.push(or(containsInsensitive(user.email, query.q), containsInsensitive(user.name, query.q))!);
          const { rows, total } = await readPage(tx, query, {
            where: and(...where),
            sort: { createdAt: user.createdAt, email: user.email },
            id: user.id,
            rows: (filters, page) =>
              tx
                .select({
                  id: user.id,
                  email: user.email,
                  name: user.name,
                  createdAt: user.createdAt,
                  workspaceCount: sql<number>`(select count(*)::int from member m where m.user_id = "user"."id")`,
                  // Only how the account signs in: no token, password hash or other column of `account`.
                  providers: sql<string[]>`coalesce((select array_agg(distinct a.provider_id order by a.provider_id) from account a where a.user_id = "user"."id"), '{}')`,
                  total: totalOver(),
                })
                .from(user)
                .where(filters)
                .orderBy(...page.orderBy)
                .limit(page.limit)
                .offset(page.offset),
            count: async (filters) => {
              const [row] = await tx.select({ n: count() }).from(user).where(filters);
              return row?.n ?? 0;
            },
          });
          await auditRead(tx, actor, 'user.listed', null, {
            page: query.page,
            perPage: query.perPage,
            q: query.q ?? null,
            count: rows.length,
          });
          return SystemUserPage.parse({
            items: rows.map(({ total: _total, createdAt, ...row }) => ({ ...row, createdAt: createdAt.toISOString() })),
            total,
            page: query.page,
            perPage: query.perPage,
          });
        },
        { actor },
      );
    },

    listAudit(query) {
      return system.withSystem('back office read: audit trail', async (tx) => {
        const where: SQL[] = [];
        if (query.workspaceId) where.push(eq(auditLog.workspaceId, query.workspaceId));
        if (query.scope === 'system') where.push(isNull(auditLog.workspaceId));
        if (query.scope === 'workspace') where.push(isNotNull(auditLog.workspaceId));
        if (query.action) where.push(inArray(auditLog.action, query.action));
        if (query.actorType) where.push(eq(auditLog.actorType, query.actorType));
        if (query.from) where.push(gte(auditLog.at, new Date(query.from)));
        if (query.to) where.push(lt(auditLog.at, new Date(query.to)));
        // A member acts as their user id; an admin in the back office as `web:<userId>`, on a system row.
        const actorJoin = or(
          and(eq(auditLog.actorType, 'user'), eq(sql`${user.id}::text`, auditLog.actorId)),
          and(eq(auditLog.actorType, 'system'), eq(sql`'web:' || ${user.id}::text`, auditLog.actorId)),
        );
        const { rows, total } = await readPage(tx, query, {
          where: and(...where),
          sort: { at: auditLog.at },
          id: auditLog.id,
          rows: (filters, page) =>
            tx
              .select({
                id: auditLog.id,
                at: auditLog.at,
                workspaceId: auditLog.workspaceId,
                workspaceName: organization.name,
                actorType: auditLog.actorType,
                actorId: auditLog.actorId,
                actorName: user.name,
                action: auditLog.action,
                target: auditLog.target,
                metadata: auditLog.metadata,
                total: totalOver(),
              })
              .from(auditLog)
              .leftJoin(organization, eq(organization.id, auditLog.workspaceId))
              .leftJoin(user, actorJoin)
              .where(filters)
              .orderBy(...page.orderBy)
              .limit(page.limit)
              .offset(page.offset),
          count: async (filters) => {
            const [row] = await tx.select({ n: count() }).from(auditLog).where(filters);
            return row?.n ?? 0;
          },
        });
        return SystemAuditPage.parse({
          items: rows.map(({ total: _total, at, workspaceName, actorName, ...row }) => ({
            ...row,
            at: at.toISOString(),
            workspaceName: workspaceName ?? null,
            actorName: actorName ?? null,
          })),
          total,
          page: query.page,
          perPage: query.perPage,
        });
      });
    },

    listGroupCandidates(query) {
      return system.withSystem('back office read: group candidates', async (tx) => {
        await boundListStatements(tx);
        const industryId = query.industryId ?? null;
        const where = sql`(${industryId}::uuid is null
             or c.found_industry_id = ${industryId}::uuid
             or exists (select 1 from group_candidate_scores x where x.candidate_id = c.id and x.industry_id = ${industryId}::uuid))
           and (${query.state ?? null}::text is null or c.state = ${query.state ?? null})`;
        const dir = query.sort.dir === 'asc' ? sql`asc` : sql`desc`;
        // The latest score per industry, as `hub group-discovery report` shows it.
        const { rows } = await tx.execute<CandidateRow>(sql`
          select c.group_key, c.title, c.state, c.found_by, c.probe_count, c.last_probed_at, c.created_at,
                 (select json_agg(json_build_object(
                           'industryId', s.industry_id, 'industry', i.name_vi, 'kind', s.kind, 'buyerPosts', s.buyer_posts,
                           'sampleSize', s.sample_size, 'newPosts', s.new_posts, 'verdict', s.verdict, 'reason', s.reason, 'scoredAt', s.scored_at)
                         order by i.name_vi)
                  from (select distinct on (x.industry_id) x.* from group_candidate_scores x
                        where x.candidate_id = c.id order by x.industry_id, x.scored_at desc, x.id desc) s
                  join industries i on i.id = s.industry_id) as scores,
                 (count(*) over ())::int as total
          from group_candidates c
          where ${where}
          order by c.created_at ${dir}, c.group_key ${dir}
          limit ${query.perPage} offset ${(query.page - 1) * query.perPage}`);
        let total = rows[0]?.total ?? 0;
        if (rows.length === 0 && query.page > 1) {
          const counted = await tx.execute<{ n: number }>(sql`select count(*)::int as n from group_candidates c where ${where}`);
          total = counted.rows[0]?.n ?? 0;
        }
        return SystemGroupCandidatePage.parse({
          items: rows.map((r) => ({
            key: r.group_key,
            title: r.title,
            state: r.state,
            foundBy: r.found_by,
            probeCount: r.probe_count,
            lastProbedAt: iso(r.last_probed_at),
            createdAt: iso(r.created_at),
            scores: (r.scores ?? []).map((score) => ({ ...score, scoredAt: new Date(score.scoredAt).toISOString() })),
          })),
          total,
          page: query.page,
          perPage: query.perPage,
        });
      });
    },

    listGroupSearches(query) {
      return system.withSystem('back office read: group searches', async (tx) => {
        await boundListStatements(tx);
        const industryId = query.industryId ?? null;
        const { rows } = await tx.execute<{
          industry_id: string;
          industry: string;
          query: string;
          engine: string;
          ok: boolean;
          error_code: string | null;
          result_count: number;
          searched_at: Date;
        }>(sql`
          select g.industry_id, i.name_vi as industry, g.query, g.engine, g.ok, g.error_code, g.result_count, g.searched_at
          from group_searches g join industries i on i.id = g.industry_id
          where g.searched_at > now() - make_interval(days => ${GROUP_REVIEW_DAYS})
            and (${industryId}::uuid is null or g.industry_id = ${industryId}::uuid)
          order by g.searched_at desc, g.id
          limit ${GROUP_SEARCHES_LISTED}`);
        return SystemGroupSearchList.parse({
          days: GROUP_REVIEW_DAYS,
          items: rows.map((r) => ({
            industryId: r.industry_id,
            industry: r.industry,
            query: r.query,
            engine: r.engine,
            ok: r.ok,
            errorCode: r.error_code,
            resultCount: r.result_count,
            searchedAt: iso(r.searched_at),
          })),
        });
      });
    },
  };
}
