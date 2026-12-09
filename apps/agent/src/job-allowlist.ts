// The only commands this agent runs. The hub names a feed source, never a browser command or flag;
// every job is re-parsed here with the strict contract schemas, and a refusal never spawns the command host.
import { z } from 'zod';
import { Job, type FeedSourceName, type JobError, type ReadFeedInput, type WritePlatform } from '@gomfeed/contracts/agent';

/** Posts opened per Instagram run for the real caption, author and time; the rest keep the grid alt text. */
export const INSTAGRAM_DETAILS_PER_RUN = 10;

export interface PlannedCommand {
  site: string;
  command: string;
  args: Record<string, string | number>;
}

type ReadFeed = ReadFeedInput['feed'];

interface FeedCommand<S extends FeedSourceName> {
  site: string;
  command: string;
  maxLimit: number;
  args: (feed: Extract<ReadFeed, { source: S }>, limit: number) => Record<string, string | number>;
}

/** Fixed table: feed source → browser command site/name and the largest `limit` it is ever run with. */
export const FEED_COMMANDS: { [S in FeedSourceName]: FeedCommand<S> } = {
  'facebook.group': { site: 'facebook', command: 'group-feed', maxLimit: 50, args: (f, limit) => ({ group: f.group, limit }) },
  'facebook.feed': { site: 'facebook', command: 'home-feed', maxLimit: 50, args: (_f, limit) => ({ limit }) },
  'threads.feed': { site: 'threads', command: 'home-feed', maxLimit: 50, args: (_f, limit) => ({ limit }) },
  'reddit.feed': { site: 'reddit', command: 'home-feed', maxLimit: 100, args: (_f, limit) => ({ limit }) },
  'instagram.explore': {
    site: 'instagram',
    command: 'explore-feed',
    maxLimit: 50,
    args: (_f, limit) => ({ limit, details: INSTAGRAM_DETAILS_PER_RUN }),
  },
  'x.feed': { site: 'twitter', command: 'timeline', maxLimit: 100, args: (f, limit) => ({ type: f.type, limit }) },
  'tiktok.search': { site: 'tiktok', command: 'search-comments', maxLimit: 100, args: (f, limit) => ({ q: f.q, limit }) },
};

export function planReadFeed(input: ReadFeedInput): PlannedCommand {
  const feed = input.feed;
  const entry = FEED_COMMANDS[feed.source] as FeedCommand<typeof feed.source>;
  const limit = Math.min(input.limit, entry.maxLimit);
  // TypeScript cannot correlate `feed` with the entry picked by `feed.source`; the table type guarantees it.
  return { site: entry.site, command: entry.command, args: entry.args(feed as never, limit) };
}

const withSubdomains = (...domains: string[]) => domains.flatMap((d) => [d, `www.${d}`, `m.${d}`]);

/** Hosts a write/verify URL may point at, per platform. */
export const ALLOWED_HOSTS: Record<WritePlatform, ReadonlySet<string>> = {
  facebook: new Set(withSubdomains('facebook.com')),
  threads: new Set(withSubdomains('threads.net', 'threads.com')),
  reddit: new Set(withSubdomains('reddit.com')),
  x: new Set(withSubdomains('x.com', 'twitter.com')),
  instagram: new Set(withSubdomains('instagram.com')),
};

export function isAllowedPostUrl(platform: WritePlatform, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && !url.username && !url.password && ALLOWED_HOSTS[platform].has(url.hostname.toLowerCase());
}

/** Kinds this agent version executes; the rest are refused without running anything. */
export const SUPPORTED_KINDS: ReadonlySet<Job['kind']> = new Set(['read.feed', 'write.comment', 'verify.comment', 'read.replies']);

/** Enough of a job to report a refusal back to the hub, even when the rest does not parse. */
const JobRef = z.object({ id: z.uuid(), attempt: z.number().int().min(1), leaseToken: z.uuid() });
export type JobRef = z.infer<typeof JobRef>;

export type Admission =
  | { ok: true; job: Job }
  | { ok: false; error: JobError; ref: JobRef | null; kind: string | null };

const refuse = (raw: unknown, message: string, code: JobError['code'] = 'BAD_INPUT'): Admission => {
  const ref = JobRef.safeParse(raw);
  const kind = raw !== null && typeof raw === 'object' && typeof (raw as { kind?: unknown }).kind === 'string' ? (raw as { kind: string }).kind : null;
  return { ok: false, error: { code, retryable: false, message }, ref: ref.success ? ref.data : null, kind };
};

/**
 * Decides whether a job from the hub may run here. The profile list and the posting switch come from the
 * local config only. With posting off a `write.comment` is refused before anything runs (so it is a definite
 * "not posted"); reads and verifies still run.
 */
export function admitJob(raw: unknown, enrolledProfiles: readonly string[], writes = false): Admission {
  const parsed = Job.safeParse(raw);
  if (!parsed.success) return refuse(raw, `job refused: ${z.prettifyError(parsed.error).slice(0, 1500)}`);
  const job = parsed.data;
  if (!enrolledProfiles.includes(job.profile)) return refuse(raw, `job refused: profile "${job.profile}" is not enrolled on this agent`);
  if (job.kind !== 'read.feed' && !isAllowedPostUrl(job.input.platform, job.input.url)) {
    return refuse(raw, `job refused: ${new URL(job.input.url).hostname} is not a ${job.input.platform} host`);
  }
  // A replies read opens the comment's own link, so that link must be on the platform too.
  if (job.kind === 'read.replies' && !isAllowedPostUrl(job.input.platform, job.input.commentUrl)) {
    return refuse(raw, `job refused: ${new URL(job.input.commentUrl).hostname} is not a ${job.input.platform} host`);
  }
  if (!SUPPORTED_KINDS.has(job.kind)) return refuse(raw, 'not supported by this agent version');
  if (job.kind === 'write.comment' && !writes) return refuse(raw, 'job refused: posting is turned off on this machine (`gomfeed writes on`)', 'WRITES_OFF');
  return { ok: true, job };
}
