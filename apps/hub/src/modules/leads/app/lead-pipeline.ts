import { Inject, Injectable } from '@nestjs/common';
import type { LeadSettings, LlmTask, ScoreBreakdown } from '@gomfeed/contracts';
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { TenantDb, Tx } from '../../../platform/db/with-tenant.ts';
import type { ScheduleContext } from '../../../platform/jobs.ts';
import type { Logger } from '../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LOGGER } from '../../../platform/nest/tokens.ts';
import { signal } from '../../../platform/signals.ts';
import { itemSources, items, itemTopics } from '../../collect/system.ts';
import { callModel, LlmRouter, recordLlmCalls, type LlmCallRecord, type ModelCallResult, type RoutedModel } from '../../llm/index.ts';
import { AUTO_RELEASE_FROM, canTransition, CLAIM_TTL_MS, claimExpired, isStale, STALE_FROM } from '../domain/lead-state.ts';
import { NOT_LEAD_EXAMPLES } from '../domain/prompt-template.ts';
import { freshness, weightedScore } from '../domain/score.ts';
import { leadAssignmentRules, leads, leadScreenings } from '../schema.ts';
import { detectCall, draftCall, scoreCall, type LeadCall, type PromptContext, type PromptPost } from './lead-prompts.ts';
import { notExcluded, postedOrSeen, wanted, withinStaleWindow } from './lead-matching.ts';
import { readLeadSettings } from './lead-settings.ts';
import { recentNotLeads, recordLeadEvent, updateLead, type LeadRow } from './lead-records.ts';

/** Posts or leads one step handles per workspace and pass; a 7B model on CPU takes seconds per call. */
export const LEAD_BATCH = 20;
/** Failed attempts at one step (a text revision for detect, a lead for score and draft) before it is left alone. */
export const LEAD_MAX_ATTEMPTS = 3;
/** A lead from an author the workspace already had a lead from within this window is flagged. */
const RECENT_CONTACT_INTERVAL = sql.raw(`interval '7 days'`);
/** Leads one maintain pass moves per workspace. */
const MAINTAIN_BATCH = 200;

export interface StepSummary {
  /** Posts screened, leads scored or drafted (a "not a lead" verdict counts as done too). */
  done: number;
  /** Calls whose reply could not be used or that failed; the post or lead keeps its status. */
  failed: number;
  /** Leads created (detect only). */
  created: number;
}

export interface PipelineSummary {
  detect: StepSummary;
  score: StepSummary;
  draft: StepSummary;
}

export interface MaintainSummary {
  released: number;
  stale: number;
}

type WithTenant = ScheduleContext['withTenant'];

interface PassState {
  hubDefaultDown: boolean;
}

const emptyStep = (): StepSummary => ({ done: 0, failed: 0, created: 0 });

function add(total: StepSummary, step: StepSummary): void {
  total.done += step.done;
  total.failed += step.failed;
  total.created += step.created;
}

interface Candidate {
  post: PromptPost;
  /** For the score's freshness: when the post was made, else first seen. */
  postedAt: Date;
}

/**
 * The lead pipeline over the workspaces in `lookup.lead_workspaces()` (those with an industry). `run` is one pass: for each
 * workspace in turn, `detect` screens recent posts with a lead topic or keyword and creates leads,
 * `score` rates the leads not scored yet, and `draft` writes the first comment for those at or above
 * the workspace's threshold. The steps run one after the other in a single pass, one pass at a time
 * per process, so a lead is never sent to the model twice for the same step. `maintain` releases
 * old claims and marks leads of old posts stale.
 *
 * Like the classifier, each step reads its batch in a short tenant transaction, calls the model
 * outside any transaction, then saves the outcome and the call log in another. A reply that does
 * not match the schema leaves the post or lead where it was and counts as a failed attempt.
 */
