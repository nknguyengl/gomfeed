import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { POOL_DB, type PoolDb } from '../../../platform/db/with-pool.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HUB_CONFIG, LOGGER } from '../../../platform/nest/tokens.ts';
import { signal } from '../../../platform/signals.ts';
import { CLASSIFY_MAX_ATTEMPTS, lockPoolRevs, POOL_SEED_DAYS, poolLlmCalls } from '../../collect/index.ts';
import { LlmRouter, type LlmCallRecord, type RoutedModel } from '../../llm/index.ts';
import type { ClassifyIndustry, TopicLabels } from '../domain/topic-prompt.ts';
import { CLASSIFY_BATCH, labelTopics } from './classify-runner.ts';

/**
 * Pool classify calls one tick makes at most, over every industry: a new catalog feed (20 posts
 * for each industry listing it) must not take the provider's rate limit from workspace classify.
 */
export const POOL_CLASSIFY_CAP = 60;

/**
 * Pool classify calls in 24 hours for one priority industry no workspace uses yet: warming its pool
 * up is paid for with the hub's key and no customer's work waits on it.
 */
export const POOL_WARMUP_CALLS_PER_DAY = 300;

/**
 * While the hub model fails, a post seen this long ago and still unlabelled is given a label with
 * no verdict, so delivery is not held back by an outage; the receiving workspace's classifier
 * labels it as it labels a live read.
 */
export const POOL_LABEL_WAIT_MINUTES = 30;

export interface PoolClassifySummary {
  classified: number;
  failed: number;
  /** Set when the pass stopped early because the hub model is unusable. */
  error: { code: string; message: string } | null;
}

interface PendingLabel {
  poolItemId: string;
  industryId: string;
  textRev: number;
  text: string;
}

type IndustryRow = { id: string; name_en: string; lead_definition: string; live: boolean; calls_today: number };

/**
 * `classify.pool-tick`: labels each pool post once per live or priority industry whose catalog lists one of its
 * feeds, with the hub's classify model (never a workspace route). The
 * prompt reads only the post text and the industry's `nameEn` and `leadDefinition`, so one label
 * serves every workspace of the industry. As in `ClassifyRunner`, the model is called outside any
 * transaction; labels and the call log are saved in one pool transaction afterwards.
 */
@Injectable()
export class PoolClassifier {
  private running = false;

  constructor(
    @Inject(POOL_DB) private readonly db: PoolDb,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL'>,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly router: LlmRouter,
  ) {}

  async tick(): Promise<PoolClassifySummary> {
    const total: PoolClassifySummary = { classified: 0, failed: 0, error: null };
    if (!this.config.POOL || this.running) return total;
    const routed = this.router.forHub('classify');
    if (!routed) return total;
    this.running = true;
    try {
      const { industries, pending } = await this.db.withPool((tx) => this.pending(tx));
      let budget = POOL_CLASSIFY_CAP;
      for (const industry of industries) {
        if (budget <= 0 || total.error) break;
        const batch = pending.filter((p) => p.industryId === industry.id);
        if (batch.length === 0) continue;
        const allowed = industry.live ? budget : Math.min(budget, POOL_WARMUP_CALLS_PER_DAY - industry.calls_today);
        if (allowed <= 0) continue;
        const outcome = await this.classifyIndustry(routed, industry, batch, allowed);
        budget -= outcome.calls;
        total.classified += outcome.classified;
        total.failed += outcome.failed;
        if (outcome.error) {
          total.error = outcome.error;
          this.logger.warn({ code: outcome.error.code, model: routed.model, industryId: industry.id }, `pool classifier stopped: ${outcome.error.message}`);
        }
      }
      if (total.error) await this.db.withPool((tx) => this.releaseWaiting(tx));
    } finally {
      this.running = false;
    }
    return total;
  }

