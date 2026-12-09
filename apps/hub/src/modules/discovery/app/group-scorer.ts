import { CURRENT_PROMPTS, detectCall } from '../../leads/index.ts';
import { callModel, type RoutedModel } from '../../llm/index.ts';
import type { CallRecord, DiscoveryIndustry } from './group-store.ts';

export interface SampleScore {
  /** Posts the model judged; a post whose call failed is left out. */
  sampleSize: number;
  buyerPosts: number;
  calls: CallRecord[];
  promptVersion: string;
  /** Set when the model became unusable mid-sample: the rest was not scored. */
  stopped: { code: string; message: string } | null;
  /** The hub began to shut down mid-sample: the rest was not scored. */
  interrupted: boolean;
}

/**
 * Judges each post with the lead detect prompt for the industry, with the industry's default
 * service profile in place of a workspace's: one call per post, on the hub's `detect` model.
 * A buyer post is one the prompt calls a lead. `closing` is checked before each call.
 */
export async function scoreSample(
  routed: RoutedModel,
  texts: readonly string[],
  industry: DiscoveryIndustry,
  closing: () => boolean = () => false,
): Promise<SampleScore> {
  const promptVersion = CURRENT_PROMPTS.detect;
  const context = {
    profile: industry.profile,
    industry: { nameEn: industry.nameEn, leadDefinition: industry.leadDefinition, scoreCriteria: industry.scoreCriteria },
  };
  const score: SampleScore = { sampleSize: 0, buyerPosts: 0, calls: [], promptVersion, stopped: null, interrupted: false };
  for (const text of texts) {
    if (closing()) {
      score.interrupted = true;
      break;
    }
    const result = await callModel(routed, detectCall({ text, author: null, channel: 'facebook' }, context, promptVersion));
    score.calls.push({ ...result.record, industryId: industry.id });
    if (result.ok) {
      score.sampleSize++;
      if (result.value.isLead) score.buyerPosts++;
      continue;
    }
    if (result.stopsBatch) {
      score.stopped = { code: result.code, message: result.message };
      break;
    }
  }
  return score;
}
