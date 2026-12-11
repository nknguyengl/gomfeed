import { Inject, Injectable } from '@nestjs/common';
import type { ScoreCriteria, ServiceProfile } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import { POOL_DB, type PoolDb } from '../../../platform/db/with-pool.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { poolLlmCalls } from '../../collect/index.ts';
import type { LlmCallRecord } from '../../llm/index.ts';
import type { SearchFailureCode } from '../adapters/group-search-engines.ts';
import {
  GROUP_FEED_PROBES_PER_WEEK,
  GROUP_HUB_CAP,
  GROUP_INDUSTRY_CAP,
  GROUP_RESCORE_DAYS,
  GROUP_REVIEW_DAYS,
  GROUP_REVIEW_SAMPLE,
  GROUP_WAITING_DAYS,
  nextProbeAfter,
  scoreText,
  type ProbeFailure,
} from '../domain/group-rules.ts';

/** A probe holds its candidate this long; a probe that never finishes frees it afterwards. */
const PROBE_LEASE_MINUTES = 30;

/** What discovery reads of an industry: its shared fields only, never a workspace's. */
export interface DiscoveryIndustry {
  id: string;
  nameVi: string;
  nameEn: string;
  leadDefinition: string;
  scoreCriteria: ScoreCriteria;
  keywords: string[];
  profile: ServiceProfile;
  /** Picked by a workspace that is not deleted; false for a priority industry no workspace uses yet. */
  live: boolean;
}

export interface ProbeClaim {
  id: string;
  key: string;
  title: string | null;
  foundBy: 'search' | 'feed';
  foundIndustryId: string | null;
  probeCount: number;
}

/** One industry's measured sample of a probe: eligible or rejected (see `sampleVerdict`). */
export interface ProbeScore {
  industryId: string;
  buyerPosts: number;
  sampleSize: number;
  eligible: boolean;
}

export type ProbeOutcome =
  /** Not probed after all (the hub stopped, the model is unusable): due again at once. */
  | { kind: 'released'; calls?: readonly CallRecord[] }
  | { kind: 'failed'; failure: ProbeFailure; title: string | null; reason: string; industryId: string | null; calls?: readonly CallRecord[] }
  | { kind: 'name_filtered'; title: string; term: string; industryId: string | null }
  | { kind: 'duplicate'; title: string | null; canonical: string }
  | { kind: 'scored'; title: string | null; scores: readonly ProbeScore[]; calls: readonly CallRecord[]; promptVersion: string; model: string };

/** A model call made for discovery, and the industry it was about (null: several). */
export type CallRecord = LlmCallRecord & { industryId: string | null };

export interface Admission {
  industryId: string;
  key: string;
  title: string | null;
  buyerPosts: number;
  sampleSize: number;
  /** The discovery group it replaced in a full industry. */
  replaced: string | null;
}

export interface ReviewDue {
  candidateId: string;
  industryId: string;
  key: string;
  title: string | null;
}

export interface ReviewWindow {
  newPosts: number;
  /** Text of the window's posts, newest first, at most GROUP_REVIEW_SAMPLE. */
  texts: string[];
  readsFailing: boolean;
  lastErrorCode: string | null;
  leads: number;
}

export interface ReviewResult {
  due: ReviewDue;
  verdict: 'kept' | 'retired';
  reason: string;
  newPosts: number;
  leads: number;
  buyerPosts: number;
  sampleSize: number;
  promptVersion: string | null;
  model: string | null;
  calls: readonly CallRecord[];
}

type IndustryRow = {
  id: string;
  name_vi: string;
  name_en: string;
  lead_definition: string;
  score_criteria: ScoreCriteria;
  default_keywords: string[];
  default_service_profile: Partial<ServiceProfile>;
  live: boolean;
};

const industryOf = (r: IndustryRow): DiscoveryIndustry => ({
  id: r.id,
  nameVi: r.name_vi,
  nameEn: r.name_en,
  leadDefinition: r.lead_definition,
  scoreCriteria: r.score_criteria,
  keywords: r.default_keywords,
  profile: {
    services: r.default_service_profile.services ?? [],
    tone: r.default_service_profile.tone ?? '',
    notes: r.default_service_profile.notes ?? '',
    area: r.default_service_profile.area ?? '',
  },
  live: r.live,
});

