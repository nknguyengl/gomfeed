import { Inject, Injectable } from '@nestjs/common';
import type { RuntimeConfig } from '../../../platform/config.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HUB_CONFIG, LOGGER, type GroupSearchRunner } from '../../../platform/nest/tokens.ts';
import { callModel, LlmRouter, zodReply } from '../../llm/index.ts';
import type { GroupSearchEngine } from '../adapters/group-search-engines.ts';
import { GROUP_QUERIES_PROMPT, GROUP_QUERIES_SCHEMA, GroupQueriesReply, groupQueriesMessages } from '../domain/group-prompts.ts';
import { GroupNotices } from './group-notices.ts';
import { GroupStore, type DiscoveryIndustry } from './group-store.ts';

/** The search engines, tried in order for each query. */
export const GROUP_SEARCH_ENGINES = Symbol('GROUP_SEARCH_ENGINES');
/** Waits between search requests (tests: no wait). */
export const SEARCH_PAUSE = Symbol('SEARCH_PAUSE');
export type SearchPause = (ms: number) => Promise<void>;

/** Search requests across all industries and engines in 7 days at most. */
export const SEARCH_REQUESTS_PER_WEEK = 120;
/**
 * Of those, requests for priority industries no workspace uses yet at most: live industries, whose
 * workspaces wait for groups, keep the rest.
 */
export const SEARCH_WARMUP_PER_WEEK = 40;
/** At least this long between two search requests. */
export const SEARCH_SPACING_MS = 10_000;
/** The account-feed intake runs this often, over this many days of feeds. */
const FEED_INTAKE_MS = 86_400_000;
const FEED_WINDOW_MS = 8 * 86_400_000;
/** One "every engine refuses" notice a day at most. */
const BLOCKED_NOTICE_MS = 86_400_000;

export const sleep: SearchPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface FindRunSummary {
  feedKeys: number;
  industryId: string | null;
  queries: number;
  added: number;
  /** Every engine refused: the industry's run stops and is retried after the block. */
  blocked: boolean;
}

/**
 * `discovery.find-tick` (hourly): once a day, the group keys seen in account feeds become
 * candidates; then one live or priority industry whose weekly search is due gets buyer-side queries from the
 * hub's model and runs them on the search engines in order, within a weekly request budget (a
 * priority industry no workspace uses yet, within its share of it). Found keys
 * become candidates of that industry. One run in flight. The back office can start one industry's
 * run now (`runNow`), outside the weekly budget.
 */
