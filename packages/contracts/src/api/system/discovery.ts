import { z } from 'zod';
import { IndustryId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { pageOf, pageQuery } from '../paging.ts';
import { SystemReason } from './writes.ts';

/** States of a Facebook group the finder found (`group_candidates.state`). */
export const GROUP_CANDIDATE_STATES = ['new', 'probed', 'unreadable', 'name_filtered', 'too_few_posts', 'duplicate'] as const;
export const GroupCandidateState = z.enum(GROUP_CANDIDATE_STATES);
export type GroupCandidateState = z.infer<typeof GroupCandidateState>;

/** How the finder came upon a group: a web search, or a link in a feed it reads. */
export const GROUP_FOUND_BY = ['search', 'feed'] as const;
export const GroupFoundBy = z.enum(GROUP_FOUND_BY);

/** `probe`: scored before admission; `review`: scored again while in a catalog. */
export const GROUP_SCORE_KINDS = ['probe', 'review'] as const;
export const GroupScoreKind = z.enum(GROUP_SCORE_KINDS);

export const GROUP_SCORE_VERDICTS = ['admitted', 'rejected', 'kept', 'retired', 'over_capacity'] as const;
export const GroupScoreVerdict = z.enum(GROUP_SCORE_VERDICTS);
export type GroupScoreVerdict = z.infer<typeof GroupScoreVerdict>;

export const SYSTEM_GROUP_CANDIDATE_SORT_FIELDS = ['createdAt'] as const;

/**
 * Query of `GET /api/system/group-discovery`: the groups the finder found, newest first. With
 * `industryId`, the groups found for that industry or scored for it.
 */
export const SystemGroupCandidateQuery = pageQuery(SYSTEM_GROUP_CANDIDATE_SORT_FIELDS, { field: 'createdAt', dir: 'desc' }).extend({
  industryId: IndustryId.optional(),
  state: GroupCandidateState.optional(),
});
export type SystemGroupCandidateQuery = z.infer<typeof SystemGroupCandidateQuery>;

/** The latest score of a group for one industry. */
export const SystemGroupScore = z.strictObject({
  industryId: IndustryId,
  industry: z.string(),
  kind: GroupScoreKind,
  buyerPosts: z.number().int().min(0),
  sampleSize: z.number().int().min(0),
  /** New posts in the review window; null on a probe. */
  newPosts: z.number().int().min(0).nullable(),
  verdict: GroupScoreVerdict,
  reason: z.string(),
  scoredAt: Timestamp,
});
export type SystemGroupScore = z.infer<typeof SystemGroupScore>;

export const SystemGroupCandidate = z.strictObject({
  /** The group's key in its Facebook link (`facebook.com/groups/<key>`). */
  key: z.string(),
  title: z.string().nullable(),
  state: GroupCandidateState,
  foundBy: GroupFoundBy,
  probeCount: z.number().int().min(0),
  lastProbedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  /** One per industry it was scored for, by industry name. */
  scores: z.array(SystemGroupScore),
});
export type SystemGroupCandidate = z.infer<typeof SystemGroupCandidate>;

export const SystemGroupCandidatePage = pageOf(SystemGroupCandidate);
export type SystemGroupCandidatePage = z.infer<typeof SystemGroupCandidatePage>;

/** Query of `GET /api/system/group-discovery/searches`. */
export const SystemGroupSearchQuery = z.strictObject({ industryId: IndustryId.optional() });
export type SystemGroupSearchQuery = z.infer<typeof SystemGroupSearchQuery>;

/** One web search of the finder. */
export const SystemGroupSearch = z.strictObject({
  industryId: IndustryId,
  industry: z.string(),
  query: z.string(),
  engine: z.string(),
  ok: z.boolean(),
  errorCode: z.string().nullable(),
  resultCount: z.number().int().min(0),
  searchedAt: Timestamp,
});
export type SystemGroupSearch = z.infer<typeof SystemGroupSearch>;

/** The most searches one answer lists; the hub searches far fewer in the window. */
export const GROUP_SEARCHES_LISTED = 200;

/** `GET /api/system/group-discovery/searches`: the searches of the last `days` days, newest first. */
export const SystemGroupSearchList = z.strictObject({
  days: z.number().int().min(1),
  items: z.array(SystemGroupSearch).max(GROUP_SEARCHES_LISTED),
});
export type SystemGroupSearchList = z.infer<typeof SystemGroupSearchList>;

/** `POST /api/system/group-discovery/requests`: search for the industry's groups on the finder's next run. */
export const RequestGroupSearchBody = z.strictObject({ industryId: IndustryId, reason: SystemReason });
export type RequestGroupSearchBody = z.infer<typeof RequestGroupSearchBody>;

export const GroupSearchRequested = z.strictObject({
  industryId: IndustryId,
  /** The industry's Vietnamese name. */
  industry: z.string(),
  requestedAt: Timestamp,
});
export type GroupSearchRequested = z.infer<typeof GroupSearchRequested>;

/**
 * `POST /api/system/group-discovery/runs` (202, same body as a request): the finder searches the
 * industry's groups now, outside its weekly budget; the searches show up as they are sent.
 */
export const GroupSearchStarted = z.strictObject({
  industryId: IndustryId,
  /** The industry's Vietnamese name. */
  industry: z.string(),
  startedAt: Timestamp,
});
export type GroupSearchStarted = z.infer<typeof GroupSearchStarted>;