/**
 * Discovery's reads and writes, all in the pool frame: candidates, their scores, the search
 * ledger, and the catalog through `lookup.admit_group_source` / `retire_group_source` only.
 */
@Injectable()
export class GroupStore {
  constructor(@Inject(POOL_DB) private readonly db: PoolDb) {}

  /**
   * The industries discovery works for, with their shared fields: approved, and picked by a
   * workspace that is not deleted (live) or made priority by the operator.
   */
  async discoveryIndustries(): Promise<DiscoveryIndustry[]> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<IndustryRow>(sql`
        select i.id, i.name_vi, i.name_en, i.lead_definition, i.score_criteria, i.default_keywords, i.default_service_profile, l.live
        from industries i join lookup.discovery_industries() l on l.industry_id = i.id order by i.id`);
      return rows.map(industryOf);
    });
  }

  /** Probes started in the last 24 hours. */
  async probesToday(): Promise<number> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from group_candidates where last_probed_at > now() - interval '1 day'`);
      return rows[0]?.n ?? 0;
    });
  }

  /**
   * The candidate due for a probe longest, held for PROBE_LEASE_MINUTES. A candidate from an
   * account feed that was never probed waits while GROUP_FEED_PROBES_PER_WEEK of them had their
   * first probe this week.
   */
  async claimProbe(): Promise<ProbeClaim | null> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{
        id: string;
        group_key: string;
        title: string | null;
        found_by: 'search' | 'feed';
        found_industry_id: string | null;
        probe_count: number;
      }>(sql`
        with feed_week as (
          select count(*)::int as n from group_candidates
          where found_by = 'feed' and probe_count = 1 and last_probed_at > now() - interval '7 days')
        update group_candidates c set next_probe_at = now() + make_interval(mins => ${PROBE_LEASE_MINUTES})
        where c.id = (
          select d.id from group_candidates d
          where d.next_probe_at <= now()
            and not (d.found_by = 'feed' and d.probe_count = 0 and (select n from feed_week) >= ${GROUP_FEED_PROBES_PER_WEEK})
          order by d.next_probe_at, d.created_at
          limit 1
          for update skip locked)
        returning c.id, c.group_key, c.title, c.found_by, c.found_industry_id, c.probe_count`);
      const r = rows[0];
      return r
        ? { id: r.id, key: r.group_key, title: r.title, foundBy: r.found_by, foundIndustryId: r.found_industry_id, probeCount: r.probe_count }
        : null;
    });
  }

  /** Whether the key is a candidate already or listed in any industry's catalog. */
  async knownKey(key: string): Promise<boolean> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ known: boolean }>(sql`
        select exists (select 1 from group_candidates where channel = 'facebook' and group_key = ${key})
            or exists (select 1 from lookup.catalog_groups() where group_key = ${key}) as known`);
      return rows[0]?.known ?? false;
    });
  }

  /**
   * Of the industries, those the pair may be scored for now: live, the group not listed in the
   * industry's catalog, and no measured rejection or retirement of the pair in the last
   * GROUP_RESCORE_DAYS. A probe that failed (unreadable, too few posts) measured nothing and does
   * not hold its retry back.
   */
  async scorableIndustries(candidateId: string, key: string, industryIds: readonly string[]): Promise<string[]> {
    if (industryIds.length === 0) return [];
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select l.industry_id as id from lookup.discovery_industries() l
        where l.industry_id = any(${sql.param([...industryIds])}::uuid[])
          and not exists (select 1 from lookup.catalog_groups() g where g.industry_id = l.industry_id and g.group_key = ${key})
          and not exists (
            select 1 from group_candidate_scores s
            where s.candidate_id = ${candidateId} and s.industry_id = l.industry_id
              and (s.verdict = 'retired' or (s.verdict = 'rejected' and s.sample_size > 0))
              and s.scored_at > now() - make_interval(days => ${GROUP_RESCORE_DAYS}))
        order by l.industry_id`);
      return rows.map((r) => r.id);
    });
  }

  /**
   * Ends a probe in one pool transaction: the candidate's state and next probe, its score rows and
   * model calls, and the admission of each eligible score. Returns the admissions made.
   */
  async finishProbe(claim: ProbeClaim, outcome: ProbeOutcome): Promise<Admission[]> {
    return this.db.withPool(async (tx) => {
      const id = claim.id;
      switch (outcome.kind) {
        case 'released':
          await tx.execute(sql`update group_candidates set next_probe_at = now() where id = ${id}`);
          await recordCalls(tx, outcome.calls ?? []);
          return [];
        case 'failed': {
          const probeCount = claim.probeCount + 1;
          const next = nextProbeAfter(outcome.failure, probeCount, new Date());
          await tx.execute(sql`
            update group_candidates
            set state = ${outcome.failure}, title = coalesce(${outcome.title}, title), probe_count = ${probeCount},
                last_probed_at = now(), next_probe_at = ${next?.toISOString() ?? null}
            where id = ${id}`);
          if (outcome.industryId) await insertScore(tx, id, outcome.industryId, { sampleSize: 0, buyerPosts: 0, verdict: 'rejected', reason: outcome.reason });
          await recordCalls(tx, outcome.calls ?? []);
          return [];
        }
        case 'name_filtered':
          await tx.execute(sql`
            update group_candidates
            set state = 'name_filtered', title = ${outcome.title}, probe_count = probe_count + 1, last_probed_at = now(), next_probe_at = null
            where id = ${id}`);
          if (outcome.industryId) {
            await insertScore(tx, id, outcome.industryId, { sampleSize: 0, buyerPosts: 0, verdict: 'rejected', reason: `name: ${outcome.term}` });
          }
          return [];
        case 'duplicate':
          await tx.execute(sql`
            update group_candidates
            set state = 'duplicate', title = coalesce(${outcome.title}, title), probe_count = probe_count + 1,
                last_probed_at = now(), next_probe_at = null
            where id = ${id}`);
          return [];
        case 'scored': {
          await tx.execute(sql`
            update group_candidates
            set state = 'probed', title = coalesce(${outcome.title}, title), probe_count = probe_count + 1,
                last_probed_at = now(), next_probe_at = null
            where id = ${id}`);
          await recordCalls(tx, outcome.calls);
          const admissions: Admission[] = [];
          for (const score of outcome.scores) {
            const meta = { promptVersion: outcome.promptVersion, model: outcome.model };
            if (!score.eligible) {
              await insertScore(tx, id, score.industryId, { ...score, verdict: 'rejected', reason: scoreText(score.buyerPosts, score.sampleSize), ...meta });
              continue;
            }
            const admitted = await admit(tx, { candidateId: id, key: claim.key, title: outcome.title ?? claim.title, ...score }, meta);
            if (admitted) admissions.push(admitted);
          }
          return admissions;
        }
      }
    });
  }

  /**
   * Eligible groups that found their industry full, admitted now that it has room: per industry
   * with room, the best of those scored in the last GROUP_WAITING_DAYS whose latest verdict is
   * still `over_capacity`, while the hub-wide cap allows.
   */
  async admitWaiting(): Promise<Admission[]> {
    return this.db.withPool(async (tx) => {
      await lockAdmissions(tx);
      const { rows } = await tx.execute<{
        candidate_id: string;
        industry_id: string;
        group_key: string;
        title: string | null;
        buyer_posts: number;
        sample_size: number;
        prompt_version: string | null;
        model: string | null;
      }>(sql`
        with latest as (
          select distinct on (s.candidate_id, s.industry_id) s.*
          from group_candidate_scores s
          order by s.candidate_id, s.industry_id, s.scored_at desc, s.id desc)
        select l.candidate_id, l.industry_id, c.group_key, c.title, l.buyer_posts, l.sample_size, l.prompt_version, l.model
        from latest l
        join group_candidates c on c.id = l.candidate_id
        where l.verdict = 'over_capacity' and l.scored_at > now() - make_interval(days => ${GROUP_WAITING_DAYS})
          and l.industry_id in (select industry_id from lookup.discovery_industries())
          and not exists (select 1 from lookup.catalog_groups() g where g.industry_id = l.industry_id and g.group_key = c.group_key)
        order by l.buyer_posts::float / l.sample_size desc, l.scored_at`);
      const admissions: Admission[] = [];
      for (const r of rows) {
        const counts = await discoveryCounts(tx, r.industry_id);
        if (counts.hub >= GROUP_HUB_CAP) break;
        if (counts.industry >= GROUP_INDUSTRY_CAP) continue;
        const note = `auto: ${scoreText(r.buyer_posts, r.sample_size)} (waited for room)`;
        if (!(await admitSource(tx, r.industry_id, r.group_key, note))) continue;
        await insertScore(tx, r.candidate_id, r.industry_id, {
          sampleSize: r.sample_size,
          buyerPosts: r.buyer_posts,
          verdict: 'admitted',
          reason: `${scoreText(r.buyer_posts, r.sample_size)}, admitted when the industry had room`,
          promptVersion: r.prompt_version,
          model: r.model,
        });
        admissions.push({ industryId: r.industry_id, key: r.group_key, title: r.title, buyerPosts: r.buyer_posts, sampleSize: r.sample_size, replaced: null });
      }
      return admissions;
    });
  }

  /** Enabled discovery rows whose last admission or review is GROUP_REVIEW_DAYS old, oldest first. */
  async dueReviews(limit: number): Promise<ReviewDue[]> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ candidate_id: string; industry_id: string; group_key: string; title: string | null }>(sql`
        select c.id as candidate_id, g.industry_id, g.group_key, c.title
        from lookup.catalog_groups() g
        join group_candidates c on c.channel = 'facebook' and c.group_key = g.group_key
        cross join lateral (
          select max(s.scored_at) as at from group_candidate_scores s
          where s.candidate_id = c.id and s.industry_id = g.industry_id and s.verdict in ('admitted', 'kept')) last
        where g.created_by = 'discovery' and g.enabled
          and (last.at is null or last.at < now() - make_interval(days => ${GROUP_REVIEW_DAYS}))
        order by last.at nulls first, g.industry_id, g.group_key
        limit ${limit}`);
      return rows.map((r) => ({ candidateId: r.candidate_id, industryId: r.industry_id, key: r.group_key, title: r.title }));
    });
  }

  /** What the group's pool feed brought in the review window, and the leads its system sources gave. */
  async reviewWindow(due: ReviewDue): Promise<ReviewWindow> {
    return this.db.withPool(async (tx) => {
      const params = JSON.stringify({ group: due.key });
      const feed = await tx.execute<{ fail_count: number; last_error_code: string | null }>(sql`
        select fail_count, last_error_code from pool_feeds
        where channel = 'facebook' and action = 'group' and params = ${params}::jsonb`);
      const posts = await tx.execute<{ n: number; texts: string[] | null }>(sql`
        select count(*)::int as n,
               (array_agg(i.text order by f.first_seen_at desc, i.id) filter (where btrim(i.text) <> ''))[1:${GROUP_REVIEW_SAMPLE}] as texts
        from pool_item_feeds f
        join pool_feeds d on d.id = f.feed_id and d.channel = 'facebook' and d.action = 'group' and d.params = ${params}::jsonb
        join pool_items i on i.id = f.pool_item_id
        where f.first_seen_at > now() - make_interval(days => ${GROUP_REVIEW_DAYS})`);
      const leads = await tx.execute<{ n: number }>(sql`
        select lookup.group_feed_leads(${due.industryId}::uuid, ${due.key}, now() - make_interval(days => ${GROUP_REVIEW_DAYS})) as n`);
      const f = feed.rows[0];
      return {
        newPosts: posts.rows[0]?.n ?? 0,
        texts: posts.rows[0]?.texts ?? [],
        readsFailing: (f?.fail_count ?? 0) > 0,
        lastErrorCode: f?.last_error_code ?? null,
        leads: leads.rows[0]?.n ?? 0,
      };
    });
  }

  /** The review row, and the retirement when the verdict is `retired`, in one pool transaction. */
  async finishReview(result: ReviewResult): Promise<void> {
    await this.db.withPool(async (tx) => {
      await recordCalls(tx, result.calls);
      await insertScore(tx, result.due.candidateId, result.due.industryId, {
        kind: 'review',
        sampleSize: result.sampleSize,
        buyerPosts: result.buyerPosts,
        newPosts: result.newPosts,
        leads: result.leads,
        verdict: result.verdict,
        reason: result.reason,
        promptVersion: result.promptVersion,
        model: result.model,
      });
      if (result.verdict === 'retired') await retireSource(tx, result.due.industryId, result.due.key, `auto: retired, ${result.reason}`);
    });
  }

  /** Score rows of the last `days` days, for the weekly summary and the operator report. */
  async recentVerdicts(days: number): Promise<{ verdict: string; kind: string; industry: string; key: string; title: string | null; reason: string }[]> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ verdict: string; kind: string; industry: string; group_key: string; title: string | null; reason: string }>(sql`
        select s.verdict, s.kind, i.name_vi as industry, c.group_key, c.title, s.reason
        from group_candidate_scores s
        join group_candidates c on c.id = s.candidate_id
        join industries i on i.id = s.industry_id
        where s.scored_at > now() - make_interval(days => ${days})
        order by i.name_vi, s.scored_at`);
      return rows.map((r) => ({ verdict: r.verdict, kind: r.kind, industry: r.industry, key: r.group_key, title: r.title, reason: r.reason }));
    });
  }

  // --- Web search and account feeds -------------------------------------------------------------

  /**
   * The industry whose search is due: an operator asked for it, or it was never searched or last
   * searched GROUP_REVIEW_DAYS ago. Asked-for first, then live industries before priority ones no
   * workspace uses yet, each the longest unsearched first. Without `warmup`, only live industries.
   */
  async industryDueForSearch(warmup: boolean): Promise<DiscoveryIndustry | null> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<IndustryRow>(sql`
        select i.id, i.name_vi, i.name_en, i.lead_definition, i.score_criteria, i.default_keywords, i.default_service_profile, l.live
        from industries i
        join lookup.discovery_industries() l on l.industry_id = i.id
        left join group_discovery_industries d on d.industry_id = i.id
        where (l.live or ${warmup})
          and (d.requested_at is not null or d.last_searched_at is null
           or d.last_searched_at < now() - make_interval(days => ${GROUP_REVIEW_DAYS}))
        order by d.requested_at nulls last, l.live desc, d.last_searched_at nulls first, i.id
        limit 1`);
      return rows[0] ? industryOf(rows[0]) : null;
    });
  }

  /** The industry, when discovery works for it (live or priority, see `discoveryIndustries`); null otherwise. */
  async discoveryIndustry(industryId: string): Promise<DiscoveryIndustry | null> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<IndustryRow>(sql`
        select i.id, i.name_vi, i.name_en, i.lead_definition, i.score_criteria, i.default_keywords, i.default_service_profile, l.live
        from industries i
        join lookup.discovery_industries() l on l.industry_id = i.id
        where i.id::text = ${industryId}`);
      return rows[0] ? industryOf(rows[0]) : null;
    });
  }

  /** Queries sent in the last 7 days, all industries and engines. */
  async searchesThisWeek(): Promise<number> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from group_searches where searched_at > now() - interval '7 days'`);
      return rows[0]?.n ?? 0;
    });
  }

  /** Queries sent in the last 7 days for priority industries no workspace uses yet. */
  async warmupSearchesThisWeek(): Promise<number> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from group_searches s
        join lookup.discovery_industries() l on l.industry_id = s.industry_id and not l.live
        where s.searched_at > now() - interval '7 days'`);
      return rows[0]?.n ?? 0;
    });
  }

  /** Engines that answered with a block in the last 24 hours. */
  async blockedEngines(): Promise<Set<string>> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ engine: string }>(sql`
        select distinct engine from group_searches where error_code = 'RATE_LIMITED' and searched_at > now() - interval '1 day'`);
      return new Set(rows.map((r) => r.engine));
    });
  }

  /** The industry's queries that were answered in the last 30 days (case-insensitive). */
  async recentQueries(industryId: string): Promise<Set<string>> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ query: string }>(sql`
        select distinct lower(query) as query from group_searches
        where industry_id = ${industryId} and ok and searched_at > now() - interval '30 days'`);
      return new Set(rows.map((r) => r.query));
    });
  }

  async recordSearch(row: { industryId: string; query: string; engine: string; resultCount: number; ok: boolean; errorCode: SearchFailureCode | null }): Promise<void> {
    await this.db.withPool(async (tx) => {
      await tx.execute(sql`
        insert into group_searches (industry_id, query, engine, result_count, ok, error_code)
        values (${row.industryId}, ${row.query}, ${row.engine}, ${row.resultCount}, ${row.ok}, ${row.errorCode})`);
    });
  }

  async recordCalls(calls: readonly CallRecord[]): Promise<void> {
    if (calls.length === 0) return;
    await this.db.withPool((tx) => recordCalls(tx, calls));
  }

  /** The industry's weekly search is done (or given up): due again in GROUP_REVIEW_DAYS. */
  async markSearched(industryId: string): Promise<void> {
    await this.db.withPool(async (tx) => {
      await tx.execute(sql`
        insert into group_discovery_industries (industry_id, last_searched_at, requested_at) values (${industryId}, now(), null)
        on conflict (industry_id) do update set last_searched_at = now(), requested_at = null`);
    });
  }

  /** An operator asks for the industry's search on the next run. False when it is not live. */
  async requestSearch(industryId: string): Promise<boolean> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        insert into group_discovery_industries (industry_id, requested_at)
        select l.industry_id, now() from lookup.discovery_industries() l where l.industry_id = ${industryId}
        on conflict (industry_id) do update set requested_at = now()
        returning industry_id as id`);
      return rows.length > 0;
    });
  }

  /**
   * New candidates. A key already a candidate is skipped; a key already listed in any catalog is
   * stored as `duplicate` and never probed. Returns how many were added to the probe queue.
   */
  async addCandidates(keys: readonly string[], found: { by: 'search'; industryId: string } | { by: 'feed' }): Promise<number> {
    if (keys.length === 0) return 0;
    return this.db.withPool(async (tx) => {
      const industryId = found.by === 'search' ? found.industryId : null;
      const { rows } = await tx.execute<{ state: string }>(sql`
        insert into group_candidates (channel, group_key, found_by, found_industry_id, state, next_probe_at)
        select 'facebook', k.key, ${found.by}, ${industryId}::uuid,
               case when g.listed then 'duplicate' else 'new' end,
               case when g.listed then null else now() end
        from unnest(${sql.param([...new Set(keys)])}::text[]) as k(key)
        cross join lateral (select exists (select 1 from lookup.catalog_groups() c where c.group_key = k.key) as listed) g
        on conflict (channel, group_key) do nothing
        returning state`);
      return rows.filter((r) => r.state === 'new').length;
    });
  }

  /** Group keys seen in account feeds since `since` (keys only; see `lookup.feed_seen_groups`). */
  async feedSeenGroups(since: Date): Promise<string[]> {
    return this.db.withPool(async (tx) => {
      const { rows } = await tx.execute<{ group_key: string }>(sql`select group_key from lookup.feed_seen_groups(${since.toISOString()}::timestamptz)`);
      return rows.map((r) => r.group_key);
    });
  }
}

async function recordCalls(tx: Tx, calls: readonly CallRecord[]): Promise<void> {
  if (calls.length > 0) await tx.insert(poolLlmCalls).values([...calls]);
}

interface ScoreRow {
  kind?: 'probe' | 'review';
  sampleSize: number;
  buyerPosts: number;
  newPosts?: number | null;
  leads?: number | null;
  verdict: 'admitted' | 'rejected' | 'kept' | 'retired' | 'over_capacity';
  reason: string;
  promptVersion?: string | null;
  model?: string | null;
}

async function insertScore(tx: Tx, candidateId: string, industryId: string, row: ScoreRow): Promise<void> {
  await tx.execute(sql`
    insert into group_candidate_scores
      (candidate_id, industry_id, kind, sample_size, buyer_posts, new_posts, leads, verdict, reason, prompt_version, model)
    values (${candidateId}, ${industryId}, ${row.kind ?? 'probe'}, ${row.sampleSize}, ${row.buyerPosts}, ${row.newPosts ?? null},
            ${row.leads ?? null}, ${row.verdict}, ${row.reason}, ${row.promptVersion ?? null}, ${row.model ?? null})`);
}

/** Admissions and capacity replacements run one at a time across the hub. */
async function lockAdmissions(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('group-discovery-admission'))`);
}

