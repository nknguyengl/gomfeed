import type { AgentStatus, DiscordBotStatus, JobState, LeadStatus, OutreachPostState, TelegramBotStatus, ZaloBotStatus } from '@gomfeed/contracts';

import type { StatusTone } from '@/components/app/status-badge';
import type { StreamStatus } from '@/lib/use-hub-events';

/**
 * Every state the app shows as a badge, mapped to one of five tones. One meaning gets one tone on
 * every screen:
 *
 * - `ok`: done or healthy.
 * - `warn`: needs attention soon, or the outcome is not known.
 * - `err`: failed or rejected.
 * - `info`: running, or new and not looked at yet.
 * - `off`: paused, disabled, cancelled, or not started.
 *
 * A hot lead is not a state: the score shows it.
 */

export const LEAD_STATUS_TONE = {
  detected: 'info',
  drafted: 'info',
  pending_approval: 'warn',
  approved: 'ok',
  dispatched: 'info',
  posted: 'ok',
  verified: 'ok',
  skipped: 'off',
  failed: 'err',
  unknown: 'warn',
  stale: 'off',
} as const satisfies Record<LeadStatus, StatusTone>;

export const POST_STATE_TONE = {
  scheduled: 'off',
  posting: 'info',
  posted: 'ok',
  verified: 'ok',
  failed: 'err',
  unknown: 'warn',
  cancelled: 'off',
} as const satisfies Record<OutreachPostState, StatusTone>;

export const JOB_STATE_TONE = {
  queued: 'off',
  leased: 'info',
  started: 'info',
  succeeded: 'ok',
  failed: 'err',
  unknown: 'warn',
  cancelled: 'off',
} as const satisfies Record<JobState, StatusTone>;

/** A revoked agent is switched off for good by its owner, not broken. */
export const AGENT_STATUS_TONE = { online: 'ok', offline: 'off', revoked: 'off' } as const satisfies Record<AgentStatus, StatusTone>;

/** A stream that is still connecting has not started yet. */
export const STREAM_TONE = { live: 'ok', connecting: 'off', reconnecting: 'warn' } as const satisfies Record<StreamStatus, StatusTone>;

export const BOT_STATUS_TONE = {
  ok: 'ok',
  unauthorized: 'err',
  conflict: 'warn',
  no_guild: 'warn',
  quota: 'warn',
} as const satisfies Record<TelegramBotStatus | DiscordBotStatus | ZaloBotStatus, StatusTone>;

/** The last run of a source: never run, still running, failed, or done. */
export const RUN_OUTCOME_TONE = { never: 'off', running: 'info', error: 'err', ok: 'ok' } as const satisfies Record<'never' | 'running' | 'error' | 'ok', StatusTone>;

/** A posting account: ready, locked after failures, waiting while its machine rests, or warned by the platform. */
export const ACCOUNT_HEALTH_TONE = { ready: 'ok', locked: 'err', resting: 'warn', strikes: 'warn' } as const satisfies Record<'ready' | 'locked' | 'resting' | 'strikes', StatusTone>;

export const REPLY_TONE = { new: 'info', seen: 'off' } as const satisfies Record<'new' | 'seen', StatusTone>;

/** Whether an integration or agent permission is on. Off is the safe default, not a fault. */
export const SWITCH_TONE = { on: 'ok', off: 'off' } as const satisfies Record<'on' | 'off', StatusTone>;
