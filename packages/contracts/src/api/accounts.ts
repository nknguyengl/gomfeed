import { z } from 'zod';
import { ProfileName, SocialPlatform } from '../agent-protocol.ts';
import { ErrorCode } from '../errors.ts';
import { AgentId, MemberId, SocialAccountId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { BooleanParam, csvOf, listQuery, SearchText, withPage } from './paging.ts';

/** Where an account is logged in: one profile of one active agent, at most one at a time. */
export const AccountAssignment = z.strictObject({
  agentId: AgentId,
  profile: ProfileName,
});
export type AccountAssignment = z.infer<typeof AccountAssignment>;

/**
 * Health of one social account, the single source the dispatcher and the collector read.
 * A checkpoint locks it for 6h, then 24h, then 72h (`strikes` counts them).
 */
export const AccountHealth = z.strictObject({
  lockedUntil: Timestamp.nullable(),
  strikes: z.number().int().min(0),
  lastErrorCode: ErrorCode.nullable(),
  lastErrorAt: Timestamp.nullable(),
  /** Jobs run today in the workspace's time zone. */
  runsToday: z.number().int().min(0),
});
export type AccountHealth = z.infer<typeof AccountHealth>;

const Hour = z.number().int().min(0).max(23);

/** Upper bound of `ReadLimits.dailyRunCap`. */
export const MAX_DAILY_RUN_CAP = 500;
/** The hub's defaults for a new account: 30 reads a day, at any hour. */
export const DEFAULT_READ_LIMITS = { dailyRunCap: 30, activeHours: null } as const;
/** TikTok's default: each read opens several videos, so fewer reads a day. */
export const TIKTOK_READ_LIMITS = { dailyRunCap: 10, activeHours: null } as const;

/** The defaults for a new account of `platform`. */
export function defaultReadLimitsOf(platform: SocialPlatform): { dailyRunCap: number; activeHours: null } {
  return platform === 'tiktok' ? TIKTOK_READ_LIMITS : DEFAULT_READ_LIMITS;
}

/**
 * How the collector may read with an account, in the workspace time zone: at most `dailyRunCap`
 * reads a day, and only in the local hours `[start, end)` (start > end wraps past midnight, 22 → 6;
 * null: any hour).
 */
export const ReadLimits = z.strictObject({
  dailyRunCap: z.number().int().min(1).max(MAX_DAILY_RUN_CAP),
  activeHours: z
    .tuple([Hour, Hour])
    .refine(([start, end]) => start !== end, 'start and end hours must differ')
    .nullable(),
});
export type ReadLimits = z.infer<typeof ReadLimits>;

export const SocialAccount = z.strictObject({
  id: SocialAccountId,
  platform: SocialPlatform,
  /** Login handle or profile name on the platform, as the admin typed it. */
  handle: z.string(),
  label: z.string().nullable(),
  /** null: not assigned (no agent, or its agent was revoked). */
  assignment: AccountAssignment.extend({
    hostname: z.string(),
    /** The account waits until then: its agent rests, or just did (see `AgentSummary.rest`). */
    restsUntil: Timestamp.nullable().default(null),
  }).nullable(),
  health: AccountHealth,
  /** Defaulted so a reader built before the field existed still parses. */
  readLimits: ReadLimits.default(DEFAULT_READ_LIMITS),
  /** Members allowed to post with this shared account. */
  grants: z.array(MemberId),
  createdAt: Timestamp,
});
export type SocialAccount = z.infer<typeof SocialAccount>;

/** `GET /api/w/:ws/accounts` (`workspace:read`) without `page`. */
export const SocialAccountList = z.strictObject({
  items: z.array(SocialAccount),
});
export type SocialAccountList = z.infer<typeof SocialAccountList>;

export const SOCIAL_ACCOUNT_SORT_FIELDS = ['handle', 'platform'] as const;

/** `locked`: `health.lockedUntil` is still ahead; `ready` otherwise. */
export const AccountHealthState = z.enum(['ready', 'locked']);
export type AccountHealthState = z.infer<typeof AccountHealthState>;

/**
 * Query of `GET /api/w/:ws/accounts` (see `listQuery`): by platform then handle unless sorted.
 * `q` matches the handle, ignoring case and Vietnamese diacritics, every word. `assigned`: has an
 * agent profile. Without `page` there is no row cap.
 */
export const SocialAccountQuery = listQuery(SOCIAL_ACCOUNT_SORT_FIELDS).extend({
  platform: csvOf(SocialPlatform).optional(),
  health: csvOf(AccountHealthState).optional(),
  assigned: BooleanParam.optional(),
  q: SearchText.optional(),
});
export type SocialAccountQuery = z.infer<typeof SocialAccountQuery>;

/** `GET /api/w/:ws/accounts?page=…`. */
export const SocialAccountPage = withPage(SocialAccountList);
export type SocialAccountPage = z.infer<typeof SocialAccountPage>;

const Handle = z.string().trim().min(1).max(100);
const Label = z.string().trim().min(1).max(100);

/** `POST /api/w/:ws/accounts` (`socialAccount:manage`). */
export const CreateSocialAccountInput = z.strictObject({
  platform: SocialPlatform,
  handle: Handle,
  label: Label.optional(),
  assignment: AccountAssignment.optional(),
  /** Defaults to `DEFAULT_READ_LIMITS`. */
  readLimits: ReadLimits.optional(),
});
export type CreateSocialAccountInput = z.infer<typeof CreateSocialAccountInput>;

/** `PATCH /api/w/:ws/accounts/:id`: `assignment: null` unassigns; queued jobs follow the account. */
export const UpdateSocialAccountInput = z
  .strictObject({
    label: Label.nullable().optional(),
    assignment: AccountAssignment.nullable().optional(),
    /** Replaces both limits. */
    readLimits: ReadLimits.optional(),
  })
  .refine((patch) => patch.label !== undefined || patch.assignment !== undefined || patch.readLimits !== undefined, 'nothing to change');
export type UpdateSocialAccountInput = z.infer<typeof UpdateSocialAccountInput>;

/**
 * `PUT` / `DELETE /api/w/:ws/accounts/:id/grants/:memberId`, `POST .../unlock`, `DELETE /api/w/:ws/accounts/:id`
 * (`socialAccount:manage`) answer 204.
 */

/** Upper bound of one bulk assignment. */
export const MAX_BULK_ASSIGN = 500;

/**
 * `POST /api/w/:ws/accounts/assignments` (`socialAccount:manage`): assigns each account to the
 * agent, on the first profile (by name) holding no account of its platform yet. 400 `BAD_INPUT`
 * when there is no active agent with that id; an account it cannot place is skipped, not an error.
 */
export const BulkAssignInput = z.strictObject({
  accountIds: z
    .array(SocialAccountId)
    .min(1)
    .max(MAX_BULK_ASSIGN)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, 'account ids must be unique'),
  agentId: AgentId,
});
export type BulkAssignInput = z.infer<typeof BulkAssignInput>;

/**
 * Why an account was left as it was: already on that agent, no profile of the agent free for its
 * platform, or no such account in the workspace.
 */
export const BulkAssignSkipReason = z.enum(['already_assigned', 'no_free_profile', 'not_found']);
export type BulkAssignSkipReason = z.infer<typeof BulkAssignSkipReason>;

/** The answer of a bulk assignment, both lists in account id order. */
export const BulkAssignResult = z.strictObject({
  assigned: z.array(z.strictObject({ accountId: SocialAccountId, profile: ProfileName })),
  skipped: z.array(z.strictObject({ accountId: SocialAccountId, reason: BulkAssignSkipReason })),
});
export type BulkAssignResult = z.infer<typeof BulkAssignResult>;
