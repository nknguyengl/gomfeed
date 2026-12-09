import { z } from 'zod';
import { ReplyPlatform } from '../agent-protocol.ts';
import { LeadId, ReplyId } from '../ids.ts';
import { Timestamp } from './common.ts';

/**
 * A reply someone left under a comment the workspace posted on a lead. "Seen" is per workspace:
 * the first member to mark it clears it for everyone.
 */
export const Reply = z.strictObject({
  id: ReplyId,
  leadId: LeadId,
  platform: ReplyPlatform,
  author: z.string(),
  authorUrl: z.string().nullable(),
  text: z.string(),
  /** Link to the reply itself; null when the page showed none. */
  url: z.string().nullable(),
  publishedAt: Timestamp.nullable(),
  firstSeenAt: Timestamp,
  seenAt: Timestamp.nullable(),
  /** Name of the member who marked it seen; null when unseen or that member left. */
  seenByName: z.string().nullable(),
  /** Our comment the reply is under. */
  comment: z.strictObject({
    text: z.string(),
    url: z.string().nullable(),
    postedAt: Timestamp,
  }),
  /** The post the comment is under. */
  post: z.strictObject({
    url: z.string(),
    author: z.string().nullable(),
  }),
});
export type Reply = z.infer<typeof Reply>;

/** Query strings carry booleans as text; `z.coerce.boolean` would read `'false'` as true. */
const QueryFlag = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);

/**
 * `GET /api/w/:ws/replies` (`lead:read`): newest first. `cursor` is the `nextCursor` of the
 * previous page; `unseen` keeps only replies nobody marked seen.
 */
export const ReplyQuery = z.strictObject({
  cursor: z.string().max(200).optional(),
  unseen: QueryFlag.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ReplyQuery = z.infer<typeof ReplyQuery>;

export const ReplyPage = z.strictObject({
  replies: z.array(Reply),
  /** null on the last page. */
  nextCursor: z.string().nullable(),
});
export type ReplyPage = z.infer<typeof ReplyPage>;

/**
 * `POST /api/w/:ws/replies/seen` (`lead:read`) → `MarkRepliesSeenResult`. Either the listed
 * replies, or every reply first seen at or before `upTo` (the "mark all seen" of the list shown).
 * Replies already seen keep who saw them first.
 */
export const MarkRepliesSeen = z.union([
  z.strictObject({ ids: z.array(ReplyId).min(1).max(100) }),
  z.strictObject({ upTo: Timestamp }),
]);
export type MarkRepliesSeen = z.infer<typeof MarkRepliesSeen>;

export const MarkRepliesSeenResult = z.strictObject({ updated: z.number().int().min(0) });
export type MarkRepliesSeenResult = z.infer<typeof MarkRepliesSeenResult>;

/** Count stops at this many; the SPA shows "99+" from 100 on. */
export const UNSEEN_REPLIES_CAP = 100;

/** `GET /api/w/:ws/replies/unseen-count` (`lead:read`). */
export const UnseenReplies = z.strictObject({ count: z.number().int().min(0).max(UNSEEN_REPLIES_CAP) });
export type UnseenReplies = z.infer<typeof UnseenReplies>;
