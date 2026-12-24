import { z } from 'zod';
import { ErrorCode } from './errors.ts';
import { AgentId, ArtifactId, JobId, WorkspaceId } from './ids.ts';
import { Timestamp } from './primitives.ts';

/**
 * Hub ↔ agent protocol, served under `/agent/v1`. Only the agent opens connections (long-poll
 * over HTTPS), so it works behind NAT. Every request after enrollment carries
 * `Authorization: Bearer <agentId>:<deviceSecret>`; cookies are never accepted here.
 *
 * The version is in the path: a breaking change adds `/agent/v2` beside it.
 */
export const AGENT_PROTOCOL_PATH = '/agent/v1';

/** Long-poll wait the hub allows, and the lease and heartbeat timing agents must follow. */
export const POLL_MAX_WAIT_MS = 25_000;
export const LEASE_SECONDS = 90;
export const HEARTBEAT_SECONDS = 30;

/** `MAJOR.MINOR.PATCH` with an optional pre-release tag. */
export const AgentVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.-]{1,32})?$/);
export type AgentVersion = z.infer<typeof AgentVersion>;

/**
 * Name of a Chrome profile on the agent's machine, as the member picked it at `gomfeed login`.
 * The hub only routes by it; the agent refuses a job whose profile is not in its local list.
 */
export const ProfileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/);
export type ProfileName = z.infer<typeof ProfileName>;

export const AgentOs = z.enum(['darwin', 'win32', 'linux']);
export type AgentOs = z.infer<typeof AgentOs>;

/** Platforms the agent reads (and maybe posts on) through a logged-in profile. */
export const SOCIAL_PLATFORMS = ['facebook', 'threads', 'reddit', 'x', 'instagram', 'tiktok'] as const;
export const SocialPlatform = z.enum(SOCIAL_PLATFORMS);
export type SocialPlatform = z.infer<typeof SocialPlatform>;

/** Account platforms the agent posts on; TikTok is read only, its leads are answered by hand. */
export const WRITE_PLATFORMS = ['facebook', 'threads', 'reddit', 'x', 'instagram'] as const satisfies readonly SocialPlatform[];
export const WritePlatform = z.enum(WRITE_PLATFORMS);
export type WritePlatform = z.infer<typeof WritePlatform>;

/** Whether `platform` is one the agent posts on. */
export function isWritePlatform(platform: string): platform is WritePlatform {
  return (WRITE_PLATFORMS as readonly string[]).includes(platform);
}

/** Longest TikTok search query a `tiktok.search` feed takes. */
export const TIKTOK_QUERY_MAX = 100;

// ---------------------------------------------------------------------------------------------
// Enrollment

/** One-time token an admin creates on `/w/:ws/agents/enroll`; shown once, TTL one hour. */
export const EnrollmentToken = z.string().regex(/^enr_[A-Za-z0-9_-]{32,64}$/);

/** `POST /agent/v1/enroll` (no bearer; the token is the credential). */
export const EnrollRequest = z.strictObject({
  token: EnrollmentToken,
  hostname: z.string().trim().min(1).max(100),
  os: AgentOs,
  version: AgentVersion,
  profiles: z.array(ProfileName).min(1).max(20),
});
export type EnrollRequest = z.infer<typeof EnrollRequest>;

/**
 * Browser login (`gomfeed login`): the CLI keeps a PKCE verifier and sends only
 * `challenge = base64url(sha256(verifier))` through the browser. The member approves the machine
 * in the web app, the hub gives the browser a one-time code for the CLI's loopback, and the CLI
 * trades code + verifier for an ordinary enrollment token here.
 */
export const PkceChallenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const PkceVerifier = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);
export const CliLoginCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** `POST /agent/v1/cli-exchange` (no bearer; code and verifier are the credential). */
export const CliExchangeRequest = z.strictObject({ code: CliLoginCode, verifier: PkceVerifier });
export type CliExchangeRequest = z.infer<typeof CliExchangeRequest>;

