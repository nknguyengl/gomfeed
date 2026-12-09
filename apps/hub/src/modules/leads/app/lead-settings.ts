import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_LEAD_SETTINGS,
  DEFAULT_SERVICE_PROFILE,
  LeadExclusionCounts,
  LeadSettings,
  type LeadSettingsInput,
} from '@gomfeed/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { seedFromPool } from '../../collect/index.ts';
import { addSuggestedSources, items, itemTopics, sources } from '../../collect/system.ts';
import { leadAssignmentRules, leadSettings } from '../schema.ts';
import { findIndustry, workspaceIndustry } from './industry-catalog.ts';
import { containsWord, wanted, withinStaleWindow } from './lead-matching.ts';
import { checkSiteUrl } from '../domain/site-text.ts';
import { SuggestRuns } from './suggest-runs.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { HUB_CONFIG } from '../../../platform/nest/tokens.ts';

/** The current workspace's lead settings, the defaults when none were saved; an industry it can no longer see counts as none. */
export async function readLeadSettings(tx: Tx): Promise<LeadSettings> {
  const [row] = await tx.select().from(leadSettings);
  const industry = row?.industryId ? await workspaceIndustry(tx) : null;
  const rules = await tx
    .select({ sourceId: leadAssignmentRules.sourceId, memberId: leadAssignmentRules.memberId })
    .from(leadAssignmentRules)
    .orderBy(asc(leadAssignmentRules.sourceId));
  return LeadSettings.parse({
    industryId: industry?.id ?? null,
    industry,
    keywords: row?.keywords ?? [...DEFAULT_LEAD_SETTINGS.keywords],
    excludeKeywords: row?.excludeKeywords ?? [...DEFAULT_LEAD_SETTINGS.excludeKeywords],
    minScore: row?.minScore ?? DEFAULT_LEAD_SETTINGS.minScore,
    staleAfterHours: row?.staleAfterHours ?? DEFAULT_LEAD_SETTINGS.staleAfterHours,
    serviceProfile: row?.serviceProfile ?? DEFAULT_SERVICE_PROFILE,
    siteUrl: row?.siteUrl ?? null,
    language: row?.language ?? DEFAULT_LEAD_SETTINGS.language,
    assignmentRules: rules,
    updatedAt: row ? row.updatedAt.toISOString() : null,
  });
}

/** `GET/PUT /api/w/:ws/topics`: what the lead pipeline screens for, how it drafts, who gets which leads. */
@Injectable()
export class LeadSettingsService {
  constructor(
    private readonly tenant: TenantTx,
    private readonly runs: SuggestRuns,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL'>,
  ) {}

  get(): Promise<LeadSettings> {
    return readLeadSettings(this.tenant.tx);
  }