@Injectable()
export class LeadPipeline {
  private running = false;
  private maintaining = false;

  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly router: LlmRouter,
    private readonly tenant: TenantTx,
  ) {}

  /** One detect → score → draft pass; returns at once when a pass is already running here. */
  async run(context?: ScheduleContext): Promise<PipelineSummary> {
    const total: PipelineSummary = { detect: emptyStep(), score: emptyStep(), draft: emptyStep() };
    if (this.running) return total;
    this.running = true;
    // Once the hub's default model fails in a way that stops a batch, the workspaces relying on it
    // wait for the next pass instead of failing the same way.
    const pass: PassState = { hubDefaultDown: false };
    try {
      const withTenant = this.withTenantOf(context);
      for (const workspaceId of await this.workspaces('lead_workspaces')) {
        try {
          add(total.detect, await this.detectWorkspace(workspaceId, withTenant, pass));
          add(total.score, await this.scoreWorkspace(workspaceId, withTenant, pass));
          add(total.draft, await this.draftWorkspace(workspaceId, withTenant, pass));
        } catch (err) {
          this.logger.error({ err, workspaceId }, 'leads pipeline failed for a workspace');
        }
      }
    } finally {
      this.running = false;
    }
    return total;
  }

  async maintain(context?: ScheduleContext, now = new Date()): Promise<MaintainSummary> {
    const total: MaintainSummary = { released: 0, stale: 0 };
    if (this.maintaining) return total;
    this.maintaining = true;
    try {
      const withTenant = this.withTenantOf(context);
      // Maintenance calls no model: every workspace that may hold leads, with an industry or not.
      for (const workspaceId of await this.workspaces('classify_workspaces')) {
        try {
          const done = await withTenant(workspaceId, (tx) => this.maintainWorkspace(tx, now));
          total.released += done.released;
          total.stale += done.stale;
        } catch (err) {
          this.logger.error({ err, workspaceId }, 'leads.maintain failed for a workspace');
        }
      }
    } finally {
      this.maintaining = false;
    }
    return total;
  }

  private withTenantOf(context: ScheduleContext | undefined): WithTenant {
    return context?.withTenant ?? ((workspaceId, fn) => this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, () => fn(tx))));
  }

  private async workspaces(lookup: 'lead_workspaces' | 'classify_workspaces'): Promise<string[]> {
    const { rows } = await this.pool.query<{ workspace_id: string }>(`select workspace_id from lookup.${lookup}()`);
    return rows.map((r) => r.workspace_id);
  }

  /**
   * Calls the model for each entry in turn. A failure that is the entry's own (see
   * `failureHandling`) is kept as its outcome; a failure that stops the batch ends the loop, and
   * one that is not the entry's fault leaves the entry untouched for the next pass.
   */
  private async callEach<E, T>(
    workspaceId: string,
    task: LlmTask,
    routed: RoutedModel,
    pass: PassState,
    entries: readonly E[],
    callOf: (entry: E) => LeadCall<T>,
  ): Promise<{ outcomes: { entry: E; result: ModelCallResult<T> }[]; calls: LlmCallRecord[] }> {
    const outcomes: { entry: E; result: ModelCallResult<T> }[] = [];
    const calls: LlmCallRecord[] = [];
    for (const entry of entries) {
      const result = await callModel(routed, callOf(entry));
      calls.push(result.record);
      if (result.ok || result.countsAgainstEntry) outcomes.push({ entry, result });
      if (!result.ok && result.stopsBatch) {
        if (routed.providerId === null) pass.hubDefaultDown = true;
        this.logger.warn({ code: result.code, model: routed.model, workspaceId, task }, `lead ${task} stopped: ${result.message}`);
        break;
      }
    }
    return { outcomes, calls };
  }

  /** Inside a tenant frame; only once the batch has entries, so an idle workspace decrypts no key. */
  private async routeFor(task: LlmTask, pass: PassState): Promise<RoutedModel | null> {
    const routed = await this.router.forTask(task);
    if (!routed || (routed.providerId === null && pass.hubDefaultDown)) return null;
    return routed;
  }

  // detect

  private async detectWorkspace(workspaceId: string, withTenant: WithTenant, pass: PassState): Promise<StepSummary> {
    const batch = await withTenant(workspaceId, async (tx) => {
      const settings = await readLeadSettings(tx);
      // Without an industry nothing is screened (the prompts describe leads through it).
      if (!settings.industry) return null;
      const posts = await screeningBatch(tx, settings);
      if (posts.length === 0) return null;
      const routed = await this.routeFor('detect', pass);
      if (!routed) return null;
      // Read once per pass: every post of the batch is judged against the same examples.
      return { routed, settings, posts, notLeads: await recentNotLeads(tx, NOT_LEAD_EXAMPLES) };
    });
    if (!batch) return emptyStep();
    const { routed, settings, notLeads } = batch;
    const context: PromptContext = { ...promptContext(settings), notLeads };
    const { outcomes, calls } = await this.callEach(workspaceId, 'detect', routed, pass, batch.posts, (p) => detectCall(p.post, context));
    let created = 0;
    let failed = 0;
    await withTenant(workspaceId, async (tx) => {
      for (const { entry, result } of outcomes) {
        if (!result.ok) {
          failed++;
          await saveScreening(tx, workspaceId, entry, { verdict: null, reason: null, promptVersion: result.record.promptVersion, error: result });
          continue;
        }
        await saveScreening(tx, workspaceId, entry, { verdict: result.value.isLead, reason: result.value.reason, promptVersion: result.record.promptVersion, error: null });
        if (result.value.isLead && (await createLead(tx, workspaceId, entry))) created++;
      }
      await recordLlmCalls(tx, workspaceId, calls);
      await signal(
        tx,
        {
          kind: 'detect',
          workspaceId,
          ...(settings.industryId ? { industryId: settings.industryId } : {}),
          posts: outcomes.length,
          leads: created,
          llmCalls: calls.length,
          llmErrors: calls.filter((c) => !c.ok).length,
        },
        this.logger,
      );
    });
    return { done: outcomes.length - failed, failed, created };
  }

  // score

  private async scoreWorkspace(workspaceId: string, withTenant: WithTenant, pass: PassState): Promise<StepSummary> {
    const batch = await withTenant(workspaceId, async (tx) => {
      const settings = await readLeadSettings(tx);
      // Leads detected before the workspace lost its industry wait for one.
      if (!settings.industry) return null;
      const pending = await leadBatch(tx, settings, and(eq(leads.status, 'detected'), isNull(leads.score), lt(leads.scoreFailures, LEAD_MAX_ATTEMPTS)));
      if (pending.length === 0) return null;
      const routed = await this.routeFor('score', pass);
      return routed ? { routed, settings, pending } : null;
    });
    if (!batch) return emptyStep();
    const { routed, settings } = batch;
    const { outcomes, calls } = await this.callEach(workspaceId, 'score', routed, pass, batch.pending, (l) => scoreCall(l.post, promptContext(settings)));
    let done = 0;
    let failed = 0;
    const now = new Date();
    await withTenant(workspaceId, async (tx) => {
      for (const { entry, result } of outcomes) {
        const lead = await lockLead(tx, entry.id);
        if (!lead || lead.status !== 'detected' || lead.score !== null) continue;
        if (!result.ok) {
          failed++;
          await tx
            .update(leads)
            .set({ scoreFailures: sql`${leads.scoreFailures} + 1`, lastErrorCode: result.code, lastError: result.message.slice(0, 1000) })
            .where(eq(leads.id, lead.id));
          continue;
        }
        const { reason, ...criteria } = result.value;
        const breakdown: ScoreBreakdown = { ...criteria, freshness: freshness(entry.postedAt, now, settings.staleAfterHours) };
        const score = weightedScore(breakdown);
        await updateLead(
          tx,
          lead,
          {
            score,
            scoreBreakdown: breakdown,
            scoreReason: reason,
            scorePromptVersion: result.record.promptVersion,
            scoreModel: routed.model,
            lastErrorCode: null,
            lastError: null,
          },
          { kind: 'scored', fromStatus: lead.status, toStatus: lead.status, actor: null },
        );
        await signal(tx, { kind: 'lead', workspaceId, ...(settings.industryId ? { industryId: settings.industryId } : {}), score }, this.logger);
        done++;
      }
      await recordLlmCalls(tx, workspaceId, calls);
      await this.signalCalls(tx, workspaceId, 'score', calls);
    });
    return { done, failed, created: 0 };
  }

  // draft

  private async draftWorkspace(workspaceId: string, withTenant: WithTenant, pass: PassState): Promise<StepSummary> {
    const batch = await withTenant(workspaceId, async (tx) => {
      const settings = await readLeadSettings(tx);
      if (!settings.industry) return null;
      const pending = await leadBatch(
        tx,
        settings,
        and(
          eq(leads.status, 'detected'),
          sql`${leads.score} >= ${settings.minScore}::real`,
          isNull(leads.draftText),
          lt(leads.draftFailures, LEAD_MAX_ATTEMPTS),
        ),
      );
      if (pending.length === 0) return null;
      const routed = await this.routeFor('draft', pass);
      return routed ? { routed, settings, pending } : null;
    });
    if (!batch) return emptyStep();
    const { routed, settings } = batch;
    const { outcomes, calls } = await this.callEach(workspaceId, 'draft', routed, pass, batch.pending, (l) => draftCall(l.post, promptContext(settings)));
    let done = 0;
    let failed = 0;
    await withTenant(workspaceId, async (tx) => {
      for (const { entry, result } of outcomes) {
        const lead = await lockLead(tx, entry.id);
        if (!lead || !canTransition(lead.status, 'drafted') || lead.draftText !== null) continue;
        if (!result.ok) {
          failed++;
          await tx
            .update(leads)
            .set({ draftFailures: sql`${leads.draftFailures} + 1`, lastErrorCode: result.code, lastError: result.message.slice(0, 1000) })
            .where(eq(leads.id, lead.id));
          continue;
        }
        await updateLead(
          tx,
          lead,
          {
            status: 'drafted',
            draftText: result.value.text,
            draftModel: routed.model,
            draftPromptVersion: result.record.promptVersion,
            draftedAt: new Date(),
            lastErrorCode: null,
            lastError: null,
          },
          { kind: 'drafted', fromStatus: lead.status, toStatus: 'drafted', actor: null },
        );
        done++;
      }
      await recordLlmCalls(tx, workspaceId, calls);
      await this.signalCalls(tx, workspaceId, 'draft', calls);
    });
    return { done, failed, created: 0 };
  }

  /** The model calls of a score or draft batch, for the signal room's per-task counts. */
  private async signalCalls(tx: Tx, workspaceId: string, task: 'score' | 'draft', calls: readonly LlmCallRecord[]): Promise<void> {
    if (calls.length === 0) return;
    await signal(tx, { kind: 'llm', task, workspaceId, calls: calls.length, errors: calls.filter((c) => !c.ok).length }, this.logger);
  }

  // maintain

  private async maintainWorkspace(tx: Tx, now: Date): Promise<MaintainSummary> {
    const settings = await readLeadSettings(tx);
    let released = 0;
    let stale = 0;
    const claimed = await tx
      .select()
      .from(leads)
      .where(and(inArray(leads.status, [...AUTO_RELEASE_FROM]), lt(leads.claimedAt, new Date(now.getTime() - CLAIM_TTL_MS))))
      .orderBy(asc(leads.claimedAt))
      .limit(MAINTAIN_BATCH)
      .for('update', { skipLocked: true });
    for (const lead of claimed) {
      if (!claimExpired(lead, now)) continue;
      const done = await updateLead(tx, lead, { assigneeMemberId: null, claimedAt: null }, { kind: 'released', fromStatus: lead.status, toStatus: lead.status, actor: null });
      if (done) released++;
    }
    const old = await tx
      .select({ lead: leads, postedAt: postedOrSeen })
      .from(leads)
      .innerJoin(items, eq(items.id, leads.itemId))
      .where(and(inArray(leads.status, [...STALE_FROM]), sql`${postedOrSeen} < ${new Date(now.getTime() - settings.staleAfterHours * 3_600_000)}`))
      .limit(MAINTAIN_BATCH)
      .for('update', { of: leads, skipLocked: true });
    for (const { lead, postedAt: posted } of old) {
      if (!isStale({ status: lead.status, postedAt: posted }, settings.staleAfterHours, now)) continue;
      const done = await updateLead(tx, lead, { status: 'stale' }, { kind: 'stale', fromStatus: lead.status, toStatus: 'stale', actor: null });
      if (done) stale++;
    }
    return { released, stale };
  }
}