export const CliExchangeResponse = z.strictObject({ token: EnrollmentToken, expiresAt: Timestamp });
export type CliExchangeResponse = z.infer<typeof CliExchangeResponse>;

/** The device secret is returned once; the hub stores only its hash. */
export const DeviceSecret = z.string().regex(/^dev_[A-Za-z0-9_-]{43,64}$/);

export const EnrollResponse = z.strictObject({
  agentId: AgentId,
  workspaceId: WorkspaceId,
  deviceSecret: DeviceSecret,
});
export type EnrollResponse = z.infer<typeof EnrollResponse>;

/**
 * `POST /agent/v1/rotate`: a new secret. The old one stays valid until the agent first
 * authenticates with the new one, so a lost response never locks the agent out.
 */
export const RotateResponse = z.strictObject({ deviceSecret: DeviceSecret });
export type RotateResponse = z.infer<typeof RotateResponse>;

/**
 * `GET /agent/v1/whoami` → 200: checks the credentials without side effects (no lease, no
 * presence update), for `gomfeed doctor`. 401 when the agent is unknown, revoked or its owner left.
 */
export const WhoamiResponse = z.strictObject({
  agentId: AgentId,
  workspaceId: WorkspaceId,
  minVersion: AgentVersion,
});
export type WhoamiResponse = z.infer<typeof WhoamiResponse>;

/**
 * `GET /agent/v1/identity` → 200: the workspace the agent belongs to, by name, for the desktop app.
 * A plain object (not strict) so later fields do not break older agents. 404 on a hub without it.
 */
export const AgentIdentityResponse = z.object({
  agentId: AgentId,
  workspaceId: WorkspaceId,
  workspaceName: z.string(),
  ownerName: z.string().nullable(),
});
export type AgentIdentityResponse = z.infer<typeof AgentIdentityResponse>;

/**
 * `PUT /agent/v1/profiles`: the agent's whole list of Chrome profiles, replacing the one it enrolled
 * with. Names are unique ignoring case. A dropped profile loses its account assignments and its open jobs.
 */
export const SetProfilesRequest = z.strictObject({ profiles: z.array(ProfileName).min(1).max(20) });
export type SetProfilesRequest = z.infer<typeof SetProfilesRequest>;

export const SetProfilesResponse = z.object({ profiles: z.array(ProfileName) });
export type SetProfilesResponse = z.infer<typeof SetProfilesResponse>;

/** `POST /agent/v1/leave`: the agent revokes itself (logout, workspace switch). Then 401 like any revoked agent. */
export const LeaveResponse = z.object({ revoked: z.literal(true) });
export type LeaveResponse = z.infer<typeof LeaveResponse>;

// ---------------------------------------------------------------------------------------------
// Jobs

/**
 * What `read.feed` reads. Each source maps to exactly one OpenCLI site/command in the agent's
 * allowlist; the hub cannot name a command or flag directly.
 */
export const FeedSource = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('facebook.group'), group: z.string().regex(/^[A-Za-z0-9.]{1,100}$/) }),
  z.strictObject({ source: z.literal('facebook.feed') }),
  z.strictObject({ source: z.literal('threads.feed') }),
  z.strictObject({ source: z.literal('reddit.feed') }),
  z.strictObject({ source: z.literal('instagram.explore') }),
  z.strictObject({ source: z.literal('x.feed'), type: z.enum(['for-you', 'following']).default('for-you') }),
  z.strictObject({
    source: z.literal('tiktok.search'),
    q: z.string().trim().min(1).max(TIKTOK_QUERY_MAX).regex(/^[^\u0000-\u001f\u007f]+$/),
  }),
]);
export type FeedSource = z.infer<typeof FeedSource>;
export type FeedSourceName = FeedSource['source'];

export const ReadFeedInput = z.strictObject({
  feed: FeedSource,
  limit: z.number().int().min(1).max(100),
});
export type ReadFeedInput = z.infer<typeof ReadFeedInput>;

/** One OpenCLI row, kept verbatim; the hub maps rows to items (so mapping fixes need no agent update). */
export const FeedRow = z.record(z.string(), z.unknown());

