import type { AgentOs, JobKind } from '@gomfeed/contracts';

/** The system name a reader knows for an agent's `os` (Node's `process.platform`). */
export const OS_NAMES: Record<AgentOs, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/**
 * The `agents.jobs.kinds.*` key of a job kind: next-intl reads a dot in a key as nesting, so
 * `read.feed` is told under `readFeed`.
 */
export const JOB_KIND_KEYS = {
  'read.feed': 'readFeed',
  'write.comment': 'writeComment',
  'verify.comment': 'verifyComment',
  'read.replies': 'readReplies',
} as const satisfies Record<JobKind, string>;