  async put(userId: string, input: LeadSettingsInput): Promise<LeadSettings> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const rules = input.assignmentRules;
    let industryChanged = false;
    if (input.industryId !== null) {
      const industry = await findIndustry(tx, input.industryId);
      if (!industry) throw new HubHttpError(400, 'BAD_INPUT', 'The industry is not in the catalog of this workspace');
      // A new industry brings the system's reads of its catalog (or, while it has none, the sources
      // its suggestion named, as the workspace's own). Saving the industry already picked changes nothing.
      const [saved] = await tx.select({ industryId: leadSettings.industryId }).from(leadSettings);
      industryChanged = saved?.industryId !== input.industryId;
      if (industryChanged) {
        // The workspace that added an industry still sees it once retired; it may keep it, not pick it again.
        if (industry.status !== 'approved') throw new HubHttpError(400, 'BAD_INPUT', 'The industry can no longer be picked');
        await addSuggestedSources(tx, { workspaceId, industryId: input.industryId, suggested: this.runs.suggestedSources(workspaceId) ?? [], userId });
      }
    }
    await this.checkRules(rules);
    // Left out: the saved link stays. Kept in the form the hub reads it, so it can be read again.
    let siteUrl: { siteUrl: string | null } | Record<string, never> = {};
    if (input.siteUrl !== undefined) {
      const target = input.siteUrl === null ? null : checkSiteUrl(input.siteUrl);
      if (input.siteUrl !== null && !target) throw new HubHttpError(400, 'BAD_INPUT', 'The link is not a public website or fanpage');
      siteUrl = { siteUrl: target?.url ?? null };
    }
    const values = {
      ...siteUrl,
      ...(input.language === undefined ? {} : { language: input.language }),
      // Left out (a client older than exclusions): the saved ones stay.
      ...(input.excludeKeywords === undefined ? {} : { excludeKeywords: [...new Set(input.excludeKeywords)] }),
      industryId: input.industryId,
      keywords: [...new Set(input.keywords)],
      minScore: input.minScore,
      staleAfterHours: input.staleAfterHours,
      serviceProfile: input.serviceProfile,
    };
    await tx
      .insert(leadSettings)
      .values({ workspaceId, ...values })
      .onConflictDoUpdate({ target: leadSettings.workspaceId, set: { ...values, updatedAt: sql`now()` } });
    // The pool reads the industry from the saved settings, so the subscription comes after the
    // upsert: from scratch on a new industry (opt-outs cleared, cursor at the head, seeded).
    if (industryChanged || input.industryId === null) await seedFromPool(tx, { workspaceId, seed: this.config.POOL });
    await tx.delete(leadAssignmentRules);
    if (rules.length > 0) {
      await tx.insert(leadAssignmentRules).values(rules.map((r) => ({ workspaceId, sourceId: r.sourceId, memberId: r.memberId })));
    }
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: userId },
      action: 'lead.settings_updated',
      target: 'lead_settings',
      metadata: { ...values, assignmentRules: rules },
    });
    return this.get();
  }

  /**
   * For each saved exclude keyword, in the saved order: the posts of the stale window the workspace
   * asks for (its industry or a keyword) that contain it, screened or not. Without an industry
   * nothing is screened, so nothing is kept out either.
   */
  async exclusions(): Promise<LeadExclusionCounts> {
    const tx = this.tenant.tx;
    const settings = await readLeadSettings(tx);
    const words = settings.excludeKeywords;
    let counts: number[] = words.map(() => 0);
    if (settings.industry && words.length > 0) {
      const columns = words.map((word) => sql`count(*) filter (where ${containsWord(items.text, sql`${word}::text`)})::int`);
      const [row] = await tx
        .select({ counts: sql<number[]>`array[${sql.join(columns, sql`, `)}]` })
        .from(items)
        .leftJoin(itemTopics, and(eq(itemTopics.itemId, items.id), eq(itemTopics.rev, items.textRev)))
        .where(and(withinStaleWindow(settings), sql`length(btrim(${items.text})) > 0`, wanted(settings)));
      counts = row?.counts ?? counts;
    }
    return LeadExclusionCounts.parse({ windowHours: settings.staleAfterHours, items: words.map((keyword, i) => ({ keyword, posts: counts[i] ?? 0 })) });
  }

  /** Every rule names a source of this workspace (RLS hides the others) and one of its members. */
  private async checkRules(rules: LeadSettingsInput['assignmentRules']): Promise<void> {
    if (rules.length === 0) return;
    const tx = this.tenant.tx;
    const sourceIds = [...new Set(rules.map((r) => r.sourceId))];
    const known = await tx.select({ id: sources.id }).from(sources).where(inArray(sources.id, sourceIds));
    if (known.length !== sourceIds.length) throw new HubHttpError(400, 'BAD_INPUT', 'An assignment rule names a source that is not in this workspace');
    const memberIds = [...new Set(rules.map((r) => r.memberId))];
    // `member` has no RLS (better-auth reads it before any tenant exists): filter by workspace here.
    const members = await tx.execute<{ id: string }>(
      sql`select id from member where organization_id = ${this.tenant.workspaceId} and id in (${sql.join(
        memberIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    if (members.rows.length !== memberIds.length) throw new HubHttpError(400, 'BAD_INPUT', 'An assignment rule names someone who is not a member of this workspace');
  }
}