/**
 * Entries of `ReadFeedOutput.warnings` the hub understands, each alone in its string; any other entry is a
 * sentence for the log. They come with no rows and say why. `NOT_MEMBER`: the account is not in the group.
 * `SUSPECT_EMPTY`: the page opened but looked wrong (it never finished loading, or its posts could not be
 * read), unlike a feed that is simply quiet.
 */
export const READ_WARNING_CODES = ['NOT_MEMBER', 'SUSPECT_EMPTY'] as const;
export type ReadWarningCode = (typeof READ_WARNING_CODES)[number];
export const isReadWarningCode = (value: unknown): value is ReadWarningCode => (READ_WARNING_CODES as readonly unknown[]).includes(value);

export const ReadFeedOutput = z.strictObject({
  rows: z.array(FeedRow).max(100),
  warnings: z.array(z.string().max(500)).max(100),
});
export type ReadFeedOutput = z.infer<typeof ReadFeedOutput>;

/** Only https URLs; the agent further limits hosts per platform. */
const PostUrl = z.url({ protocol: /^https$/ }).max(2000);

/** Posting a comment. Executed by agents from the outreach release on; earlier agents refuse it. */
export const WriteCommentInput = z.strictObject({
  platform: WritePlatform,
  url: PostUrl,
  text: z.string().min(1).max(8000),
  /** Stable across retries of the same draft; the agent journals it to never post twice. */
  idempotencyKey: z.uuid(),
  /** Handle the profile must be logged in as; the agent refuses to post under any other account. */
  account: z.string().min(1).max(100),
});
export type WriteCommentInput = z.infer<typeof WriteCommentInput>;

export const WriteCommentOutput = z.strictObject({ commentUrl: PostUrl.nullable() });

/** Checks on the page whether a comment of an `unknown` write exists. */
export const VerifyCommentInput = z.strictObject({
  platform: WritePlatform,
  url: PostUrl,
  text: z.string().min(1).max(8000),
  idempotencyKey: z.uuid(),
  /** Handle whose comment is looked for. */
  account: z.string().min(1).max(100),
});
export type VerifyCommentInput = z.infer<typeof VerifyCommentInput>;

export const VerifyCommentOutput = z.strictObject({ found: z.boolean(), commentUrl: PostUrl.nullable() });

/** Platforms whose replies under a posted comment the hub tracks. */
export const REPLY_PLATFORMS = ['facebook', 'threads'] as const;
export const ReplyPlatform = z.enum(REPLY_PLATFORMS);
export type ReplyPlatform = z.infer<typeof ReplyPlatform>;

/** Reads the replies under one of our posted comments. */
export const ReadRepliesInput = z.strictObject({
  platform: ReplyPlatform,
  /** The post the comment is under; the agent checks its host like every other URL. */
  url: PostUrl,
  /** Where the comment itself opens (Facebook: the post with `comment_id`; Threads: our post). */
  commentUrl: PostUrl,
  /** Our comment's text, so the plugin never reports the comment itself as a reply. */
  text: z.string().min(1).max(5000),
  /** Handle the profile must be logged in as; replies by this account are left out. */
  account: z.string().min(1).max(100),
});
export type ReadRepliesInput = z.infer<typeof ReadRepliesInput>;

/**
 * Text Postgres can store: no NUL and no lone UTF-16 surrogate (what cutting a string by `slice`
 * through an emoji leaves). Either makes the result's jsonb insert fail, so it is refused here.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const storable = (s: string): boolean => !s.includes('\u0000') && !LONE_SURROGATE.test(s);
const STORABLE = { message: 'Must not contain NUL or a lone surrogate (cut text by code point)' };

export const ReplyRow = z.strictObject({
  /** The platform's id of the reply (Facebook `reply_comment_id`, Threads post code); null when the page shows none. */
  nativeId: z.string().min(1).max(200).refine(storable, STORABLE).nullable(),
  author: z.string().min(1).max(200).refine(storable, STORABLE),
  authorUrl: PostUrl.nullable(),
  text: z.string().max(5000).refine(storable, STORABLE),
  url: PostUrl.nullable(),
  publishedAt: Timestamp.nullable(),
});
export type ReplyRow = z.infer<typeof ReplyRow>;

