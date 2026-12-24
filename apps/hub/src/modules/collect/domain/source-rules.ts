// Source validation against the channel catalog, the run schedule (backoff, jitter, empty streak) and the edit rule.
import {
  CHANNEL_CATALOG,
  feedOfSource,
  SIGNAL_LABEL_MAX,
  type ActionSpec,
  type Backend,
  type Channel,
  type ErrorCode,
  type ReadWarningCode,
  type RunWarning,
  type SourceParams,
} from '@gomfeed/contracts';
import { rsshubPathOf } from './rsshub-routes.ts';

export type SpecCheck = { ok: true; params: SourceParams } | { ok: false; message: string };

/** True for a kind only the industry catalog may list (`ActionSpec.systemOnly`): a member never adds it. */
export function isSystemOnly(channel: Channel, action: string): boolean {
  const actions: Record<string, ActionSpec> = CHANNEL_CATALOG[channel];
  return Object.hasOwn(actions, action) && actions[action]!.systemOnly === true;
}

/**
 * The action must exist for the channel, allow the backend, and the params must match its spec.
 * Returns the params normalized: trimmed, defaults filled in, empty optional ones dropped, so two
 * spellings of the same read compare equal.
 */
export function checkSourceSpec(input: { channel: Channel; action: string; backend: Backend; params: SourceParams }): SpecCheck {
  const actions: Record<string, ActionSpec> = CHANNEL_CATALOG[input.channel];
  const action = Object.hasOwn(actions, input.action) ? actions[input.action] : undefined;
  if (!action) return { ok: false, message: `${input.channel} has no action "${input.action}" (known: ${Object.keys(actions).join(', ')})` };
  if (!action.backends.includes(input.backend)) {
    return { ok: false, message: `${input.channel} ${input.action} cannot be a ${input.backend} source (allowed: ${action.backends.join(', ')})` };
  }
  const known = new Set(action.params.map((p) => p.name));
  const unknown = Object.keys(input.params).filter((k) => !known.has(k));
  if (unknown.length) return { ok: false, message: `Unknown params for ${input.channel} ${input.action}: ${unknown.join(', ')}` };
  const params: SourceParams = {};
  for (const spec of action.params) {
    const value = (input.params[spec.name] ?? spec.default ?? '').trim();
    if (!value) {
      if (spec.required) return { ok: false, message: `Missing required param "${spec.name}" (${spec.label})` };
      continue;
    }
    // Becomes a URL path segment, where `.` and `..` would name another route.
    if (/^\.+$/.test(value)) return { ok: false, message: `Param "${spec.name}" cannot be only dots` };
    if (spec.type === 'enum' && spec.options && !spec.options.includes(value)) {
      return { ok: false, message: `Param "${spec.name}" must be one of ${spec.options.join(', ')}` };
    }
    params[spec.name] = value;
  }
  // A prefix the route drops (`@user`, `r/sub`) can still leave nothing usable behind.
  if (input.backend === 'public' && rsshubPathOf(input.channel, input.action, params) === null) {
    return { ok: false, message: `These params name nothing to read for ${input.channel} ${input.action}` };
  }
  // An account source becomes an agent job: params the agent would refuse are refused here, once.
  if (input.backend === 'account' && feedOfSource(input.channel, input.action, params) === null) {
    return { ok: false, message: `These params are not an agent read for ${input.channel} ${input.action}` };
  }
  return { ok: true, params };
}

/**
 * A read's stored error as members see it: the stored text is the reader's own, for operators,
 * and can name the tool that read. Members get the same text without that name.
 */
export const memberReadMessage = (message: string | null): string | null =>
  message === null ? null : message.replace(/rss-?hub|open-?cli/gi, 'the reader');

