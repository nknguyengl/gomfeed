import type { AgentOs, JobKind } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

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

/** The browser profile Chrome makes first; every other profile name is the user's own. */
const DEFAULT_PROFILE = 'Default';

/** How a browser profile is shown: Chrome's first profile in the reader's language, others as named. */
export function useProfileName(): (profile: string) => string {
  const t = useTranslations('agents');
  return useCallback((profile: string) => (profile === DEFAULT_PROFILE ? t('defaultProfile') : profile), [t]);
}
