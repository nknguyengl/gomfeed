import { Inject, Injectable } from '@nestjs/common';
import type { RuntimeConfig } from '../../../platform/config.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HUB_CONFIG, LOGGER } from '../../../platform/nest/tokens.ts';
import { LlmRouter } from '../../llm/index.ts';
import { GROUP_PROBES_PER_DAY, GROUP_REVIEW_DAYS, reviewVerdict } from '../domain/group-rules.ts';
import { GroupNotices } from './group-notices.ts';
import { scoreSample } from './group-scorer.ts';
import { GroupStore, type ReviewDue } from './group-store.ts';

/** Admitted groups reviewed per tick at most: the rest wait for the next hour. */
export const REVIEWS_PER_TICK = 5;
/** Lines of each list in the weekly summary; the rest are counted only. */
const SUMMARY_LINES = 20;

export interface ReviewTickSummary {
  admitted: number;
  kept: number;
  retired: number;
}

/**
 * `discovery.review-tick` (hourly): first admits groups that waited for room (a retirement or a
 * replacement freed it), then reviews the enabled discovery groups whose last admission or review
 * is a week old, on what their pool feed delivered in that week. Only a dead group is retired; its
 * buyer rate is measured for the record and for capacity replacement. One tick in flight.
 */
@Injectable()
export class GroupReviewer {
  private inFlight: Promise<ReviewTickSummary> | null = null;
  private closing = false;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL' | 'GROUP_DISCOVERY'>,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly router: LlmRouter,
    private readonly store: GroupStore,
    private readonly notices: GroupNotices,
  ) {}

  async tick(): Promise<ReviewTickSummary | null> {
    if (!this.config.GROUP_DISCOVERY || !this.config.POOL || this.closing || this.inFlight) return null;
    this.inFlight = this.run().finally(() => {
      this.inFlight = null;
    });
    try {
      return await this.inFlight;
    } catch (err) {
      this.logger.error({ err }, 'discovery: review tick failed');
      return null;
    }
  }

  stop(): void {
    this.closing = true;
  }

  async idle(): Promise<void> {
    while (this.inFlight) await this.inFlight.catch(() => undefined);
  }

  private async run(): Promise<ReviewTickSummary> {
    const summary: ReviewTickSummary = { admitted: 0, kept: 0, retired: 0 };
    const industries = await this.store.discoveryIndustries();
    const names = new Map(industries.map((i) => [i.id, i.nameVi]));
    const admissions = await this.store.admitWaiting();
    summary.admitted = admissions.length;
    this.notices.admitted(admissions, (id) => names.get(id) ?? id);

    for (const due of await this.store.dueReviews(REVIEWS_PER_TICK)) {
      if (this.closing) break;
      const verdict = await this.review(due, industries);
      if (verdict === 'stopped') break;
      summary[verdict]++;
    }
    return summary;
  }

  /** Reviews one group; `stopped` when the model became unusable or the hub is shutting down (the group is reviewed next tick). */
  private async review(due: ReviewDue, industries: Awaited<ReturnType<GroupStore['discoveryIndustries']>>): Promise<'kept' | 'retired' | 'stopped'> {
    const window = await this.store.reviewWindow(due);
    const { verdict, reason } = reviewVerdict(window);
    // A dead group is retired whatever its posts say; a kept one is measured while the day's model budget has room.
    const industry = industries.find((i) => i.id === due.industryId);
    const routed = this.router.forHub('detect');
    const measure =
      verdict === 'kept' && industry && routed && window.texts.length > 0 && (await this.store.probesToday()) < GROUP_PROBES_PER_DAY
        ? await scoreSample(routed, window.texts, industry, () => this.closing)
        : null;
    if (measure?.stopped || measure?.interrupted) {
      await this.store.recordCalls(measure.calls.map((c) => ({ ...c, industryId: due.industryId })));
      this.logger.warn({ key: due.key, code: measure.stopped?.code ?? 'INTERRUPTED' }, 'discovery: review stopped; reviewed on the next tick');
      return 'stopped';
    }
    await this.store.finishReview({
      due,
      verdict,
      reason,
      newPosts: window.newPosts,
      leads: window.leads,
      buyerPosts: measure?.buyerPosts ?? 0,
      sampleSize: measure?.sampleSize ?? 0,
      promptVersion: measure?.promptVersion ?? null,
      model: measure ? (routed?.model ?? null) : null,
      calls: (measure?.calls ?? []).map((c) => ({ ...c, industryId: due.industryId })),
    });
    this.logger.info({ key: due.key, industryId: due.industryId, verdict, reason }, 'discovery: group reviewed');
    return verdict;
  }

  /** `discovery.weekly-summary`: what discovery admitted, kept and retired in the last 7 days, to the operators. */
  async weeklySummary(): Promise<string | null> {
    if (!this.config.GROUP_DISCOVERY || !this.config.POOL) return null;
    const verdicts = await this.store.recentVerdicts(GROUP_REVIEW_DAYS);
    const line = (v: (typeof verdicts)[number]) => `- ${v.industry}: ${v.title ?? v.key} (facebook.com/groups/${v.key}) — ${v.reason}`;
    const admitted = verdicts.filter((v) => v.verdict === 'admitted');
    const kept = verdicts.filter((v) => v.kind === 'review' && v.verdict === 'kept');
    const retired = verdicts.filter((v) => v.verdict === 'retired');
    const list = (title: string, rows: typeof verdicts) =>
      rows.length === 0
        ? []
        : [`${title} (${rows.length}):`, ...rows.slice(0, SUMMARY_LINES).map(line), ...(rows.length > SUMMARY_LINES ? [`… và ${rows.length - SUMMARY_LINES} nhóm khác`] : [])];
    const text = [
      `Discovery tuần qua: thêm ${admitted.length}, giữ ${kept.length}, tắt ${retired.length} nhóm Facebook.`,
      ...list('Đã thêm', admitted),
      ...list('Đã tắt', retired),
    ].join('\n');
    this.notices.send(text);
    return text;
  }
}
