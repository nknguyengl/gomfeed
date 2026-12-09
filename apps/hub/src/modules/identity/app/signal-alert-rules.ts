import {
  TIKTOK_COOKIE_ALERT_KEY,
  TIKTOK_SILENT_ALERT_KEY,
  TIKTOK_SILENT_HOURS,
  type SignalAlertFacts,
  type SignalAlertLevel,
  type TiktokCookieAlertFacts,
  type TiktokSilentAlertFacts,
} from '@gomfeed/contracts';

/** Reads of a channel in this many minutes decide its alert (and its state on the signal room). */
export const READ_ALERT_WINDOW_MIN = 60;
/** Fewer reads than this in the window never alert: a quiet channel flickers otherwise. */
export const READ_ALERT_MIN_READS = 10;
export const READ_WARN_RATE = 0.3;
export const READ_BAD_RATE = 0.6;

/** An offline agent alerts once it has been silent this long... */
export const AGENT_SILENT_MIN = 30;
/** ...and no longer once it has been silent this long (a machine left off for good). */
export const AGENT_FORGOTTEN_DAYS = 7;

/** Model calls of a task in this many minutes decide its alert. */
export const LLM_ALERT_WINDOW_MIN = 60;
export const LLM_ALERT_MIN_CALLS = 20;
export const LLM_WARN_RATE = 0.1;
export const LLM_BAD_RATE = 0.3;

/** No read at all for this long, with sources to read, means the collector stopped. */
export const HUB_SILENT_MIN = 15;

export interface OpenAlert {
  key: string;
  level: SignalAlertLevel;
  facts: SignalAlertFacts;
}

export interface ChannelReads {
  channel: string;
  reads: number;
  failed: number;
}

export interface SilentAgent {
  agentId: string;
  hostname: string;
  workspaceId: string;
  lastSeenAt: Date | null;
}

export interface TaskCalls {
  task: string;
  calls: number;
  errors: number;
}

/** What the alert tick reads; counts cover the rule windows above. */
export interface AlertInputs {
  now: Date;
  reads: readonly ChannelReads[];
  /** Agents not revoked and offline. */
  offlineAgents: readonly SilentAgent[];
  llm: readonly TaskCalls[];
  lastReadAt: Date | null;
  /** Enabled sources and pool feeds; with none the hub has nothing to read. */
  activeSources: number;
  /** The pool is on but the hub has no classify model: the pool labels nothing, so nothing is delivered. */
  poolWithoutClassify: boolean;
  /**
   * Industries that live workspaces use but whose catalog serves them nothing: approved with no
   * enabled source, or retired (only an approved industry's catalog is delivered).
   */
  emptyCatalogs: readonly EmptyCatalog[];
  tiktok: TiktokReads;
}

/** What the TikTok rules read: the reader's last answers and the TikTok feeds read. */
export interface TiktokReads {
  /**
   * The last TikTok read that reached the reader and says whether it is logged in: a success, or a
   * `NEED_SETUP` failure. Other failures (busy, a spent day, an interrupted read, TikTok blocking)
   * say nothing about the cookie and are skipped. Null: none kept.
   */
  lastReached: { ok: boolean; at: Date } | null;
  /** The last successful TikTok read. */
  lastOkAt: Date | null;
  /** TikTok feeds a live catalog lists (those the pool reads), and when the oldest of them was added. */
  liveFeeds: number;
  oldestFeedAt: Date | null;
}

export interface EmptyCatalog {
  industryId: string;
  industry: string;
  workspaces: number;
  retired: boolean;
}

const rate = (part: number, whole: number) => Math.round((part / whole) * 100) / 100;

function levelOf(part: number, whole: number, min: number, warnRate: number, badRate: number): SignalAlertLevel | null {
  if (whole < min) return null;
  const share = part / whole;
  if (share >= badRate) return 'bad';
  return share >= warnRate ? 'warn' : null;
}

/** Level of a channel's read failures in the window, null when it is fine or read too little. */
export function readFailureLevel(reads: number, failed: number): SignalAlertLevel | null {
  return levelOf(failed, reads, READ_ALERT_MIN_READS, READ_WARN_RATE, READ_BAD_RATE);
}

export function readAlerts(reads: readonly ChannelReads[]): OpenAlert[] {
  return reads.flatMap((r) => {
    const level = readFailureLevel(r.reads, r.failed);
    return level ? [{ key: `reads:${r.channel}`, level, facts: { channel: r.channel, reads: r.reads, failed: r.failed, rate: rate(r.failed, r.reads) } }] : [];
  });
}