/** Params with sorted keys, the form stored and compared by the unique index of sources. */
export function canonicalParams(params: SourceParams): SourceParams {
  return Object.fromEntries(Object.entries(params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Rows one OpenCLI read asks for: the plugins page through at most this many per channel. */
const OPENCLI_LIMIT: Record<Channel, number> = { facebook: 50, threads: 50, instagram: 50, reddit: 100, x: 100, bluesky: 100, forum: 100, youtube: 100, tiktok: 100 };

export const opencliLimit = (channel: Channel, maxItems: number): number => Math.min(maxItems, OPENCLI_LIMIT[channel]);

const BACKOFF_CODES: readonly ErrorCode[] = ['UPSTREAM_BROKEN', 'TIMEOUT', 'NOT_FOUND'];
const MAX_BACKOFF_MINUTES = 24 * 60;
const JITTER = 0.2;
export const EMPTY_STREAK_THRESHOLD = 3;
/** A source that never had a post is spaced out only from this suspicious read in a row: it may just be new. */
const SUSPECT_THRESHOLD_NEW_SOURCE = 3;

export interface SchedulePlan {
  nextRunAt: Date;
  failCount: number;
  emptyCount: number;
  suspectCount: number;
  emptyStreak: boolean;
}

/** Vietnam's offset from UTC; it keeps no daylight saving. */
const VIETNAM_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** One minute into the Vietnamese day after `now`'s: when a day's search budget is whole again. */
export function nextVietnamDay(now: Date): Date {
  const dayStart = Math.floor((now.getTime() + VIETNAM_OFFSET_MS) / DAY_MS) * DAY_MS - VIETNAM_OFFSET_MS;
  return new Date(dayStart + DAY_MS + 60_000);
}

/**
 * When a source runs next. A failed run that says when to try again (`retryAt`: a busy reader, a
 * day's searches spent) comes back then, its counters untouched. Route failures back off
 * exponentially (capped at a day); other runs come back after `everyMinutes` ± 20 % so sources do
 * not fire in lockstep. Successful runs that fetch nothing count towards an empty streak, but only
 * once the source has produced items: a source that never did is "nothing posted yet", not a broken route.
 *
 * `empty` is why the agent says a run came back empty. A suspicious one backs off by its own count,
 * not by the empty streak: a quiet group is empty for days, and one slow page must not cost it a
 * day. An account outside the group reads nothing until a person joins it, so it tries once a day.
 */
export function planNextRun(
  source: { everyMinutes: number; failCount: number; emptyCount: number; suspectCount?: number },
  run: { code: ErrorCode | null; fetched: number; hadItemsBefore: boolean; retryAt?: Date | null; empty?: ReadWarningCode | null },
  finishedAt: Date,
  random: () => number = Math.random,
): SchedulePlan {
  const at = (minutes: number) => new Date(finishedAt.getTime() + minutes * 60_000);
  const every = source.everyMinutes;
  const backoff = (count: number) => at(Math.max(every, Math.min(every * 2 ** count, MAX_BACKOFF_MINUTES)));
  const { failCount, emptyCount, suspectCount = 0 } = source;
  if (run.code && run.retryAt) return { nextRunAt: run.retryAt, failCount, emptyCount, suspectCount, emptyStreak: false };
  if (run.code && BACKOFF_CODES.includes(run.code)) {
    return { nextRunAt: backoff(failCount + 1), failCount: failCount + 1, emptyCount, suspectCount, emptyStreak: false };
  }
  const jittered = every * (1 + (random() * 2 - 1) * JITTER);
  if (run.code) return { nextRunAt: at(jittered), failCount, emptyCount, suspectCount, emptyStreak: false };
  if (run.fetched > 0) return { nextRunAt: at(jittered), failCount: 0, emptyCount: 0, suspectCount: 0, emptyStreak: false };

  const emptied = { failCount: 0, emptyCount: run.hadItemsBefore ? emptyCount + 1 : emptyCount };
  if (run.empty === 'NOT_MEMBER') {
    return { ...emptied, nextRunAt: at(Math.max(jittered, MAX_BACKOFF_MINUTES)), suspectCount: 0, emptyStreak: false };
  }
  if (run.empty === 'SUSPECT_EMPTY') {
    const count = suspectCount + 1;
    const spaced = count >= (run.hadItemsBefore ? 1 : SUSPECT_THRESHOLD_NEW_SOURCE);
    return { ...emptied, nextRunAt: spaced ? backoff(count) : at(jittered), suspectCount: count, emptyStreak: false };
  }
  return { ...emptied, nextRunAt: at(jittered), suspectCount: 0, emptyStreak: emptied.emptyCount >= EMPTY_STREAK_THRESHOLD };
}

/** The source read nothing `emptyCount` runs in a row: its route or the page layout may have changed. */
export const emptyStreakWarning = (emptyCount: number): RunWarning => ({ code: 'EMPTY_STREAK', n: emptyCount });

const LEGACY_EMPTY_STREAK = /^EMPTY_STREAK(?:$|:\s*(\d{1,9})?)/;
const LEGACY_SKIPPED = 'skipped item without id';

/**
 * Warnings stored as sentences before they had codes, as codes: the empty streak (with its count
 * when the sentence has it) and the skipped entries, one warning for all of them. A sentence of
 * any other kind is kept as it is and shown as an unknown warning.
 */
export function runWarningsOf(legacy: readonly string[]): (RunWarning | string)[] {
  const warnings: (RunWarning | string)[] = [];
  let skipped = 0;
  for (const text of legacy) {
    const streak = LEGACY_EMPTY_STREAK.exec(text);
    if (streak) warnings.push(streak[1] === undefined ? { code: 'EMPTY_STREAK' } : emptyStreakWarning(Number(streak[1])));
    else if (text.startsWith(LEGACY_SKIPPED)) skipped++;
    else warnings.push(text);
  }
  return skipped > 0 ? [{ code: 'SKIPPED_ITEMS', n: skipped }, ...warnings] : warnings;
}

/**
 * Whether a re-read text is an edit worth a new rev. Partial reads do not count: an empty text, or
 * one already contained in the stored text (Instagram thumbnail alt vs the opened caption, a
 * truncated preview).
 */
export function isEdit(stored: string, incoming: string): boolean {
  const next = incoming.trim();
  return next !== stored.trim() && next !== '' && !stored.includes(next);
}

/** What the signal room shows for a pool feed: its action and parameter values, cut to the label limit. */
export function poolFeedLabel(action: string, params: SourceParams): string {
  return [action, ...Object.values(params)].join(' ').slice(0, SIGNAL_LABEL_MAX);
}