async function discoveryCounts(tx: Tx, industryId: string): Promise<{ industry: number; hub: number }> {
  const { rows } = await tx.execute<{ industry: number; hub: number }>(sql`
    select count(*) filter (where industry_id = ${industryId})::int as industry, count(*)::int as hub
    from lookup.catalog_groups() where created_by = 'discovery' and enabled`);
  return { industry: rows[0]?.industry ?? 0, hub: rows[0]?.hub ?? 0 };
}

async function admitSource(tx: Tx, industryId: string, key: string, note: string): Promise<boolean> {
  const { rows } = await tx.execute<{ ok: boolean }>(sql`select lookup.admit_group_source(${industryId}::uuid, ${key}, ${note}) as ok`);
  return rows[0]?.ok ?? false;
}

async function retireSource(tx: Tx, industryId: string, key: string, note: string): Promise<boolean> {
  const { rows } = await tx.execute<{ ok: boolean }>(sql`select lookup.retire_group_source(${industryId}::uuid, ${key}, ${note}) as ok`);
  return rows[0]?.ok ?? false;
}

/**
 * Admits an eligible group. In a full industry it replaces the enabled discovery group with the
 * lowest latest buyer rate when its own rate is higher; otherwise, and when the hub is full, it
 * is recorded as `over_capacity` and may be admitted later (`admitWaiting`).
 */