/** A post to screen at its current text revision. */
interface ScreeningEntry extends Candidate {
  itemId: string;
  textRev: number;
}

const promptContext = (settings: LeadSettings): PromptContext => ({ profile: settings.serviceProfile, industry: settings.industry, language: settings.language });

/**
 * Posts to screen: posted (or first read) within the workspace's stale window, so the index narrows
 * the rows before any text is matched; flagged by the classifier as matching the workspace's
 * industry (the one it has now) at their current text, or a keyword in it
 * (without regard to case and diacritics), and no exclude keyword in it; not screened at this text
 * revision yet (or failed fewer than the limit); no lead yet. An excluded post gets no screening
 * row, so it is screened once the keyword that kept it out is removed.
 */
async function screeningBatch(tx: Tx, settings: LeadSettings): Promise<ScreeningEntry[]> {
  const rows = await tx
    .select({
      itemId: items.id,
      textRev: items.textRev,
      text: items.text,
      author: items.author,
      channel: items.channel,
      postedAt: postedOrSeen,
    })
    .from(items)
    .leftJoin(itemTopics, and(eq(itemTopics.itemId, items.id), eq(itemTopics.rev, items.textRev)))
    .leftJoin(leadScreenings, eq(leadScreenings.itemId, items.id))
    .where(
      and(
        withinStaleWindow(settings),
        or(
          isNull(leadScreenings.itemId),
          sql`${leadScreenings.textRev} <> ${items.textRev}`,
          and(isNull(leadScreenings.verdict), lt(leadScreenings.failures, LEAD_MAX_ATTEMPTS)),
        ),
        sql`not exists (select 1 from leads l where l.item_id = ${items.id})`,
        sql`length(btrim(${items.text})) > 0`,
        wanted(settings),
        notExcluded(settings),
      ),
    )
    .orderBy(sql`coalesce(${leadScreenings.failures}, 0)`, desc(items.firstSeenAt), desc(items.id))
    .limit(LEAD_BATCH);
  return rows.map((r) => ({
    itemId: r.itemId,
    textRev: r.textRev,
    post: { text: r.text, author: r.author, channel: r.channel },
    postedAt: r.postedAt,
  }));
}

