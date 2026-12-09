import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_LEAD_SETTINGS,
  INDUSTRY_SUGGESTIONS_PER_DAY,
  type Industry,
  type IndustryProfile,
  type IndustrySuggestion,
  type LeadSettings,
  type SiteRead,
  type SiteReadProblem,
  type SuggestIndustryRequest,
} from '@gomfeed/contracts';
import { desc, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../platform/logger.ts';
import { canonicalJson } from '../../../platform/canonical-json.ts';
import { TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { signal } from '../../../platform/signals.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { HUB_CONFIG, LOGGER, OPS_NOTIFIER } from '../../../platform/nest/tokens.ts';
import type { OpsNotifier } from '../../../platform/ops-notifier.ts';
import { addSuggestedSources, industryCatalogSources, items, type SystemSourceSpec } from '../../collect/system.ts';
import { seedFromPool } from '../../collect/index.ts';
import { callModel, llmCallsSince, type LlmCallRecord, LlmRouter, recordLlmCalls, type RoutedModel, zodReply } from '../../llm/index.ts';
import { checkedSources } from './suggested-sources.ts';
import { SUGGEST_POST_CHARS, SUGGEST_POSTS, SUGGEST_PROMPT_VERSION, SUGGEST_SCHEMA, SuggestReply, suggestMessages } from './industry-prompt.ts';
import { leadSettings } from '../schema.ts';
import { addAutoIndustry, pickableIndustries } from './industry-catalog.ts';
import { readLeadSettings } from './lead-settings.ts';
import { SITE_READER, type SiteReader } from './site-reader.ts';
import { checkSiteUrl } from '../domain/site-text.ts';
import { draftReporter, type SuggestProgress } from './suggest-progress.ts';
import { ownerKey, type SuggestOwner, SuggestRuns } from './suggest-runs.ts';
import { UserSuggestStore } from './user-suggest-store.ts';
import { vietnamDay } from '../domain/vietnam-day.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Where a suggestion's limits, model, posts and ledger come from: its workspace, or its user before one exists. */
/** Catalog sources by kind, for a suggestion's answer: counts only, never a key. */
function countKinds(sources: readonly SystemSourceSpec[]): IndustrySuggestion['catalogKinds'] {
  const counts = new Map<string, { channel: SystemSourceSpec['channel']; action: string; count: number }>();
  for (const { channel, action } of sources) {
    const kind = counts.get(`${channel}.${action}`) ?? { channel, action, count: 0 };
    kind.count++;
    counts.set(`${channel}.${action}`, kind);
  }
  return [...counts.values()];
}

interface SuggestScope {
  /** Checks the limits and gathers what the prompt reads; throws a refusal. */
  prepare(): Promise<{ routed: RoutedModel; posts: string[]; catalog: Industry[] }>;
  /** Right before the model call, once it is certain. */
  beforeCall(): Promise<void>;
  record(record: LlmCallRecord): Promise<void>;
  catalogSources(industryId: string): Promise<SystemSourceSpec[]>;
}
/**
 * Links a workspace may have read in a day, read or not: a failed read costs Firecrawl credits
 * but no model call, so the suggestion limit alone would not bound it.
 */
export const SITE_READS_PER_DAY = 20;

/**
 * Suggestions the whole hub answers in a day for users without a workspace yet, on its own
 * model: the bound on what the first-run wizard can cost, whatever the number of accounts.
 */
export const USER_SUGGESTIONS_HUB_DAILY = 500;

const DESCRIPTION_ONLY: SiteRead = { kind: 'description', url: null, pages: 0, chars: 0, problem: null };

/** The 422 message when a link could not be read and there is no description to fall back on. */
const PROBLEM_MESSAGES: Record<SiteReadProblem, string> = {
  URL_BLOCKED: 'This link cannot be read; give a public website or fanpage, or describe the business',
  UNREACHABLE: 'The site did not answer; check the link, or describe the business',
  NOT_HTML: 'The link is a file, not a web page; give the home page, or describe the business',
  TOO_LITTLE_TEXT: 'The page has too little text; describe the business',
  READER_UNAVAILABLE: 'Links cannot be read right now; try again later, or describe the business',
};

/**
 * `POST /api/w/:ws/industries/suggest` and `POST /api/w/:ws/industries`: a model reads what the
 * member says the business does, the workspace's recent posts and the catalog, and names a catalog
 * industry or drafts a new one; the member confirms, and a new one joins the catalog at once.
 */
@Injectable()
export class IndustrySuggester {
  constructor(
    private readonly tenant: TenantTx,
    private readonly router: LlmRouter,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(SITE_READER) private readonly reader: SiteReader | null,
    private readonly runs: SuggestRuns,
    @Inject(OPS_NOTIFIER) private readonly notifier: OpsNotifier,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL' | 'HUB_SUGGEST_PER_USER_PER_DAY'>,
    private readonly userStore: UserSuggestStore,
  ) {}

  /**
   * Workspaces and users with a suggestion in flight in this process: the daily limit is read
   * before the call and counted after it, so parallel requests would all pass the check.
   */
  private readonly inFlight = new Set<string>();

  /** When each workspace or user had a link read in the last day, in this process. */
  private readonly reads = new Map<string, number[]>();

  /** Suggestions each user without a workspace asked for today (Vietnam's day), in this process. */
  private userDay = '';
  private userCalls = new Map<string, number>();

  /**
   * Outside any request transaction: the model call must not hold a connection. One at a time per
   * workspace or user. `owner` is the workspace the suggestion is for, or the user's own before
   * their first workspace exists: the hub's model and ledger then pay, under a daily limit per user
   * and one for the hub. `report` hears each step as it happens (the streamed route); it must not throw.
   */
  async suggest(
    owner: SuggestOwner,
    request: SuggestIndustryRequest,
    now: Date = new Date(),
    report?: (event: SuggestProgress) => void,
  ): Promise<IndustrySuggestion> {
    if (request.url !== undefined && !this.reader) throw new HubHttpError(422, 'SITE_READING_DISABLED', 'This hub reads no links; describe the business instead');
    const key = ownerKey(owner);
    if (this.inFlight.has(key)) throw new HubHttpError(429, 'RATE_LIMITED', 'A suggestion is already running; wait for it to finish');
    this.inFlight.add(key);
    try {
      return await this.suggestOnce(owner, request, now, report);
    } finally {
      this.inFlight.delete(key);
    }
  }

  /**
   * The page text of the member's link, or why there is none. Outside any transaction: reading
   * takes up to half a minute. The link is checked first, so the reader only gets public addresses.
   */
  private async readSite(key: string, url: string, now: Date, report: ((event: SuggestProgress) => void) | undefined): Promise<{ text: string; read: SiteRead }> {
    const target = checkSiteUrl(url);
    if (!target) return { text: '', read: { kind: 'website', url: null, pages: 0, chars: 0, problem: 'URL_BLOCKED' } };
    const recent = (this.reads.get(key) ?? []).filter((at) => at > now.getTime() - DAY_MS);
    if (recent.length >= SITE_READS_PER_DAY) throw new HubHttpError(429, 'RATE_LIMITED', `At most ${SITE_READS_PER_DAY} links read a day; describe the business instead`);
    this.reads.set(key, [...recent, now.getTime()]);
    report?.({ type: 'reading', kind: target.kind, host: new URL(target.url).hostname });
    const result = await this.reader!.read(target);
    if (!result.ok) return { text: '', read: { kind: result.kind, url: result.url, pages: 0, chars: 0, problem: result.problem } };
    return { text: result.text, read: { kind: result.kind, url: result.url, pages: result.pages, chars: result.chars, problem: null } };
  }

  private async suggestOnce(owner: SuggestOwner, request: SuggestIndustryRequest, now: Date, report: ((event: SuggestProgress) => void) | undefined): Promise<IndustrySuggestion> {
    const scope = 'workspaceId' in owner ? this.workspaceScope(owner.workspaceId, now) : this.userScope(owner.userId, now);
    const { routed, posts, catalog } = await scope.prepare();

    const description = request.description ?? '';
    const site = request.url !== undefined ? await this.readSite(ownerKey(owner), request.url, now, report) : { text: '', read: DESCRIPTION_ONLY };
    if (request.url !== undefined) report?.({ type: 'read', read: site.read });
    // Nothing to go on: no model call, so nothing counts against the day.
    if (site.read.problem && description === '') throw new HubHttpError(422, site.read.problem, PROBLEM_MESSAGES[site.read.problem]);
    await scope.beforeCall();

    const messages = suggestMessages(
      { site: site.text, description, ...(request.buyerWords ? { buyerWords: request.buyerWords } : {}), ...(request.notBuyers ? { notBuyers: request.notBuyers } : {}) },
      posts,
      catalog,
    );
    report?.({ type: 'thinking' });
    const result = await callModel(routed, {
      task: 'suggest_industry',
      promptVersion: SUGGEST_PROMPT_VERSION,
      request: {
        messages: [
          { role: 'system', content: messages.system },
          { role: 'user', content: messages.user },
        ],
        schema: SUGGEST_SCHEMA,
        schemaName: 'industry_suggestion',
      },
      parse: zodReply(SuggestReply),
      onText: report ? draftReporter(report) : undefined,
    });
    await scope.record(result.record);
    if (!result.ok) {
      // The provider's own message (its model, its auth or network errors) is for the operator only.
      this.logger.warn({ code: result.code, model: routed.model, ...owner }, `industry suggestion failed: ${result.message}`);
      throw new HubHttpError(502, result.code, 'The model gave no usable suggestion; try again later');
    }

    // An id the model made up is dropped; the profile, when there is one, still counts.
    const match = catalog.find((c) => c.id === result.value.matchId) ?? null;
    const proposal = match ? null : result.value.proposal;
    if (!match && !proposal) throw new HubHttpError(502, 'UPSTREAM_BROKEN', 'The model named no known industry and drafted none; try again');
    const industry = (proposal ?? match)!;
    // The business's own lists; the industry's when the model left them empty.
    const keywords = result.value.keywords.length > 0 ? result.value.keywords : industry.defaultKeywords;
    const excludeKeywords = result.value.excludeKeywords.length > 0 ? result.value.excludeKeywords : industry.defaultExcludeKeywords;
    const suggested = checkedSources(result.value.sources, {
      name: result.value.company.name,
      url: site.read.url ?? request.url ?? null,
      services: result.value.company.services,
      keywords,
      customerLanguage: result.value.customerLanguage,
    });
    // The industry the member saves next gets these while the catalog has no sources for it; a new
    // one may only be the profile drafted here.
    this.runs.rememberSuggestion(owner, { sources: suggested, proposal });
    // A matched industry with a catalog is read by the system instead: the answer says how many of
    // each kind it reads, never which, and the suggested sources are not added.
    const listed = match ? await scope.catalogSources(match.id) : [];
    const sources = listed.length > 0 ? [] : suggested;
    const catalogKinds = countKinds(listed);
    const { leadSummaryVi } = result.value;
    return {
      match,
      proposal,
      reason: result.value.reason,
      ...(leadSummaryVi ? { leadSummaryVi } : {}),
      company: result.value.company,
      read: site.read,
      sources,
      catalogKinds,
      keywords,
      excludeKeywords,
    };
  }

  /**
   * A workspace's suggestion: its own model route, its posts, its daily limit, and a row in its
   * `llm_calls`.
   */
  private workspaceScope(workspaceId: string, now: Date): SuggestScope {
    const inTenant = <T>(fn: () => Promise<T>) => this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, fn));
    return {
      prepare: () =>
        inTenant(async () => {
          const tx = this.tenant.tx;
          if ((await llmCallsSince(tx, 'suggest_industry', new Date(now.getTime() - DAY_MS))) >= INDUSTRY_SUGGESTIONS_PER_DAY) {
            throw new HubHttpError(429, 'RATE_LIMITED', `At most ${INDUSTRY_SUGGESTIONS_PER_DAY} industry suggestions a day`);
          }
          const routed = await this.router.forTask('suggest_industry');
          if (!routed) throw new HubHttpError(503, 'NEED_SETUP', 'No model is configured for industry suggestions');
          const rows = await tx
            .select({ text: sql<string>`left(${items.text}, ${SUGGEST_POST_CHARS})` })
            .from(items)
            .orderBy(desc(items.firstSeenAt))
            .limit(SUGGEST_POSTS);
          return { routed, posts: rows.map((r) => r.text), catalog: await pickableIndustries(tx) };
        }),
      beforeCall: async () => undefined,
      record: (record) =>
        inTenant(async () => {
          await recordLlmCalls(this.tenant.tx, workspaceId, [record]);
          await signal(this.tenant.tx, { kind: 'llm', task: 'suggest_industry', workspaceId, calls: 1, errors: record.ok ? 0 : 1 }, this.logger);
        }),
      catalogSources: (industryId) => inTenant(() => industryCatalogSources(this.tenant.tx, industryId)),
    };
  }

  /**
   * A suggestion for a user without a workspace yet (the first-run wizard): the hub's own model,
   * no posts, `HUB_SUGGEST_PER_USER_PER_DAY` a user and `USER_SUGGESTIONS_HUB_DAILY` for the hub
   * (Vietnam's calendar day), counted in the pool ledger. The per-user count is in memory: a
   * restart forgets it, the hub's cap still holds.
   */
  private userScope(userId: string, now: Date): SuggestScope {
    const today = vietnamDay(now);
    if (today.day !== this.userDay) {
      this.userDay = today.day;
      this.userCalls = new Map();
    }
    const perUser = this.config.HUB_SUGGEST_PER_USER_PER_DAY;
    return {
      prepare: async () => {
        if ((this.userCalls.get(userId) ?? 0) >= perUser) {
          throw new HubHttpError(429, 'DAILY_LIMIT_REACHED', `At most ${perUser} industry suggestions a day before the workspace is created`);
        }
        const routed = this.router.forHub('suggest_industry');
        if (!routed) throw new HubHttpError(503, 'NEED_SETUP', 'No model is configured for industry suggestions');
        if ((await this.userStore.callsSince(today.start)) >= USER_SUGGESTIONS_HUB_DAILY) {
          this.logger.warn({ cap: USER_SUGGESTIONS_HUB_DAILY }, 'pre-workspace industry suggestions reached the daily cap');
          throw new HubHttpError(429, 'DAILY_LIMIT_REACHED', 'Industry suggestions are used up for today; try again tomorrow');
        }
        return { routed, posts: [], catalog: await this.userStore.catalog() };
      },
      // Counted before the call, once a model call is certain: only one runs per user at a time anyway.
      beforeCall: async () => {
        this.userCalls.set(userId, (this.userCalls.get(userId) ?? 0) + 1);
      },
      record: (record) => this.userStore.record(record, this.logger),
      catalogSources: (industryId) => this.userStore.catalogSources(industryId),
    };
  }

  /**
   * In the request transaction: the new industry joins the shared catalog as approved, or an
   * approved one of the same name is reused, and becomes the workspace's, with the sources its
   * suggestion named (the catalog has none for a new industry). The operator hears of a new one
   * once it is committed; that notice never fails the request.
   */
  /**
   * Before the first-run wizard creates a workspace: whether the industry it will save is still the
   * one the user's suggestion drafted, so a draft the hub no longer holds fails before a workspace
   * exists rather than after.
   */
  checkUserDraft(userId: string, profile: IndustryProfile): void {
    sameAsDrafted(this.runs.userProposal(userId), profile);
  }

  async create(userId: string, profile: IndustryProfile): Promise<LeadSettings> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    // The shared catalog takes only what the model drafted for this workspace (each draft is a call
    // under the daily suggestion limit), never a profile written by the client.
    sameAsDrafted(this.runs.suggestedProposal(workspaceId), profile);
    const { industry, created } = await addAutoIndustry(tx, workspaceId, profile);
    await tx
      .insert(leadSettings)
      .values({
        workspaceId,
        industryId: industry.id,
        keywords: profile.defaultKeywords,
        excludeKeywords: profile.defaultExcludeKeywords,
        minScore: DEFAULT_LEAD_SETTINGS.minScore,
        staleAfterHours: DEFAULT_LEAD_SETTINGS.staleAfterHours,
        serviceProfile: profile.defaultServiceProfile,
      })
      .onConflictDoUpdate({ target: leadSettings.workspaceId, set: { industryId: industry.id, updatedAt: sql`now()` } });
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: userId },
      action: created ? 'industry.auto_approved' : 'industry.reused',
      target: `industry:${industry.id}`,
      metadata: { nameEn: industry.nameEn, nameVi: industry.nameVi },
    });
    await addSuggestedSources(tx, { workspaceId, industryId: industry.id, suggested: this.runs.suggestedSources(workspaceId) ?? [], userId });
    await seedFromPool(tx, { workspaceId, seed: this.config.POOL });
    if (created) {
      const text = [
        `Ngành mới tự duyệt: ${industry.nameVi} / ${industry.nameEn}`,
        `id: ${industry.id}`,
        `workspace: ${workspaceId}`,
        `Xem: hub system industries show ${industry.id}`,
      ].join('\n');
      this.tenant.afterCommit(() => this.notifier.notify(text));
    }
    return readLeadSettings(tx);
  }
}

/** The shared catalog takes only a profile the hub's model drafted, never one written by the client. */
function sameAsDrafted(drafted: IndustryProfile | null, profile: IndustryProfile): void {
  if (!drafted || canonicalJson(drafted) !== canonicalJson(profile)) {
    throw new HubHttpError(409, 'BAD_INPUT', 'This is not the industry the latest suggestion drafted; ask for a suggestion again');
  }
}