/**
 * `comment_missing` means the comment is gone; it is only trusted once every reply page was opened
 * (`complete`), so a page that loaded partly never ends the tracking. `post_missing`: the post is gone.
 */
export const ReadRepliesOutput = z
  .strictObject({
    state: z.enum(['ok', 'comment_missing', 'post_missing']),
    complete: z.boolean(),
    replies: z.array(ReplyRow).max(100),
  })
  .refine((o) => o.state !== 'comment_missing' || o.complete, {
    message: 'comment_missing needs a complete read',
    path: ['complete'],
  });
export type ReadRepliesOutput = z.infer<typeof ReadRepliesOutput>;

/**
 * Every job kind, its input and output schema, and whether it writes. A write job that has
 * `started` is never retried automatically: if its outcome is lost it becomes `unknown`.
 */
export const JOB_KINDS = {
  'read.feed': { write: false, input: ReadFeedInput, output: ReadFeedOutput },
  'write.comment': { write: true, input: WriteCommentInput, output: WriteCommentOutput },
  'verify.comment': { write: false, input: VerifyCommentInput, output: VerifyCommentOutput },
  'read.replies': { write: false, input: ReadRepliesInput, output: ReadRepliesOutput },
} as const;
export type JobKind = keyof typeof JOB_KINDS;
export const JobKind = z.enum(Object.keys(JOB_KINDS) as [JobKind, ...JobKind[]]);

export const isWriteKind = (kind: JobKind): boolean => JOB_KINDS[kind].write;

const jobBase = {
  id: JobId,
  /** 1 on the first lease, +1 on every re-lease; the agent journals by `id + attempt`. */
  attempt: z.number().int().min(1),
  /** Fencing token: `start`, `heartbeat`, `result` must carry it, or the hub answers 409. */
  leaseToken: z.uuid(),
  leaseUntil: Timestamp,
  profile: ProfileName,
  traceId: z.string().max(64).nullable(),
};

export const Job = z.discriminatedUnion('kind', [
  z.strictObject({ ...jobBase, kind: z.literal('read.feed'), input: ReadFeedInput }),
  z.strictObject({ ...jobBase, kind: z.literal('write.comment'), input: WriteCommentInput }),
  z.strictObject({ ...jobBase, kind: z.literal('verify.comment'), input: VerifyCommentInput }),
  z.strictObject({ ...jobBase, kind: z.literal('read.replies'), input: ReadRepliesInput }),
]);
export type Job = z.infer<typeof Job>;

/** Body of `poll`: who is asking. The hub refuses jobs to agents below its minimum version. */
export const AgentHello = z.strictObject({
  version: AgentVersion,
  /** Wait at most this long when no job is ready (capped at `POLL_MAX_WAIT_MS`). */
  waitMs: z.coerce.number().int().min(1).max(POLL_MAX_WAIT_MS).default(POLL_MAX_WAIT_MS),
  /**
   * Whether the owner of this machine turned posting on (`gomfeed writes on`); off by default. The hub
   * leases no `write.comment` to an agent that last said false, and approvals for its accounts are
   * refused with 409 `WRITES_OFF`.
   */
  writes: z.boolean().default(false),
  /**
   * Job kinds this agent runs. Absent from agents older than reply tracking: the hub then treats
   * them as running only `read.feed`, `write.comment` and `verify.comment`. Each poll replaces the
   * kinds reported before, so an agent downgraded to a version that sends none gets no new kinds.
   */
  kinds: z.array(JobKind).max(20).optional(),
  /**
   * Set after the launcher rolled back a version that failed to start, until the first 2xx poll.
   * `version` is the version that failed, `at` when the launcher rolled it back. The hub records it
   * in the audit log once per agent and `at`, so repeating it after a lost response is harmless.
   */
  updateFailure: z
    .strictObject({
      version: AgentVersion,
      reason: z.string().trim().min(1).max(200),
      at: Timestamp,
    })
    .optional(),
});
export type AgentHello = z.infer<typeof AgentHello>;

