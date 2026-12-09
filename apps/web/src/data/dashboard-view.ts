import type { AgentSummary, Channel, ErrorCode, Lead, LeadPage, SocialAccount, Source, SourceRun } from '@gomfeed/contracts';

import type { StatusTone } from '@/components/app/status-badge';

// The hub has no dashboard endpoint: every block of the dashboard is derived here from the lists
// the other screens read, so the numbers always agree with them.


export interface SourceTotals {
  /** Posts kept from every source, all time. */
  items: number;
  sources: number;
  enabled: number;
}

export function sourceTotals(sources: readonly Source[]): SourceTotals {
  return {
    items: sources.reduce((sum, source) => sum + source.itemCount, 0),
    sources: sources.length,
    enabled: sources.filter((source) => source.enabled).length,
  };
}

/** Sources whose last run ended with an error code, and the codes in the order they appear. */
export function failingSources(sources: readonly Source[]): { sources: Source[]; codes: ErrorCode[] } {
  const failing = sources.filter((source) => source.lastRun?.errorCode);
  const codes = [...new Set(failing.flatMap((source) => (source.lastRun?.errorCode ? [source.lastRun.errorCode] : [])))];
  return { sources: failing, codes };
}

/** A count taken from one page of a list: when the list goes on, the real number may be higher. */
export interface PageCount {
  count: number;
  /** The list has more pages, so `count` is only a floor. */
  more: boolean;
}

/** Leads waiting for approval, counted from the first page of their own list. */
export function pendingLeads(waiting: LeadPage): PageCount {
  return { count: waiting.items.length, more: waiting.nextCursor !== null };
}

export interface ChannelShare {
  channel: Channel;
  action: string;
  items: number;
  /** The row's length against the largest row, 0–1. */
  share: number;
}

/** Kept posts per channel and action, largest first; a channel and action with no posts is left out. */
export function itemsByChannel(sources: readonly Source[]): ChannelShare[] {
  const totals = new Map<string, { channel: Channel; action: string; items: number }>();
  for (const source of sources) {
    const key = `${source.channel}:${source.action}`;
    const row = totals.get(key) ?? { channel: source.channel, action: source.action, items: 0 };
    row.items += source.itemCount;
    totals.set(key, row);
  }
  const rows = [...totals.values()].filter((row) => row.items > 0).sort((a, b) => b.items - a.items);
  const largest = rows[0]?.items ?? 0;
  return rows.map((row) => ({ ...row, share: largest ? row.items / largest : 0 }));
}

export type RunOutcome = { kind: 'running' } | { kind: 'ok'; fresh: number } | { kind: 'error'; code: ErrorCode };

export function runOutcome(run: SourceRun): RunOutcome {
  if (run.errorCode) return { kind: 'error', code: run.errorCode };
  if (run.finishedAt === null) return { kind: 'running' };
  return { kind: 'ok', fresh: run.new };
}

export interface RecentRun {
  source: Source;
  run: SourceRun;
  outcome: RunOutcome;
}

/** The last run of each source that has run, latest start first. */
export function recentRuns(sources: readonly Source[], limit = 6): RecentRun[] {
  return sources
    .flatMap((source) => (source.lastRun ? [{ source, run: source.lastRun, outcome: runOutcome(source.lastRun) }] : []))
    .sort((a, b) => Date.parse(b.run.startedAt) - Date.parse(a.run.startedAt))
    .slice(0, limit);
}

export type Attention =
  | { kind: 'account'; reason: 'error'; account: SocialAccount; code: ErrorCode; tone: StatusTone }
  | { kind: 'account'; reason: 'locked'; account: SocialAccount; until: string; tone: StatusTone }
  | { kind: 'agent'; reason: 'offline' | 'revoked' | 'outdated'; agent: AgentSummary; tone: StatusTone }
  | { kind: 'source'; reason: 'failing'; source: Source; tone: StatusTone };

const TONE_RANK = { err: 0, warn: 1, info: 2, off: 3, ok: 4 } as const satisfies Record<StatusTone, number>;

/**
 * What stops collection: accounts that failed or are locked, agents that are offline, revoked or
 * too old for jobs, and sources failing in a row. Errors first, then warnings, then the rest.
 * An account that failed and is locked shows once, as the error.
 */
export function attentionItems(
  agents: readonly AgentSummary[],
  accounts: readonly SocialAccount[],
  sources: readonly Source[],
  now: number,
): Attention[] {
  const items: Attention[] = [];
  for (const account of accounts) {
    const { lastErrorCode, lockedUntil } = account.health;
    if (lastErrorCode) items.push({ kind: 'account', reason: 'error', account, code: lastErrorCode, tone: 'err' });
    else if (lockedUntil && Date.parse(lockedUntil) > now) items.push({ kind: 'account', reason: 'locked', account, until: lockedUntil, tone: 'warn' });
  }
  for (const agent of agents) {
    if (agent.status === 'revoked') items.push({ kind: 'agent', reason: 'revoked', agent, tone: 'off' });
    else if (agent.status === 'offline') items.push({ kind: 'agent', reason: 'offline', agent, tone: 'warn' });
    else if (agent.outdated) items.push({ kind: 'agent', reason: 'outdated', agent, tone: 'warn' });
  }
  for (const source of sources) {
    if (source.failCount > 0) items.push({ kind: 'source', reason: 'failing', source, tone: 'err' });
  }
  // Array.prototype.sort is stable, so each tone keeps accounts, agents, sources in that order.
  return items.sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone]);
}
