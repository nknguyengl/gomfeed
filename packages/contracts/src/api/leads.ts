import { z } from 'zod';
import { ItemId, LeadId, MemberId, SocialAccountId, SourceId } from '../ids.ts';
import { SkipKind } from './approval.ts';
import { Timestamp } from './common.ts';
import { OutreachPost } from './outreach.ts';
import { Channel } from './sources.ts';

/**
 * Lead lifecycle: detected → drafted → pending_approval → approved → dispatched → posted →
 * verified; detected | drafted | pending_approval → skipped; dispatched → failed | unknown;
 * unknown → posted | approved (a new attempt); approved → drafted (the post job was cancelled
 * before it started); failed → approved (approved again); detected | drafted | pending_approval →
 * stale; drafted | pending_approval → posted (a member posted it by hand). Every change bumps
 * `version`.
 */
export const LEAD_STATUSES = [
  'detected',
  'drafted',
  'pending_approval',
  'approved',
  'dispatched',
  'posted',
  'verified',
  'skipped',
  'failed',
  'unknown',
  'stale',
] as const;
export const LeadStatus = z.enum(LEAD_STATUSES);
export type LeadStatus = z.infer<typeof LeadStatus>;

const Unit = z.number().min(0).max(1);

/** Each criterion in [0, 1]; `score` is their weighted sum, computed by the hub. */
export const ScoreBreakdown = z.strictObject({
  /** The author needs the work done themselves (not an agency reselling, not a job ad). */
  realClient: Unit,
  budgetOrDeadline: Unit,
  serviceMatch: Unit,
  detail: Unit,
  /** From the post's age, not from the model. */
  freshness: Unit,
});
export type ScoreBreakdown = z.infer<typeof ScoreBreakdown>;

/** Weights of `ScoreBreakdown`; they add up to 1. */
export const SCORE_WEIGHTS = {
  realClient: 0.3,
  budgetOrDeadline: 0.15,
  serviceMatch: 0.3,
  detail: 0.1,
  freshness: 0.15,
} as const satisfies Record<keyof ScoreBreakdown, number>;

/**
 * The comment to post. `model`/`promptVersion` name the model draft it started from (null: a
 * member wrote it from scratch); `editedBy`/`editedAt` are set once a member changed the text.
 */
export const LeadDraft = z.strictObject({
  text: z.string(),
  model: z.string().nullable(),
  promptVersion: z.string().nullable(),
  draftedAt: Timestamp,
  editedBy: MemberId.nullable(),
  editedAt: Timestamp.nullable(),
  /**
   * An AI assistant changed the text through an API key and no member has edited or saved it since.
   * Auto-post leaves such a lead alone; a member may still approve it, which does not clear this.
   */
  needsReview: z.boolean(),
});
export type LeadDraft = z.infer<typeof LeadDraft>;

export const Lead = z.strictObject({
  id: LeadId,
  /** Pass it back on claim, release, draft edits and decisions; a stale one is `CONFLICT`. */
  version: z.number().int().positive(),
  status: LeadStatus,
  item: z.strictObject({
    id: ItemId,
    channel: Channel,
    url: z.string(),
    author: z.string().nullable(),
    text: z.string(),
    postedAt: Timestamp.nullable(),
  }),
  /** Sources that read the post. */
  sourceIds: z.array(SourceId),
  /** null: not scored yet. */
  score: Unit.nullable(),
  scoreBreakdown: ScoreBreakdown.nullable(),
  /** The model's one-line reason for the score. */
  scoreReason: z.string().nullable(),
  /** The workspace already has a lead from this author on this channel in the 7 days before. */
  authorRecentlyContacted: z.boolean(),
  /** null: in the shared pool. */
  assignee: MemberId.nullable(),
  /** When the assignee claimed it; an unworked claim is released after 2 hours. */
  claimedAt: Timestamp.nullable(),
  draft: LeadDraft.nullable(),
  /** Set when the lead was approved: the account to post with, who approved (null: auto-post) and when. */
  approval: z
    .strictObject({
      accountId: SocialAccountId,
      by: MemberId.nullable(),
      at: Timestamp,
    })
    .nullable(),
  /**
   * Set when a member posted the comment themselves and marked the lead posted: who and when. The
   * text they posted is `draft.text`. No agent checks such a comment or tracks its replies.
   */
  manualPost: z.strictObject({ by: MemberId, at: Timestamp }).nullable(),
  /** Set on a skipped lead whose member said why: `not_a_lead` the post is not a customer. */
  skipKind: SkipKind.nullable(),
  /** The latest posting attempt of an approved lead; null before approval. */
  post: OutreachPost.pick({ jobId: true, attempt: true, state: true, notBefore: true, commentUrl: true, error: true }).nullable(),
  detectedAt: Timestamp,
  updatedAt: Timestamp,
});
export type Lead = z.infer<typeof Lead>;