/** The verdict at `textRev`, or one more failure (a new text revision starts the count again). */
async function saveScreening(
  tx: Tx,
  workspaceId: string,
  entry: ScreeningEntry,
  outcome: { verdict: boolean | null; reason: string | null; promptVersion: string; error: { code: string; message: string } | null },
): Promise<void> {
  const failed = outcome.error !== null;
  await tx
    .insert(leadScreenings)
    .values({
      workspaceId,
      itemId: entry.itemId,
      textRev: entry.textRev,
      verdict: outcome.verdict,
      reason: outcome.reason,
      promptVersion: outcome.promptVersion,
      failures: failed ? 1 : 0,
      lastErrorCode: outcome.error?.code ?? null,
      lastError: outcome.error?.message.slice(0, 1000) ?? null,
    })
    .onConflictDoUpdate({
      target: [leadScreenings.workspaceId, leadScreenings.itemId],
      set: {
        textRev: sql`excluded.text_rev`,
        verdict: sql`excluded.verdict`,
        reason: sql`excluded.reason`,
        promptVersion: sql`excluded.prompt_version`,
        failures: failed
          ? sql`case when ${leadScreenings.textRev} = excluded.text_rev then ${leadScreenings.failures} + 1 else 1 end`
          : sql`case when ${leadScreenings.textRev} = excluded.text_rev then ${leadScreenings.failures} else 0 end`,
        lastErrorCode: sql`excluded.last_error_code`,
        lastError: sql`excluded.last_error`,
        updatedAt: sql`now()`,
      },
    });
}

