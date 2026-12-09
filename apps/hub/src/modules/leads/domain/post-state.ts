import type { JobState, OutreachPostState } from '@gomfeed/contracts';

/** What the hub knows about one posting attempt: its job, its budget slot and the comment it left. */
export interface PostFacts {
  jobState: JobState;
  /** null: the job has no budget slot (it was not queued by an approval). */
  reservation: 'held' | 'used' | 'released' | 'extra' | null;
  /** A comment of this attempt is recorded (`posted_comments`), and whether a check found it. */
  posted: boolean;
  verified: boolean;
}

/**
 * The attempt as people see it. A recorded comment wins over the job's own state (an `unknown`
 * resolved as posted, a check that found it); an `unknown` stays `unknown` while it holds its
 * slot, and reads as `failed` once resolved as not posted (the slot went back). A write that failed
 * and gave its slot back stays `failed` even with a comment recorded: that comment was already on
 * the post (`DUPLICATE`), this attempt did not leave it.
 */
export function postStateOf(facts: PostFacts): OutreachPostState {
  if (facts.jobState === 'failed' && facts.reservation === 'released') return 'failed';
  if (facts.verified) return 'verified';
  if (facts.posted) return 'posted';
  switch (facts.jobState) {
    case 'queued':
    case 'leased':
      return 'scheduled';
    case 'started':
      return 'posting';
    case 'succeeded':
      return 'posted';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'unknown':
      return facts.reservation === 'released' ? 'failed' : 'unknown';
  }
}
