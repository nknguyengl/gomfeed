import { Inject, Injectable } from '@nestjs/common';
import type { RuntimeConfig } from '../../../platform/config.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HUB_CONFIG, LOGGER } from '../../../platform/nest/tokens.ts';
import { readPublic, RSSHUB_CONCURRENCY, RSSHUB_FETCHER, RsshubSlots, type ReadOutcome, type RsshubFetcher } from '../../collect/index.ts';
import { callModel, LlmRouter, zodReply, type RoutedModel } from '../../llm/index.ts';
import {
  fitIndustryIds,
  GROUP_FIT_PROMPT,
  GROUP_FIT_SCHEMA,
  GroupFitReply,
  groupFitMessages,
} from '../domain/group-prompts.ts';
import {
  canonicalGroupKey,
  GROUP_MIN_SAMPLE,
  GROUP_PROBES_PER_DAY,
  GROUP_SAMPLE_POSTS,
  nameFilterHit,
  sampleVerdict,
} from '../domain/group-rules.ts';
import { GroupNotices } from './group-notices.ts';
import { scoreSample } from './group-scorer.ts';
import { GroupStore, type CallRecord, type DiscoveryIndustry, type ProbeClaim, type ProbeOutcome, type ProbeScore } from './group-store.ts';

/** Probes start at most this often (the schedule runs every 2 minutes; the margin absorbs its jitter). */
export const PROBE_SPACING_MS = 110_000;
/** Failed probes of different groups in a row that pause probing: anonymous reads may be blocked. */
export const PROBE_FAILURES_TO_PAUSE = 3;
export const PROBE_PAUSE_MS = 6 * 3_600_000;
/** Probing pauses this long when the hub's model is unusable, so groups are not read for nothing. */
export const PROBE_MODEL_PAUSE_MS = 3_600_000;

export interface ProbeTickSummary {
  started: boolean;
}

/**
 * `discovery.probe-tick`: reads one candidate group anonymously through the shared reader slots,
 * as a pool read would, and scores its sample posts for the industries it may serve. A probe
 * stores no post and creates no pool feed; an eligible group is admitted (see `GroupStore`).
 * One probe in flight; none while both reader slots are busy, so pool reads keep priority.
 */