/** A lead scored at least this high is a hot lead, on every screen. */
export const HOT_SCORE = 0.75;

/** Orders of `GET /api/w/:ws/leads`: `score` (the default) puts the best first, `recent` the newest. */
export const LeadSort = z.enum(['score', 'recent']);
export type LeadSort = z.infer<typeof LeadSort>;

/**
 * `GET /api/w/:ws/leads` (`lead:read`): best first (score descending, unscored last, then newest),
 * or with `sort=recent` newest first by detection time. `assignee`: `me`, `none` (the pool) or a
 * member id. `channel` keeps the leads of posts from that channel. `since` keeps the leads detected
 * at or after it.
 */
export const LeadQuery = z.strictObject({
  status: LeadStatus.optional(),
  assignee: z.union([z.literal('me'), z.literal('none'), MemberId]).optional(),
  minScore: z.coerce.number().min(0).max(1).optional(),
  channel: Channel.optional(),
  since: Timestamp.optional(),
  sort: LeadSort.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type LeadQuery = z.infer<typeof LeadQuery>;

export const LeadPage = z.strictObject({
  items: z.array(Lead),
  /** null on the last page. */
  nextCursor: z.string().nullable(),
});
export type LeadPage = z.infer<typeof LeadPage>;

/**
 * `GET /api/w/:ws/leads/counts` (`lead:read`): every lead of the workspace, those with a reply
 * posted (posted or verified), and of those the ones a member posted by hand.
 */
export const LeadCounts = z.strictObject({
  total: z.number().int().min(0),
  posted: z.number().int().min(0),
  postedManually: z.number().int().min(0),
});
export type LeadCounts = z.infer<typeof LeadCounts>;

export const LEAD_EVENT_KINDS = [
  'detected',
  'scored',
  'drafted',
  'claimed',
  'released',
  'assigned',
  'stale',
  'draft_edited',
  'approved',
  'skipped',
  // By the hub: the approved lead's account was deleted, so it went back to `drafted`.
  'approval_revoked',
  // Posting, by the hub from the job's progress, or by a member resolving an `unknown`.
  'dispatch_cancelled',
  'dispatched',
  'posted',
  'verified',
  'post_failed',
  'post_unknown',
  'unknown_resolved',
  // By a member: they posted the comment themselves, outside the hub.
  'posted_manually',
] as const;
export const LeadEventKind = z.enum(LEAD_EVENT_KINDS);
export type LeadEventKind = z.infer<typeof LeadEventKind>;

export const LeadEvent = z.strictObject({
  kind: LeadEventKind,
  fromStatus: LeadStatus.nullable(),
  toStatus: LeadStatus,
  /** null: the hub did it (a job, a rule, the 2-hour release). */
  actor: MemberId.nullable(),
  at: Timestamp,
});
export type LeadEvent = z.infer<typeof LeadEvent>;

/** `GET /api/w/:ws/leads/:id` (`lead:read`): the lead and its history, oldest first. */
export const LeadDetail = z.strictObject({
  lead: Lead,
  events: z.array(LeadEvent),
});
export type LeadDetail = z.infer<typeof LeadDetail>;

/**
 * `POST /api/w/:ws/leads/:id/claim` (`lead:claim`) → `Lead`. 409 `CONFLICT` when `version` is
 * stale or another member holds the lead; claiming a lead you hold again is a no-op.
 * `POST /api/w/:ws/leads/:id/release` (`lead:claim`, the holder only; `lead:configure` may release
 * anyone's) → `Lead`, back to the pool.
 */
export const LeadVersionInput = z.strictObject({ version: z.number().int().positive() });
export type LeadVersionInput = z.infer<typeof LeadVersionInput>;