/**
 * `POST /agent/v1/poll` → 200 always (a 204 cannot carry `minVersion`). `job` is null when none
 * was ready within the wait, or when the agent is below `minVersion` (then it must update first).
 * `rotate` asks the agent to call `rotate` before its next poll.
 */
export const PollResponse = z.strictObject({
  job: Job.nullable(),
  minVersion: AgentVersion,
  rotate: z.boolean(),
});
export type PollResponse = z.infer<typeof PollResponse>;

/** Body of `start` and `heartbeat`. */
export const LeaseRequest = z.strictObject({ leaseToken: z.uuid() });
export type LeaseRequest = z.infer<typeof LeaseRequest>;

/** `start` / `heartbeat` answer: the extended lease; `cancel` asks the agent to stop the job. */
export const LeaseResponse = z.strictObject({ leaseUntil: Timestamp, cancel: z.boolean() });
export type LeaseResponse = z.infer<typeof LeaseResponse>;

export const JobError = z.strictObject({
  code: ErrorCode,
  message: z.string().max(2000),
  retryable: z.boolean(),
});
export type JobError = z.infer<typeof JobError>;

/**
 * `POST /agent/v1/jobs/:id/result`. `output` is validated by the hub against the job kind's
 * output schema (422 when it does not match). Sending the same result again for the same
 * attempt answers 200, so an agent whose acknowledgement was lost can resend from its journal.
 */
export const JobResult = z.discriminatedUnion('status', [
  z.strictObject({
    leaseToken: z.uuid(),
    status: z.literal('succeeded'),
    output: z.unknown(),
    observedUrl: PostUrl.nullable().default(null),
    artifacts: z.array(ArtifactId).max(10).default([]),
  }),
  z.strictObject({
    leaseToken: z.uuid(),
    status: z.literal('failed'),
    error: JobError,
    observedUrl: PostUrl.nullable().default(null),
    artifacts: z.array(ArtifactId).max(10).default([]),
  }),
  z.strictObject({
    leaseToken: z.uuid(),
    status: z.literal('unknown'),
    error: JobError,
    observedUrl: PostUrl.nullable().default(null),
    artifacts: z.array(ArtifactId).max(10).default([]),
  }),
]);
export type JobResult = z.infer<typeof JobResult>;

/** States of `agent_jobs`. Terminal: succeeded, failed, unknown, cancelled. */
export const JOB_STATES = ['queued', 'leased', 'started', 'succeeded', 'failed', 'unknown', 'cancelled'] as const;
export const JobState = z.enum(JOB_STATES);
export type JobState = z.infer<typeof JobState>;

// ---------------------------------------------------------------------------------------------
// Artifacts

export const ARTIFACT_CONTENT_TYPES = ['image/png', 'image/jpeg', 'application/json'] as const;
export const ArtifactContentType = z.enum(ARTIFACT_CONTENT_TYPES);
export const ARTIFACT_MAX_BYTES = 5 * 1024 * 1024;

/** `POST /agent/v1/artifacts/presign`: only for a job the agent currently holds the lease of. */
export const PresignRequest = z.strictObject({
  jobId: JobId,
  leaseToken: z.uuid(),
  contentType: ArtifactContentType,
  size: z.number().int().min(1).max(ARTIFACT_MAX_BYTES),
});
export type PresignRequest = z.infer<typeof PresignRequest>;

/** Upload with `method` to `url` (relative to the hub origin, or absolute for S3) and `headers`. */
export const PresignResponse = z.strictObject({
  artifactId: ArtifactId,
  method: z.literal('PUT'),
  url: z.string().min(1).max(4000),
  headers: z.record(z.string(), z.string()),
});
export type PresignResponse = z.infer<typeof PresignResponse>;