@Injectable()
export class GroupProber {
  private inFlight: Promise<void> | null = null;
  private lastStarted = Number.NEGATIVE_INFINITY;
  private failedKeys: string[] = [];
  private pausedUntil = 0;
  private closing = false;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'POOL' | 'GROUP_DISCOVERY'>,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(RSSHUB_FETCHER) private readonly rsshub: RsshubFetcher,
    private readonly slots: RsshubSlots,
    private readonly router: LlmRouter,
    private readonly store: GroupStore,
    private readonly notices: GroupNotices,
  ) {}

  async tick(now = Date.now()): Promise<ProbeTickSummary> {
    this.notices.flush(now);
    if (!this.config.GROUP_DISCOVERY || !this.config.POOL || this.closing || this.inFlight) return { started: false };
    if (now < this.pausedUntil || now - this.lastStarted < PROBE_SPACING_MS) return { started: false };
    if (this.slots.load() >= RSSHUB_CONCURRENCY) return { started: false };
    const routed = this.router.forHub('detect');
    if (!routed) return { started: false };
    // In flight from the first await on, so a shutdown that comes meanwhile waits for it.
    const claiming = (async () => ((await this.store.probesToday()) >= GROUP_PROBES_PER_DAY ? null : this.store.claimProbe()))();
    this.inFlight = claiming
      .then((claim) => {
        if (!claim) return;
        this.lastStarted = now;
        return this.probe(claim, routed).catch((err: unknown) => this.logger.error({ err, groupKey: claim.key }, 'discovery: probe failed'));
      })
      .catch((err: unknown) => this.logger.error({ err }, 'discovery: probe claim failed'))
      .finally(() => {
        this.inFlight = null;
      });
    const claim = await claiming.catch(() => null);
    return { started: claim !== null };
  }

  /** Resolves once the probe in flight, if any, has been stored. */
  async idle(): Promise<void> {
    while (this.inFlight) await this.inFlight;
  }

  /** Shutdown: no new probe. */
  stop(): void {
    this.closing = true;
  }

  private async probe(claim: ProbeClaim, routed: RoutedModel): Promise<void> {
    const outcome = await this.measure(claim, routed);
    const industries = outcome.kind === 'scored' ? await this.store.discoveryIndustries() : [];
    const admissions = await this.store.finishProbe(claim, outcome);
    const names = new Map(industries.map((i) => [i.id, i.nameVi]));
    this.notices.admitted(admissions, (id) => names.get(id) ?? id);
    this.logger.info({ groupKey: claim.key, outcome: outcome.kind, admitted: admissions.length }, 'discovery: probe');
  }

  private async measure(claim: ProbeClaim, routed: RoutedModel): Promise<ProbeOutcome> {
    const searchIndustry = claim.foundBy === 'search' ? claim.foundIndustryId : null;
    const read = await this.read(claim.key);
    if (!read.ok) {
      if (read.code === 'INTERRUPTED') return { kind: 'released' };
      this.readFailed(claim.key, read.code);
      return { kind: 'failed', failure: 'unreadable', title: null, reason: `unreadable: ${read.code}`, industryId: searchIndustry };
    }
    this.failedKeys = [];
    const title = read.title ?? null;
    const term = nameFilterHit(title);
    if (title && term) return { kind: 'name_filtered', title, term, industryId: searchIndustry };
    const canonical = canonicalGroupKey(read.feed.items.map((i) => i.url));
    if (canonical && canonical !== claim.key && (await this.store.knownKey(canonical))) return { kind: 'duplicate', title, canonical };
    const texts = read.feed.items
      .map((i) => i.text.trim())
      .filter((t) => t.length > 0)
      .slice(0, GROUP_SAMPLE_POSTS);
    if (texts.length < GROUP_MIN_SAMPLE) {
      return { kind: 'failed', failure: 'too_few_posts', title, reason: `too few posts: ${texts.length} with text`, industryId: searchIndustry };
    }

    const live = await this.store.discoveryIndustries();
    const calls: CallRecord[] = [];
    let wanted: string[];
    if (searchIndustry) wanted = [searchIndustry];
    else {
      const fit = await this.fit(title, texts, live);
      calls.push(...fit.calls);
      if (fit.stopped) return this.modelStopped(calls);
      wanted = fit.industryIds;
    }
    const scorable = new Set(await this.store.scorableIndustries(claim.id, claim.key, wanted));
    const scores: ProbeScore[] = [];
    let promptVersion = '';
    for (const industry of live.filter((i) => scorable.has(i.id))) {
      const sample = await scoreSample(routed, texts, industry, () => this.closing);
      calls.push(...sample.calls);
      promptVersion = sample.promptVersion;
      if (sample.interrupted) return { kind: 'released', calls };
      if (sample.stopped) return this.modelStopped(calls);
      const verdict = sampleVerdict(sample.buyerPosts, sample.sampleSize);
      if (verdict === 'not_judged') {
        // The model answered, but too few of its replies were usable: like a group with too few posts.
        this.logger.warn({ groupKey: claim.key, industryId: industry.id, scored: sample.sampleSize }, 'discovery: sample not judged');
        const reason = `not judged: ${sample.sampleSize} of ${texts.length} posts scored`;
        return { kind: 'failed', failure: 'too_few_posts', title, reason, industryId: searchIndustry, calls };
      }
      scores.push({ industryId: industry.id, buyerPosts: sample.buyerPosts, sampleSize: sample.sampleSize, eligible: verdict === 'eligible' });
    }
    return { kind: 'scored', title, scores, calls, promptVersion, model: routed.model };
  }

  private async read(key: string): Promise<ReadOutcome> {
    await this.slots.acquire('workspace');
    try {
      return await readPublic(this.rsshub, { channel: 'facebook', action: 'group', params: { group: key }, maxItems: GROUP_SAMPLE_POSTS }, () => this.closing);
    } finally {
      this.slots.release('workspace');
    }
  }

  /** The hub's model is unusable: the candidate is due again, and probing pauses for PROBE_MODEL_PAUSE_MS. */
  private modelStopped(calls: readonly CallRecord[]): ProbeOutcome {
    this.pausedUntil = this.lastStarted + PROBE_MODEL_PAUSE_MS;
    this.logger.warn('discovery: probes paused, the model is unavailable');
    return { kind: 'released', calls };
  }

  /** Counts a failed read; PROBE_FAILURES_TO_PAUSE of different groups in a row pause probing. */
  private readFailed(key: string, code: string): void {
    if (!this.failedKeys.includes(key)) this.failedKeys.push(key);
    if (this.failedKeys.length < PROBE_FAILURES_TO_PAUSE) return;
    this.failedKeys = [];
    this.pausedUntil = this.lastStarted + PROBE_PAUSE_MS;
    this.logger.warn({ code }, 'discovery: probes paused after failed reads in a row');
    this.notices.send(
      `Discovery: ${PROBE_FAILURES_TO_PAUSE} lần đọc nhóm Facebook công khai liên tiếp bị lỗi (${code}). ` +
        `Tạm dừng probe ${PROBE_PAUSE_MS / 3_600_000} giờ. Có thể Facebook đang chặn đọc ẩn danh từ IP của hub.`,
    );
  }

  /**
   * The live industries a group from an account feed may serve, by one `group-fit@v1` call on the
   * hub's model. A reply that cannot be used fits no industry; an unusable model stops the probe.
   */
  private async fit(
    title: string | null,
    texts: readonly string[],
    live: readonly DiscoveryIndustry[],
  ): Promise<{ industryIds: string[]; calls: CallRecord[]; stopped: boolean }> {
    if (live.length === 0) return { industryIds: [], calls: [], stopped: false };
    const routed = this.router.forHub('suggest_industry') ?? this.router.forHub('detect');
    if (!routed) return { industryIds: [], calls: [], stopped: true };
    const industries = live.map((i) => ({ id: i.id, nameEn: i.nameEn, leadDefinition: i.leadDefinition }));
    const messages = groupFitMessages(title, texts, industries);
    const result = await callModel(routed, {
      task: 'suggest_industry',
      promptVersion: GROUP_FIT_PROMPT,
      request: {
        messages: [
          { role: 'system', content: messages.system },
          { role: 'user', content: messages.user },
        ],
        schema: GROUP_FIT_SCHEMA,
        schemaName: 'group_fit',
        effort: 'low',
      },
      parse: zodReply(GroupFitReply),
    });
    const calls = [{ ...result.record, industryId: null }];
    if (result.ok) return { industryIds: fitIndustryIds(result.value, industries), calls, stopped: false };
    return { industryIds: [], calls, stopped: result.stopsBatch };
  }
}
