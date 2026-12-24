import { z } from 'zod';
import { WritePlatform } from '../agent-protocol.ts';
import { ErrorCode } from '../errors.ts';
import { ArtifactId, JobId, LeadId, MemberId, SocialAccountId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { csvOf, listQuery, pageOf, pageQuery, withPage } from './paging.ts';

/**
 * Posting approved comments. Every approval reserves one slot of the account's write budget and
 * queues one `write.comment` job; the slot goes back when the job is cancelled or fails without
 * posting. Budgets count per social account, in the workspace time zone.
 */

const Hour = z.number().int().min(0).max(23);

/** Local hours `[start, end)` comments may be posted in; start > end wraps past midnight. */
export const ActiveHours = z.tuple([Hour, Hour]).refine(([start, end]) => start !== end, 'start and end hours must differ');
export type ActiveHours = z.infer<typeof ActiveHours>;

/** 08:00–22:00 in the workspace time zone. */
export const DEFAULT_OUTREACH_HOURS: ActiveHours = [8, 22];

/** Write budget of one account. The gap between two comments is `minGapMinutes` ± a random jitter. */
export const WriteLimits = z.strictObject({
  perHour: z.number().int().min(1).max(50),
  perDay: z.number().int().min(1).max(200),
  minGapMinutes: z.number().int().min(1).max(1440),
  jitterMinutes: z.number().int().min(0).max(720),
});
export type WriteLimits = z.infer<typeof WriteLimits>;

/**
 * Defaults per platform. `perGroupPerDay`: comments a day in one Facebook group or one subreddit,
 * across the whole workspace (null: no such limit).
 */
export const DEFAULT_WRITE_LIMITS: Record<WritePlatform, WriteLimits & { perGroupPerDay: number | null }> = {
  facebook: { perHour: 2, perDay: 8, minGapMinutes: 15, jitterMinutes: 10, perGroupPerDay: 2 },
  threads: { perHour: 3, perDay: 12, minGapMinutes: 10, jitterMinutes: 5, perGroupPerDay: null },
  instagram: { perHour: 3, perDay: 12, minGapMinutes: 10, jitterMinutes: 5, perGroupPerDay: null },
  x: { perHour: 5, perDay: 20, minGapMinutes: 5, jitterMinutes: 3, perGroupPerDay: null },
  reddit: { perHour: 2, perDay: 6, minGapMinutes: 20, jitterMinutes: 10, perGroupPerDay: 1 },
};

/**
 * A new account posts at half its hourly and daily limits (at least 1) for this many days after it
 * was added, unless ramp-up is off for it (accounts imported from the legacy collector start with it
 * off; `socialAccount:manage` can turn it off or back on, see `WriteLimitsInput`).
 */
export const RAMP_UP_DAYS = 14;
/** One comment per author (platform + author) in this many days, across the workspace. */
export const AUTHOR_COOLDOWN_DAYS = 7;
/** A comment too similar (trigram) to one posted in this many days is refused. */
export const SIMILAR_TEXT_DAYS = 7;
/** An approval is refused (`BUDGET_EXHAUSTED`) when the account has no free slot this far ahead. */
export const BUDGET_HORIZON_HOURS = 24;
/** Auto-post turns itself off for an account locked after a checkpoint in this many days. */
export const AUTO_POST_LOCK_COOLDOWN_DAYS = 7;
export const DEFAULT_AUTO_POST_THRESHOLD = 0.85;

/**
 * One posting attempt (one `write.comment` job) as people see it:
 * - `scheduled`: queued, waits for `notBefore` and the agent;
 * - `posting`: the agent started it;
 * - `posted` / `verified`: done; `verified` once a later check found it on the page;
 * - `failed`: the agent reported it did not post; the slot went back. With `DUPLICATE` the account
 *   already has a comment on the post (an earlier attempt or posted by hand), so the lead becomes
 *   `posted` and cannot be approved again;
 * - `unknown`: it may have posted; someone must resolve it (see `ResolveUnknownInput`);
 * - `cancelled`: never started (a checkpoint locked the account, it moved or was deleted, rights
 *   withdrawn, or still waiting 24 hours after its slot); the slot went back.
 */
export const OUTREACH_POST_STATES = ['scheduled', 'posting', 'posted', 'verified', 'failed', 'unknown', 'cancelled'] as const;
export const OutreachPostState = z.enum(OUTREACH_POST_STATES);
export type OutreachPostState = z.infer<typeof OutreachPostState>;

export const OutreachPost = z.strictObject({
  jobId: JobId,
  leadId: LeadId,
  /** 1 for the first try; a new attempt after an `unknown` resolved as not posted. */
  attempt: z.number().int().min(1),
  accountId: SocialAccountId.nullable(),
  accountHandle: z.string().nullable(),
  platform: WritePlatform,
  postUrl: z.string(),
  text: z.string(),
  state: OutreachPostState,
  /** null: approved by auto-post. */
  approvedBy: MemberId.nullable(),
  notBefore: Timestamp,
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
  commentUrl: z.string().nullable(),
  error: z.strictObject({ code: ErrorCode, message: z.string() }).nullable(),
});
export type OutreachPost = z.infer<typeof OutreachPost>;

/** `createdAt`: when the attempt was approved (its slot reserved). */
export const OUTREACH_SORT_FIELDS = ['createdAt', 'notBefore', 'finishedAt'] as const;

/**
 * `GET /api/w/:ws/outreach` (`lead:read`): one page, newest first by default. `state` takes several
 * comma-separated values. A `finishedAt` sort puts unfinished attempts first when descending, last when ascending.
 */
export const OutreachQuery = pageQuery(OUTREACH_SORT_FIELDS, { field: 'createdAt', dir: 'desc' }).extend({
  state: csvOf(OutreachPostState).optional(),
  accountId: SocialAccountId.optional(),
});
export type OutreachQuery = z.infer<typeof OutreachQuery>;

export const OutreachPage = pageOf(OutreachPost);
export type OutreachPage = z.infer<typeof OutreachPage>;

/** Why auto-post skips an account right now. */
export const AutoPostBlock = z.enum(['ramp_up', 'recent_lock']);
export type AutoPostBlock = z.infer<typeof AutoPostBlock>;

/** Budget of one account now, in the workspace time zone. */
export const OutreachBudget = z.strictObject({
  accountId: SocialAccountId,
  platform: WritePlatform,
  handle: z.string(),
  /** The limits in force (custom or platform defaults), before the ramp-up halving. */
  limits: WriteLimits,
  custom: z.boolean(),
  /** false: ramp-up turned off for this account. */
  rampUp: z.boolean(),
  /** Until when the account posts at half its limits; null once past the ramp-up or with it off. */
  rampUpUntil: Timestamp.nullable(),
  lockedUntil: Timestamp.nullable(),
  /** Reserved or posted slots (not given back) in the last 60 minutes and in the current local day. */
  usedLastHour: z.number().int().min(0),
  usedToday: z.number().int().min(0),
  /** The earliest slot a new approval would get; null when none within `BUDGET_HORIZON_HOURS`. */
  nextSlotAt: Timestamp.nullable(),
  autoPostBlocked: AutoPostBlock.nullable(),
});
export type OutreachBudget = z.infer<typeof OutreachBudget>;

/** `GET /api/w/:ws/outreach/budgets` (`lead:read`) without `page`. */
export const OutreachBudgetList = z.strictObject({
  items: z.array(OutreachBudget),
});
export type OutreachBudgetList = z.infer<typeof OutreachBudgetList>;

export const OUTREACH_BUDGET_SORT_FIELDS = ['handle', 'usedToday', 'nextSlotAt'] as const;

/**
 * Query of `GET /api/w/:ws/outreach/budgets` (see `listQuery`): by platform then handle unless
 * sorted; a `nextSlotAt` sort puts accounts with no slot ahead last. One row per social account.
 */
export const OutreachBudgetQuery = listQuery(OUTREACH_BUDGET_SORT_FIELDS).extend({
  platform: csvOf(WritePlatform).optional(),
});
export type OutreachBudgetQuery = z.infer<typeof OutreachBudgetQuery>;

/** `GET /api/w/:ws/outreach/budgets?page=…`. */
export const OutreachBudgetPage = withPage(OutreachBudgetList);
export type OutreachBudgetPage = z.infer<typeof OutreachBudgetPage>;

/**
 * `PUT /api/w/:ws/outreach/budgets/:accountId` (`socialAccount:manage`) → `OutreachBudget`, audited.
 * `limits: null` restores the platform defaults; `rampUp`, when given, turns the ramp-up on or off
 * (left out: unchanged).
 */
export const WriteLimitsInput = z.strictObject({ limits: WriteLimits.nullable(), rampUp: z.boolean().optional() });
export type WriteLimitsInput = z.infer<typeof WriteLimitsInput>;

/** Latest `verify.comment` of an unknown write. */
export const VerifyResult = z.strictObject({
  jobId: JobId,
  state: z.enum(['queued', 'leased', 'started', 'succeeded', 'failed', 'unknown', 'cancelled']),
  /** null until it succeeded. */
  found: z.boolean().nullable(),
  commentUrl: z.string().nullable(),
  finishedAt: Timestamp.nullable(),
});
export type VerifyResult = z.infer<typeof VerifyResult>;

export const UnknownPost = z.strictObject({
  post: OutreachPost,
  /** Last sign of life of the attempt (start or heartbeat). */
  lastHeartbeatAt: Timestamp.nullable(),
  latestVerify: VerifyResult.nullable(),
  /** Screenshots the agent uploaded for the write and its checks; served by `GET /api/w/:ws/artifacts/:id`. */
  artifacts: z.array(z.strictObject({ id: ArtifactId, contentType: z.string(), jobId: JobId })),
  /** The latest finished verification found nothing and finished after `lastHeartbeatAt`, so "not posted" is allowed. */
  canMarkNotPosted: z.boolean(),
  /** Its check waits until then: the agent that posted rests (see `AgentSummary.rest`). */
  checkWaitsUntil: Timestamp.nullable().default(null),
});
export type UnknownPost = z.infer<typeof UnknownPost>;

/** `GET /api/w/:ws/outreach/unknown` (`lead:read`): writes still `unknown`, oldest first (at most 200). */
export const UnknownPostList = z.strictObject({ items: z.array(UnknownPost) });
export type UnknownPostList = z.infer<typeof UnknownPostList>;

/**
 * `POST /api/w/:ws/outreach/unknown/:jobId/resolve` (`draft:publish`) → `OutreachPost`, audited.
 * - `posted`: the comment is on the page; the lead becomes `posted`.
 * - `not_posted`: only when `canMarkNotPosted` (else 409 `CONFLICT`); the lead gets a new attempt
 *   with the same account and text, still on behalf of the member who approved it (the text was
 *   already approved, so the resolver needs no right to that account), which needs a free budget
 *   slot (409 `BUDGET_EXHAUSTED`), unless another attempt of the lead posted meanwhile.
 * Proof that an attempt posted (its late result, a check that found it) always wins over a
 * resolution: the lead is `posted` under that attempt and newer attempts are cancelled. A late
 * failure never takes back a comment known to be on the page.
 */
export const ResolveUnknownInput = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('posted'), commentUrl: z.url({ protocol: /^https$/ }).max(2000).optional() }),
  z.strictObject({ outcome: z.literal('not_posted') }),
]);
export type ResolveUnknownInput = z.infer<typeof ResolveUnknownInput>;