@Injectable()
export class GroupFinder implements GroupSearchRunner {
  private inFlight: Promise<FindRunSummary> | null = null;
  private lastFeedIntake = Number.NEGATIVE_INFINITY;
  private lastRequest = Number.NEGATIVE_INFINITY;
  private lastBlockedNotice = Number.NEGATIVE_INFINITY;
  private closing = false;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL' | 'GROUP_DISCOVERY'>,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(GROUP_SEARCH_ENGINES) private readonly engines: readonly GroupSearchEngine[],
    @Inject(SEARCH_PAUSE) private readonly pause: SearchPause,
    private readonly router: LlmRouter,
    private readonly store: GroupStore,
    private readonly notices: GroupNotices,
  ) {}

  /** Starts a run unless one is in flight; resolves with the run's summary once it is done. */
  async tick(now = Date.now()): Promise<FindRunSummary | null> {
    if (!this.config.GROUP_DISCOVERY || !this.config.POOL || this.closing || this.inFlight) return null;
    this.inFlight = this.run(now).finally(() => {
      this.inFlight = null;
    });
    try {
      return await this.inFlight;
    } catch (err) {
      this.logger.error({ err }, 'discovery: find run failed');
      return null;
    }
  }

  async unavailable(): Promise<'off' | 'busy' | 'blocked' | null> {
    if (!this.config.GROUP_DISCOVERY || !this.config.POOL || this.closing) return 'off';
    if (this.inFlight) return 'busy';
    const blocked = await this.store.blockedEngines();
    return this.engines.some((e) => !blocked.has(e.name)) ? null : 'blocked';
  }

  /** Starts the live or priority industry's run without waiting for it; the weekly budget does not apply to it. */
  async runNow(industryId: string, now = Date.now()): Promise<boolean> {
    if ((await this.unavailable()) !== null) return false;
    const industry = await this.store.discoveryIndustry(industryId);
    if (!industry || this.inFlight || this.closing) return false;
    this.inFlight = this.run(now, industry).finally(() => {
      this.inFlight = null;
    });
    this.inFlight.catch((err: unknown) => this.logger.error({ err, industryId }, 'discovery: manual find run failed'));
    return true;
  }

  stop(): void {
    this.closing = true;
  }

  async idle(): Promise<void> {
    while (this.inFlight) await this.inFlight.catch(() => undefined);
  }

  /** `forced`: the industry an operator started now, searched whether due or not and outside the budget. */
  private async run(now: number, forced?: DiscoveryIndustry): Promise<FindRunSummary> {
    const summary: FindRunSummary = { feedKeys: 0, industryId: null, queries: 0, added: 0, blocked: false };
    if (now - this.lastFeedIntake >= FEED_INTAKE_MS) {
      const keys = await this.store.feedSeenGroups(new Date(now - FEED_WINDOW_MS));
      summary.feedKeys = await this.store.addCandidates(keys, { by: 'feed' });
      this.lastFeedIntake = now;
      if (summary.feedKeys > 0) this.logger.info({ added: summary.feedKeys }, 'discovery: groups from account feeds');
    }

    const blocked = await this.store.blockedEngines();
    let usable = this.engines.filter((e) => !blocked.has(e.name));
    if (usable.length === 0) {
      summary.blocked = true;
      this.allBlocked(now);
      return summary;
    }
    const weekLeft = forced ? Number.POSITIVE_INFINITY : SEARCH_REQUESTS_PER_WEEK - (await this.store.searchesThisWeek());
    if (weekLeft <= 0) return summary;
    const warmupLeft = forced ? Number.POSITIVE_INFINITY : SEARCH_WARMUP_PER_WEEK - (await this.store.warmupSearchesThisWeek());
    const industry = forced ?? (await this.store.industryDueForSearch(warmupLeft > 0));
    if (!industry) return summary;
    // A priority industry no workspace uses yet searches within its own share of the week.
    const budget = industry.live ? weekLeft : Math.min(weekLeft, warmupLeft);
    summary.industryId = industry.id;
    const queries = await this.queries(industry);
    if (!queries) return summary;
    const asked = await this.store.recentQueries(industry.id);
    let requests = 0;
    for (const query of queries.filter((q) => !asked.has(q))) {
      if (this.closing || requests >= budget) return summary;
      for (const engine of usable) {
        if (this.closing) return summary;
        await this.spaced();
        requests++;
        const answer = await engine.search(query);
        await this.store.recordSearch({
          industryId: industry.id,
          query,
          engine: engine.name,
          resultCount: answer.ok ? answer.keys.length : 0,
          ok: answer.ok,
          errorCode: answer.ok ? null : answer.code,
        });
        if (answer.ok) {
          summary.queries++;
          summary.added += await this.store.addCandidates(answer.keys, { by: 'search', industryId: industry.id });
          break;
        }
        this.logger.warn({ engine: engine.name, code: answer.code, message: answer.message }, 'discovery: search failed');
        if (answer.code === 'RATE_LIMITED') usable = usable.filter((e) => e !== engine);
        if (requests >= budget) break;
      }
      if (usable.length === 0) {
        summary.blocked = true;
        this.allBlocked(now);
        return summary;
      }
    }
    await this.store.markSearched(industry.id);
    this.logger.info({ industryId: industry.id, queries: summary.queries, added: summary.added, manual: forced !== undefined }, 'discovery: industry searched');
    return summary;
  }

  /** The industry's queries from the hub's model, or null when the model gave none. */
  private async queries(industry: DiscoveryIndustry): Promise<string[] | null> {
    const routed = this.router.forHub('suggest_industry');
    if (!routed) return null;
    const messages = groupQueriesMessages({
      nameVi: industry.nameVi,
      leadDefinition: industry.leadDefinition,
      services: industry.profile.services,
      keywords: industry.keywords,
    });
    const result = await callModel(routed, {
      task: 'suggest_industry',
      promptVersion: GROUP_QUERIES_PROMPT,
      request: {
        messages: [
          { role: 'system', content: messages.system },
          { role: 'user', content: messages.user },
        ],
        schema: GROUP_QUERIES_SCHEMA,
        schemaName: 'group_queries',
        effort: 'low',
      },
      parse: zodReply(GroupQueriesReply),
    });
    await this.store.recordCalls([{ ...result.record, industryId: industry.id }]);
    if (!result.ok) {
      this.logger.warn({ industryId: industry.id, code: result.code }, 'discovery: no search queries from the model');
      return null;
    }
    return result.value.queries.length > 0 ? result.value.queries : null;
  }

  private async spaced(): Promise<void> {
    const wait = this.lastRequest + SEARCH_SPACING_MS - Date.now();
    if (wait > 0) await this.pause(wait);
    this.lastRequest = Date.now();
  }

  private allBlocked(now: number): void {
    if (now - this.lastBlockedNotice < BLOCKED_NOTICE_MS) return;
    this.lastBlockedNotice = now;
    this.notices.send(
      'Discovery: mọi công cụ tìm kiếm đang chặn hub (trang thử thách, HTTP 202/403/429, hoặc Serper sai key/hết credit). ' +
        'Tìm nhóm theo ngành tạm dừng và tự thử lại sau 24 giờ; nhóm từ feed tài khoản vẫn được nhận.',
    );
  }
}