  /**
   * The live and priority industries, live first, each with its pool classify calls of the last 24
   * hours, and per industry up to CLASSIFY_BATCH posts of its catalog's feeds whose
   * current text has no saved label and has failed fewer than CLASSIFY_MAX_ATTEMPTS times, newest first.
   * Only posts of the seed window: a feed the pool has read for months, newly listed by another
   * industry, does not get its whole history labelled and delivered.
   */
  private async pending(tx: Tx): Promise<{ industries: IndustryRow[]; pending: PendingLabel[] }> {
    const industries = await tx.execute<IndustryRow>(sql`
      select i.id, i.name_en, i.lead_definition, (i.id in (select industry_id from lookup.live_industries())) as live,
             (select count(*)::int from pool_llm_calls c where c.industry_id = i.id and c.task = 'classify' and c.created_at > now() - interval '1 day') as calls_today
      from industries i
      where i.id in (select industry_id from lookup.pool_industries())
      order by live desc, i.id`);
    const pending = await tx.execute<{ pool_item_id: string; industry_id: string; text_rev: string; text: string }>(sql`
      select p.pool_item_id, p.industry_id, p.text_rev, p.text from lookup.pool_industries() ind
      cross join lateral (
        select i.id as pool_item_id, ind.industry_id, i.text_rev, i.text
        from pool_items i
        left join pool_item_labels l on l.pool_item_id = i.id and l.industry_id = ind.industry_id
        where exists (
            select 1 from pool_item_feeds f join pool_feeds d on d.id = f.feed_id
            join lookup.pool_catalog() c on c.channel = d.channel and c.action = d.action and c.params = d.params
            where f.pool_item_id = i.id and c.industry_id = ind.industry_id)
          and (l.pool_item_id is null or l.text_rev < i.text_rev or (l.rev is null and l.failures < ${CLASSIFY_MAX_ATTEMPTS}))
          and coalesce(i.posted_at, i.first_seen_at) > now() - make_interval(days => ${POOL_SEED_DAYS})
        order by coalesce(i.posted_at, i.first_seen_at) desc, i.id desc
        limit ${CLASSIFY_BATCH}) p`);
    return {
      industries: industries.rows,
      pending: pending.rows.map((r) => ({ poolItemId: r.pool_item_id, industryId: r.industry_id, textRev: Number(r.text_rev), text: r.text })),
    };
  }

  private async classifyIndustry(
    routed: RoutedModel,
    row: IndustryRow,
    batch: readonly PendingLabel[],
    budget: number,
  ): Promise<{ classified: number; failed: number; calls: number; error: { code: string; message: string } | null }> {
    const industry: ClassifyIndustry = { nameEn: row.name_en, leadDefinition: row.lead_definition };
    const labelled: { item: PendingLabel; labels: TopicLabels }[] = [];
    const failed: PendingLabel[] = [];
    const calls: LlmCallRecord[] = [];
    let error: { code: string; message: string } | null = null;
    for (const item of batch) {
      // An empty post has no topic and asks for nothing; no need to ask the model.
      if (!item.text.trim()) {
        labelled.push({ item, labels: { topics: [], industryMatch: false } });
        continue;
      }
      if (calls.length >= budget) break;
      const result = await labelTopics(routed, item.text, industry);
      calls.push(result.record);
      if (result.ok) {
        labelled.push({ item, labels: result.value });
        continue;
      }
      // As in ClassifyRunner: only the post's own failure counts against it.
      if (result.countsAgainstEntry) failed.push(item);
      if (result.stopsBatch) {
        error = { code: result.code, message: result.message };
        break;
      }
    }
    await this.db.withPool(async (tx) => {
      // Before the first label row lock: saved labels take revs in commit order.
      if (labelled.length > 0 || failed.length > 0) await lockPoolRevs(tx);
      for (const { item, labels } of labelled) {
        await tx.execute(sql`
          insert into pool_item_labels as l (pool_item_id, industry_id, text_rev, topics, industry_match, model, failures, rev, classified_at)
          values (${item.poolItemId}, ${item.industryId}, ${item.textRev}, ${JSON.stringify(labels.topics)}::jsonb, ${labels.industryMatch},
                  ${routed.model}, 0, nextval('pool_rev_seq'), now())
          on conflict (pool_item_id, industry_id) do update
            set text_rev = excluded.text_rev, topics = excluded.topics, industry_match = excluded.industry_match,
                model = excluded.model, failures = 0, rev = excluded.rev, classified_at = excluded.classified_at
            where l.text_rev <= excluded.text_rev`);
      }
      for (const item of failed) await this.recordFailure(tx, item, routed.model);
      if (calls.length > 0) await tx.insert(poolLlmCalls).values(calls.map((c) => ({ ...c, industryId: row.id })));
      if (labelled.length + calls.length > 0) {
        await signal(
          tx,
          {
            kind: 'classify',
            scope: 'pool',
            industryId: row.id,
            posts: labelled.length,
            matched: labelled.filter((l) => l.labels.industryMatch === true).length,
            llmCalls: calls.length,
            llmErrors: calls.filter((c) => !c.ok).length,
          },
          this.logger,
        );
      }
    });
    return { classified: labelled.length, failed: failed.length, calls: calls.length, error };
  }