async function admit(
  tx: Tx,
  group: { candidateId: string; key: string; title: string | null; industryId: string; buyerPosts: number; sampleSize: number },
  meta: { promptVersion: string; model: string },
): Promise<Admission | null> {
  await lockAdmissions(tx);
  const score = scoreText(group.buyerPosts, group.sampleSize);
  const rate = group.buyerPosts / group.sampleSize;
  const counts = await discoveryCounts(tx, group.industryId);
  let replaced: { key: string; candidateId: string } | null = null;
  if (counts.industry >= GROUP_INDUSTRY_CAP) {
    const lowest = await lowestGroup(tx, group.industryId);
    if (!lowest || lowest.rate >= rate) {
      await insertScore(tx, group.candidateId, group.industryId, { ...group, verdict: 'over_capacity', reason: `${score}, industry full`, ...meta });
      return null;
    }
    replaced = lowest;
  } else if (counts.hub >= GROUP_HUB_CAP) {
    await insertScore(tx, group.candidateId, group.industryId, { ...group, verdict: 'over_capacity', reason: `${score}, hub full`, ...meta });
    return null;
  }
  if (!(await admitSource(tx, group.industryId, group.key, `auto: ${score}`))) {
    await insertScore(tx, group.candidateId, group.industryId, { ...group, verdict: 'rejected', reason: `${score}, already in the catalog`, ...meta });
    return null;
  }
  // The weaker group goes only once the new one is in, so a failed admission leaves the industry as it was.
  if (replaced) {
    await retireSource(tx, group.industryId, replaced.key, `auto: replaced by ${group.key} (${score})`);
    await insertScore(tx, replaced.candidateId, group.industryId, {
      kind: 'review',
      sampleSize: 0,
      buyerPosts: 0,
      verdict: 'retired',
      reason: `replaced by ${group.key} (${score})`,
    });
  }
  await insertScore(tx, group.candidateId, group.industryId, { ...group, verdict: 'admitted', reason: score, ...meta });
  return { industryId: group.industryId, key: group.key, title: group.title, buyerPosts: group.buyerPosts, sampleSize: group.sampleSize, replaced: replaced?.key ?? null };
}

/** The industry's enabled discovery group with the lowest latest measured buyer rate. */
async function lowestGroup(tx: Tx, industryId: string): Promise<{ candidateId: string; key: string; rate: number } | null> {
  const { rows } = await tx.execute<{ candidate_id: string; group_key: string; rate: number }>(sql`
    select c.id as candidate_id, g.group_key, coalesce(m.rate, 0)::float as rate
    from lookup.catalog_groups() g
    join group_candidates c on c.channel = 'facebook' and c.group_key = g.group_key
    left join lateral (
      select s.buyer_posts::float / s.sample_size as rate from group_candidate_scores s
      where s.candidate_id = c.id and s.industry_id = g.industry_id and s.sample_size > 0
      order by s.scored_at desc, s.id desc limit 1) m on true
    where g.industry_id = ${industryId} and g.created_by = 'discovery' and g.enabled
    order by rate, g.group_key
    limit 1`);
  const r = rows[0];
  return r ? { candidateId: r.candidate_id, key: r.group_key, rate: r.rate } : null;
}