/** `POST /api/w/:ws/outreach/unknown/:jobId/verify` (`draft:publish`) → 202: queue another check on the page. */

/**
 * `GET`/`PUT /api/w/:ws/settings/outreach` (read `lead:read`, write `lead:configure`).
 * Auto-post is off by default; turning it on needs the ToS risk accepted once (who and when are
 * kept and audited). It approves drafted leads scoring at least `threshold` through the same
 * `decide()` (budget, anti-spam and similarity checks included), with the account picked for the
 * lead's platform, and skips accounts in ramp-up or locked in the last 7 days.
 */
export const OutreachSettings = z.strictObject({
  activeHours: ActiveHours,
  autoPost: z.strictObject({
    enabled: z.boolean(),
    threshold: z.number().min(0).max(1),
    /** At most one account per platform. */
    accounts: z.array(SocialAccountId),
  }),
  tosAcceptedBy: MemberId.nullable(),
  tosAcceptedAt: Timestamp.nullable(),
  updatedAt: Timestamp.nullable(),
});
export type OutreachSettings = z.infer<typeof OutreachSettings>;

/** 400 `BAD_INPUT` when enabling auto-post without the ToS accepted (now or before). */
export const OutreachSettingsInput = z.strictObject({
  activeHours: ActiveHours,
  autoPost: OutreachSettings.shape.autoPost,
  acceptTos: z.literal(true).optional(),
});
export type OutreachSettingsInput = z.infer<typeof OutreachSettingsInput>;
