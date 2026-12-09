import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import type { ScheduleContext } from '../../../platform/jobs.ts';
import type { Logger } from '../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LOGGER } from '../../../platform/nest/tokens.ts';
import { signal } from '../../../platform/signals.ts';
import { ItemStore } from '../../collect/index.ts';
import { screeningIndustry } from '../../leads/index.ts';
import { callModel, LlmRouter, recordLlmCalls, type LlmCallRecord, type RoutedModel } from '../../llm/index.ts';
import { parseLabelsReply, PROMPT_VERSION, responseSchema, systemPrompt, userMessage, type ClassifyIndustry, type TopicLabels } from '../domain/topic-prompt.ts';

/** Items one tick labels per workspace; a 7B model on CPU takes seconds per post. */
export const CLASSIFY_BATCH = 20;

export interface ClassifySummary {
  classified: number;
  /**
   * Items the model could not label (unusable reply or timed-out call). Each such failure is
   * counted; after CLASSIFY_MAX_ATTEMPTS for the same text the item is no longer offered.
   */
  failed: number;
  /** Set when the pass stopped early because the model is unusable (unreachable, missing, rate limited, too slow). */
  error: { code: string; message: string } | null;
}

/**
 * `classify.tick`: labels items whose current text has no topics yet (and, for a workspace with an
 * industry, flags the posts that may be its leads), with the model each workspace
 * routes `classify` to (or the hub's default). The model is called outside any transaction (a short
 * one lists the batch and loads the model, another saves the labels and the call log). A model found
 * unusable stops its workspace; when it is the hub's default, every workspace using it waits for
 * the next pass instead of failing each item the same way.
 */
@Injectable()
export class ClassifyRunner {
  private running = false;

  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly router: LlmRouter,
    private readonly tenant: TenantTx,
    private readonly store: ItemStore,
  ) {}

  async tick(context?: ScheduleContext): Promise<ClassifySummary> {
    const total: ClassifySummary = { classified: 0, failed: 0, error: null };
    // One pass at a time in this process: a slow model must not stack passes over the same items.
    if (this.running) return total;
    this.running = true;
    try {
      const withTenant: ScheduleContext['withTenant'] =
        context?.withTenant ?? ((workspaceId, fn) => this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, () => fn(tx))));
      // Collecting workspaces, and those that set up leads (their screening needs topic labels).
      const { rows } = await this.pool.query<{ workspace_id: string }>('select workspace_id from lookup.classify_workspaces()');
      let hubDefaultDown = false;
      for (const { workspace_id: workspaceId } of rows) {
        try {
          const outcome = await this.classifyWorkspace(workspaceId, withTenant, hubDefaultDown);
          total.classified += outcome.classified;
          total.failed += outcome.failed;
          if (outcome.error) {
            total.error = outcome.error;
            if (outcome.error.hubDefault) hubDefaultDown = true;
            this.logger.warn({ code: outcome.error.code, model: outcome.error.model, workspaceId }, `classifier stopped: ${outcome.error.message}`);
          }
        } catch (err) {
          this.logger.error({ err, workspaceId }, 'classify tick failed for a workspace');
        }
      }
    } finally {
      this.running = false;
    }
    return total;
  }

  private async classifyWorkspace(
    workspaceId: string,
    withTenant: ScheduleContext['withTenant'],
    hubDefaultDown: boolean,
  ): Promise<{ classified: number; failed: number; error: (NonNullable<ClassifySummary['error']> & { model: string; hubDefault: boolean }) | null }> {
    const read = await withTenant(workspaceId, async (tx) => {
      const screening = await screeningIndustry(tx);
      // A workspace with an industry has the posts its screening still reads asked again when their
      // flag answers for another industry (it changed, or was confirmed after they came).
      const recheck = screening ? { industryId: screening.industry.id, since: new Date(Date.now() - screening.staleAfterHours * 3_600_000) } : null;
      // Routing reads the provider and opens its key: only for a workspace with something to classify.
      const waiting = await this.store.pendingTopics(CLASSIFY_BATCH, recheck);
      if (waiting.length === 0) return null;
      const routed = await this.router.forTask('classify');
      if (!routed || (routed.providerId === null && hubDefaultDown)) return null;
      const industry = screening?.industry ?? null;
      return { routed, pending: waiting, industryId: industry?.id ?? null, industry: industry && { nameEn: industry.nameEn, leadDefinition: industry.leadDefinition } };
    });
    if (!read) return { classified: 0, failed: 0, error: null };
    const { routed, pending, industryId, industry } = read;
    const labelled: { id: string; textRev: number; labels: TopicLabels & { industryId: string | null } }[] = [];
    const failed: { id: string; textRev: number }[] = [];
    const calls: LlmCallRecord[] = [];
    let error: { code: string; message: string; model: string; hubDefault: boolean } | null = null;
    for (const item of pending) {
      // An empty post has no topic and asks for nothing; no need to ask the model.
      if (!item.text.trim()) {
        labelled.push({ id: item.id, textRev: item.textRev, labels: { topics: [], industryMatch: industry ? false : null, industryId } });
        continue;
      }
      const result = await labelTopics(routed, item.text, industry);
      calls.push(result.record);
      if (result.ok) {
        labelled.push({ id: item.id, textRev: item.textRev, labels: { ...result.value, industryId } });
        continue;
      }
      // Only the item's own failure counts (an unusable reply, or a timeout: the post may be too long
      // for the model, and counting it keeps one such post from stopping every pass at the same
      // place). A rate limit, a broken upstream or a setup problem is not the item's fault.
      if (result.countsAgainstEntry) failed.push(item);
      if (result.stopsBatch) {
        error = { code: result.code, message: result.message, model: routed.model, hubDefault: routed.providerId === null };
        break;
      }
    }
    await withTenant(workspaceId, async (tx) => {
      for (const l of labelled) await this.store.saveTopics(l.id, l.textRev, l.labels, routed.model);
      for (const f of failed) await this.store.recordClassifyFailure(f.id, f.textRev);
      await recordLlmCalls(tx, workspaceId, calls);
      if (labelled.length > 0) await notify(tx, { type: 'items.changed', workspaceId });
      if (labelled.length + calls.length > 0) {
        await signal(
          tx,
          {
            kind: 'classify',
            scope: 'workspace',
            workspaceId,
            posts: labelled.length,
            matched: labelled.filter((l) => l.labels.industryMatch === true).length,
            llmCalls: calls.length,
            llmErrors: calls.filter((c) => !c.ok).length,
          },
          this.logger,
        );
      }
    });
    return { classified: labelled.length, failed: failed.length, error };
  }

}

/** One classify call: the post's topics, and with an industry whether it may be one of its leads. */
export function labelTopics(routed: RoutedModel, text: string, industry: ClassifyIndustry | null) {
  return callModel<TopicLabels>(routed, {
    task: 'classify',
    promptVersion: PROMPT_VERSION,
    request: {
      messages: [
        { role: 'system', content: systemPrompt(industry) },
        { role: 'user', content: userMessage(text) },
      ],
      schema: responseSchema(industry !== null),
      schemaName: 'topics',
      effort: 'low',
    },
    parse: (reply) => {
      const labels = parseLabelsReply(reply, industry !== null);
      return labels === null ? { error: 'the reply is not a JSON object of topic flags' } : { value: labels };
    },
  });
}