export function agentAlerts(agents: readonly SilentAgent[], now: Date): OpenAlert[] {
  const silentFrom = now.getTime() - AGENT_SILENT_MIN * 60_000;
  const forgottenFrom = now.getTime() - AGENT_FORGOTTEN_DAYS * 86_400_000;
  return agents.flatMap((a) => {
    const seen = a.lastSeenAt?.getTime();
    if (seen === undefined || seen >= silentFrom || seen < forgottenFrom) return [];
    const minutes = Math.floor((now.getTime() - seen) / 60_000);
    return [{ key: `agent:${a.agentId}`, level: 'warn' as const, facts: { agentId: a.agentId, hostname: a.hostname, workspaceId: a.workspaceId, minutes } }];
  });
}

export function llmAlerts(tasks: readonly TaskCalls[]): OpenAlert[] {
  return tasks.flatMap((t) => {
    const level = levelOf(t.errors, t.calls, LLM_ALERT_MIN_CALLS, LLM_WARN_RATE, LLM_BAD_RATE);
    return level ? [{ key: `llm:${t.task}`, level, facts: { task: t.task, calls: t.calls, errors: t.errors, rate: rate(t.errors, t.calls) } }] : [];
  });
}

export function silentHubAlerts(lastReadAt: Date | null, activeSources: number, now: Date): OpenAlert[] {
  if (activeSources === 0) return [];
  const silentFrom = now.getTime() - HUB_SILENT_MIN * 60_000;
  if (lastReadAt && lastReadAt.getTime() >= silentFrom) return [];
  const facts: SignalAlertFacts = lastReadAt ? { minutes: Math.floor((now.getTime() - lastReadAt.getTime()) / 60_000) } : {};
  return [{ key: 'reads:silent', level: 'bad', facts }];
}

export function poolAlerts(poolWithoutClassify: boolean, emptyCatalogs: readonly EmptyCatalog[]): OpenAlert[] {
  const alerts: OpenAlert[] = poolWithoutClassify ? [{ key: 'pool:no-classify', level: 'bad', facts: {} }] : [];
  for (const c of emptyCatalogs) {
    const key = `catalog:${c.retired ? 'retired' : 'empty'}:${c.industryId}`;
    alerts.push({ key, level: 'warn', facts: { industry: c.industry, workspaces: c.workspaces } });
  }
  return alerts;
}

/**
 * The two TikTok alerts, both `bad` and both closed only by a successful TikTok read. The cookie one
 * stays open through reads that never reached TikTok (busy, a spent day). The silent one opens when
 * no TikTok read succeeded for `TIKTOK_SILENT_HOURS` while a feed older than that is read, whatever
 * the failures were (TikTok blocking, a reader down, no reader at all).
 */
export function tiktokAlerts(tiktok: TiktokReads, now: Date): OpenAlert[] {
  const alerts: OpenAlert[] = [];
  const minutesSince = (at: Date) => Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60_000));
  if (tiktok.lastReached && !tiktok.lastReached.ok) {
    const facts: TiktokCookieAlertFacts = { minutes: minutesSince(tiktok.lastReached.at) };
    alerts.push({ key: TIKTOK_COOKIE_ALERT_KEY, level: 'bad', facts });
  }
  const silentFrom = now.getTime() - TIKTOK_SILENT_HOURS * 3_600_000;
  const feedOldEnough = tiktok.liveFeeds > 0 && tiktok.oldestFeedAt !== null && tiktok.oldestFeedAt.getTime() <= silentFrom;
  const readLately = tiktok.lastOkAt !== null && tiktok.lastOkAt.getTime() > silentFrom;
  if (feedOldEnough && !readLately) {
    const facts: TiktokSilentAlertFacts = {
      feeds: tiktok.liveFeeds,
      ...(tiktok.lastOkAt ? { hours: Math.floor(minutesSince(tiktok.lastOkAt) / 60) } : {}),
    };
    alerts.push({ key: TIKTOK_SILENT_ALERT_KEY, level: 'bad', facts });
  }
  return alerts;
}

/** Every alert the inputs call for. */
export function alertsOf(inputs: AlertInputs): OpenAlert[] {
  return [
    ...readAlerts(inputs.reads),
    ...agentAlerts(inputs.offlineAgents, inputs.now),
    ...llmAlerts(inputs.llm),
    ...silentHubAlerts(inputs.lastReadAt, inputs.activeSources, inputs.now),
    ...poolAlerts(inputs.poolWithoutClassify, inputs.emptyCatalogs),
    ...tiktokAlerts(inputs.tiktok, inputs.now),
  ];
}