/**
 * One lead per post (`leads_one_per_item`): a post read by two sources is one item, and a second
 * insert does nothing. Flags an author the workspace had a lead from in the last 7 days, and hands
 * the lead to the member a rule names for one of the post's sources (the first source to read it).
 */
async function createLead(tx: Tx, workspaceId: string, entry: ScreeningEntry): Promise<boolean> {
  const author = entry.post.author?.trim();
  const authorKey = author ? `${entry.post.channel}:${author.toLowerCase()}` : null;
  const [rule] = await tx
    .select({ memberId: leadAssignmentRules.memberId })
    .from(itemSources)
    .innerJoin(leadAssignmentRules, eq(leadAssignmentRules.sourceId, itemSources.sourceId))
    .where(eq(itemSources.itemId, entry.itemId))
    .orderBy(asc(itemSources.firstSeenAt), asc(itemSources.sourceId))
    .limit(1);
  const recent = authorKey
    ? sql<boolean>`exists (select 1 from leads l where l.author_key = ${authorKey} and l.detected_at >= now() - ${RECENT_CONTACT_INTERVAL})`
    : sql<boolean>`false`;
  const [lead] = await tx
    .insert(leads)
    .values({
      workspaceId,
      itemId: entry.itemId,
      status: 'detected',
      authorKey,
      authorRecentlyContacted: recent,
      assigneeMemberId: rule?.memberId ?? null,
    })
    .onConflictDoNothing({ target: [leads.workspaceId, leads.itemId] })
    .returning();
  if (!lead) return false;
  await recordLeadEvent(tx, workspaceId, lead.id, { kind: 'detected', fromStatus: null, toStatus: 'detected', actor: null });
  if (lead.assigneeMemberId) {
    await recordLeadEvent(tx, workspaceId, lead.id, { kind: 'assigned', fromStatus: 'detected', toStatus: 'detected', actor: null });
  }
  return true;
}

/** A lead to score or draft, with its post. */
interface LeadEntry extends Candidate {
  id: string;
}

/** Leads matching `where` whose post is still within the stale window (maintain marks the others). */
async function leadBatch(tx: Tx, settings: LeadSettings, where: ReturnType<typeof and>): Promise<LeadEntry[]> {
  const rows = await tx
    .select({
      id: leads.id,
      text: items.text,
      author: items.author,
      channel: items.channel,
      postedAt: postedOrSeen,
    })
    .from(leads)
    .innerJoin(items, eq(items.id, leads.itemId))
    .where(and(where, withinStaleWindow(settings)))
    .orderBy(desc(leads.detectedAt), desc(leads.id))
    .limit(LEAD_BATCH);
  return rows.map((r) => ({ id: r.id, post: { text: r.text, author: r.author, channel: r.channel }, postedAt: r.postedAt }));
}

/** The lead as it is now, locked until the save commits: a claim meanwhile only bumped its version. */
async function lockLead(tx: Tx, id: string): Promise<LeadRow | null> {
  const [row] = await tx.select().from(leads).where(eq(leads.id, id)).for('update');
  return row ?? null;
}
