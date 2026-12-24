import { z } from 'zod';
import { AgentOs, AgentVersion, CliLoginCode, PkceChallenge, FeedSource, JobKind, JobState, ProfileName } from '../agent-protocol.ts';
import { ErrorCode } from '../errors.ts';
import { AgentId, EnrollmentId, JobId, SocialAccountId, UserId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { BooleanParam, csvOf, listQuery, pageOf, pageQuery, withPage } from './paging.ts';

/** `POST /api/w/:ws/agents/enrollments` (`agent:manage`). The agent is owned by `ownerUserId` (default: the caller). */
export const CreateEnrollmentInput = z.strictObject({
  ownerUserId: UserId.optional(),
});
export type CreateEnrollmentInput = z.infer<typeof CreateEnrollmentInput>;

/** The token is shown once; the hub keeps only its hash. */
export const EnrollmentCreated = z.strictObject({
  id: EnrollmentId,
  token: z.string(),
  expiresAt: Timestamp,
  /** Ready to paste on the member's machine. */
  command: z.string(),
});
export type EnrollmentCreated = z.infer<typeof EnrollmentCreated>;

/**
 * `POST /api/w/:ws/agents/cli-authorizations` (`agent:manage`): the member approves `gomfeed login`
 * on a machine. The caller owns the agent it enrolls. The code is shown once and works once, for five minutes.
 */
export const CreateCliAuthorizationInput = z.strictObject({
  challenge: PkceChallenge,
  hostname: z.string().trim().min(1).max(100),
  os: AgentOs,
});
export type CreateCliAuthorizationInput = z.infer<typeof CreateCliAuthorizationInput>;

export const CliAuthorizationCreated = z.strictObject({ code: CliLoginCode, expiresAt: Timestamp });
export type CliAuthorizationCreated = z.infer<typeof CliAuthorizationCreated>;

/** online: polled or sent a heartbeat within the last two minutes. */
export const AgentStatus = z.enum(['online', 'offline', 'revoked']);
export type AgentStatus = z.infer<typeof AgentStatus>;

export const AgentSummary = z.strictObject({
  id: AgentId,
  hostname: z.string(),
  os: AgentOs,
  version: AgentVersion,
  owner: z.strictObject({ userId: UserId, name: z.string().nullable() }),
  profiles: z.array(ProfileName),
  status: AgentStatus,
  /** Below the hub's `minVersion`: gets no jobs until it updates. */
  outdated: z.boolean(),
  /** Posting turned on by the machine's owner (`gomfeed writes on`), as of its last poll. */
  writes: z.boolean(),
  /**
   * The machine takes no job until then: `accounts` of its accounts were asked to verify themselves
   * within a few minutes. Defaulted so a reader built before the field existed still parses.
   */
  rest: z.strictObject({ until: Timestamp, accounts: z.number().int() }).nullable().default(null),
  lastSeenAt: Timestamp.nullable(),
  createdAt: Timestamp,
  revokedAt: Timestamp.nullable(),
});
export type AgentSummary = z.infer<typeof AgentSummary>;

/** `GET /api/w/:ws/agents` (`workspace:read`) without `page`. */
export const AgentList = z.strictObject({
  items: z.array(AgentSummary),
  minVersion: AgentVersion,
});
export type AgentList = z.infer<typeof AgentList>;

export const AGENT_SORT_FIELDS = ['lastSeenAt', 'createdAt', 'hostname'] as const;

/**
 * Query of `GET /api/w/:ws/agents` (see `listQuery`): newest first unless sorted; a `lastSeenAt`
 * sort puts agents never seen last. Without `page` there is no row cap.
 */
export const AgentQuery = listQuery(AGENT_SORT_FIELDS).extend({
  status: csvOf(AgentStatus).optional(),
  writes: BooleanParam.optional(),
});
export type AgentQuery = z.infer<typeof AgentQuery>;

/** `GET /api/w/:ws/agents?page=…`. */
export const AgentPage = withPage(AgentList);
export type AgentPage = z.infer<typeof AgentPage>;

/**
 * `POST /api/w/:ws/agents/:id/revoke` and `.../rotate` (`agent:manage`) answer 204.
 * Revoking cancels the agent's pending jobs and unassigns its accounts; it cannot be undone.
 * `POST /api/w/:ws/agents/:id/end-rest` (`agent:manage`) answers 204: a resting agent works again at
 * once; 409 `CONFLICT` when it is not resting.
 */

export const AgentJobSummary = z.strictObject({
  id: JobId,
  kind: JobKind,
  state: JobState,
  agentId: AgentId,
  profile: ProfileName,
  socialAccountId: SocialAccountId.nullable(),
  attempt: z.number().int(),
  /** `message` is empty for viewers: it can quote what the agent read or where it ran. */
  error: z.strictObject({ code: ErrorCode, message: z.string() }).nullable(),
  /** `read.feed`: how many rows came back. */
  rowCount: z.number().int().nullable(),
  createdAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type AgentJobSummary = z.infer<typeof AgentJobSummary>;

export const AGENT_JOB_SORT_FIELDS = ['createdAt', 'finishedAt'] as const;

/**
 * `GET /api/w/:ws/agent-jobs` (`workspace:read`): one page of the whole history, newest first by
 * default. `state` and `kind` take several comma-separated values. A `finishedAt` sort puts
 * unfinished jobs first when descending, last when ascending.
 */
export const AgentJobQuery = pageQuery(AGENT_JOB_SORT_FIELDS, { field: 'createdAt', dir: 'desc' }).extend({
  state: csvOf(JobState).optional(),
  kind: csvOf(JobKind).optional(),
  agentId: AgentId.optional(),
});
export type AgentJobQuery = z.infer<typeof AgentJobQuery>;

export const AgentJobList = pageOf(AgentJobSummary);
export type AgentJobList = z.infer<typeof AgentJobList>;

/** `POST /api/w/:ws/accounts/:id/test-read` (`socialAccount:manage`): one `read.feed` on the account's profile. */
export const TestReadInput = z.strictObject({
  feed: FeedSource,
  limit: z.number().int().min(1).max(100).default(20),
});
export type TestReadInput = z.infer<typeof TestReadInput>;

export const JobCreated = z.strictObject({ jobId: JobId });
export type JobCreated = z.infer<typeof JobCreated>;