  /**
   * Gives every post of the seed window that was first seen more than POOL_LABEL_WAIT_MINUTES ago
   * and holds no saved label, for a live industry listing one of its feeds, a label with no topics
   * and no verdict. Called only when the hub model stopped a pass. An edit of a post whose earlier
   * label is still saved keeps waiting: its earlier text was delivered. A priority industry no
   * workspace uses has no delivery to hold back, so its posts keep waiting for a real label.
   */
  private async releaseWaiting(tx: Tx): Promise<void> {
    await lockPoolRevs(tx);
    await tx.execute(sql`
      insert into pool_item_labels as l (pool_item_id, industry_id, text_rev, topics, failures, rev, classified_at)
      select w.pool_item_id, w.industry_id, w.text_rev, '[]'::jsonb, 0, nextval('pool_rev_seq'), now()
      from (
        select distinct i.id as pool_item_id, ind.industry_id, i.text_rev
        from lookup.live_industries() ind
        join lookup.pool_catalog() c on c.industry_id = ind.industry_id
        join pool_feeds d on d.channel = c.channel and d.action = c.action and d.params = c.params
        join pool_item_feeds f on f.feed_id = d.id
        join pool_items i on i.id = f.pool_item_id
        left join pool_item_labels x on x.pool_item_id = i.id and x.industry_id = ind.industry_id
        where (x.pool_item_id is null or x.rev is null)
          and i.first_seen_at < now() - make_interval(mins => ${POOL_LABEL_WAIT_MINUTES})
          and coalesce(i.posted_at, i.first_seen_at) > now() - make_interval(days => ${POOL_SEED_DAYS})
        order by i.text_rev) w
      on conflict (pool_item_id, industry_id) do update
        set text_rev = excluded.text_rev, topics = excluded.topics, industry_match = null, model = null,
            failures = 0, rev = excluded.rev, classified_at = excluded.classified_at
        where l.rev is null`);
  }

  /**
   * One more failed attempt at the post's current text (a failure of an older text starts the
   * count again). At CLASSIFY_MAX_ATTEMPTS the label is saved with no topics and no industry
   * verdict, so delivery is not held back; the receiving workspace's classifier may label it.
   */
  private async recordFailure(tx: Tx, item: PendingLabel, model: string): Promise<void> {
    const { rows } = await tx.execute<{ failures: number }>(sql`
      insert into pool_item_labels as l (pool_item_id, industry_id, text_rev, failures)
      values (${item.poolItemId}, ${item.industryId}, ${item.textRev}, 1)
      on conflict (pool_item_id, industry_id) do update
        set failures = case when l.text_rev = excluded.text_rev then l.failures + 1 else 1 end,
            text_rev = excluded.text_rev, topics = null, industry_match = null, model = null, rev = null, classified_at = null
        where l.text_rev < excluded.text_rev or (l.text_rev = excluded.text_rev and l.rev is null)
      returning l.failures`);
    if ((rows[0]?.failures ?? 0) < CLASSIFY_MAX_ATTEMPTS) return;
    await tx.execute(sql`
      update pool_item_labels
      set topics = '[]'::jsonb, industry_match = null, model = ${model}, rev = nextval('pool_rev_seq'), classified_at = now()
      where pool_item_id = ${item.poolItemId} and industry_id = ${item.industryId} and text_rev = ${item.textRev} and rev is null`);
  }

}
