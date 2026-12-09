import type { Channel, ErrorCode, SourceParams } from '@gomfeed/contracts';
import { Injectable } from '@nestjs/common';
import { RsshubFetchError, type RsshubFetcher } from '../adapters/rsshub-client.ts';
import { mapRsshubItems, type MappedFeed } from '../domain/item-mapping.ts';
import { rsshubPathOf, tiktokReaderCodeOf } from '../domain/rsshub-routes.ts';
import { nextVietnamDay } from '../domain/source-rules.ts';
import { TiktokSearchBudget, YoutubeSearchBudget, type SearchBudget } from './youtube-search-budget.ts';

/**
 * What a read produced: the mapped feed, or why there is none. `retryAt`: when a failed read is
 * worth trying again, sooner or later than its schedule would say (a busy reader, a spent day).
 */
export type ReadOutcome = { ok: true; feed: MappedFeed; title?: string } | { ok: false; code: ErrorCode; message: string; retryAt?: Date };

export interface PublicRead {
  channel: Channel;
  action: string;
  params: SourceParams;
  maxItems: number;
}

/** The day's counted searches, one budget per searching kind. */
export interface SearchBudgets {
  youtube?: SearchBudget;
  tiktok?: SearchBudget;
}

type SearchKind = keyof SearchBudgets;

const SEARCH_NAMES: Record<SearchKind, string> = { youtube: 'YouTube', tiktok: 'TikTok' };

/** The counted search a read spends, if any: a YouTube or a TikTok keyword search. */
function searchKindOf(read: Pick<PublicRead, 'channel' | 'action'>): SearchKind | null {
  if (read.action !== 'search') return null;
  return read.channel === 'youtube' || read.channel === 'tiktok' ? read.channel : null;
}

/** A TikTok read the reader answered busy is tried again this soon, not a day later. */
export const TIKTOK_BUSY_RETRY_MINUTES = 15;

/**
 * Reader answers that come before any search reaches TikTok (busy, its own day spent, a keyword it
 * refuses, no answer, no reader address): the hub gives the day's search back.
 */
const TIKTOK_NOT_SEARCHED = new Set(['BUSY', 'DAILY_LIMIT', 'BAD_QUERY', 'UNREACHABLE', 'NOT_CONFIGURED']);

/** When a failed TikTok read is tried again, when its reader code says so; undefined keeps the schedule. */
function tiktokRetryAt(readerCode: string | null, now: Date): Date | undefined {
  if (readerCode === 'BUSY') return new Date(now.getTime() + TIKTOK_BUSY_RETRY_MINUTES * 60_000);
  if (readerCode === 'DAILY_LIMIT') return nextVietnamDay(now);
  return undefined;
}

/**
 * One anonymous read through RSSHub, mapped to collected items; shared by workspace runs and pool
 * reads, which each keep their own bookkeeping. The caller holds an RSSHub slot, and, for a TikTok
 * search, `PublicReadGates.exclusive`. `closing`: the hub is stopping, so a failure is reported as
 * an interrupted read rather than a broken route.
 * `budgets`: the daily YouTube and TikTok search counts, one taken before a search reaches its
 * network; such a read is refused without its budget, and answers `RATE_LIMITED` once the day's are
 * used up (a YouTube search waits for its next run, a TikTok one for the next Vietnamese day).
 * A TikTok search the reader refused before it searched gives its count back.
 */
export async function readPublic(rsshub: RsshubFetcher, read: PublicRead, closing: () => boolean, budgets: SearchBudgets = {}): Promise<ReadOutcome> {
  const path = rsshubPathOf(read.channel, read.action, read.params);
  if (!path) return { ok: false, code: 'BAD_INPUT', message: `Nothing to read for ${read.channel}.${read.action} with these params` };
  const kind = searchKindOf(read);
  const budget = kind ? budgets[kind] : undefined;
  const takenAt = new Date();
  if (kind) {
    // A read queued behind a TikTok search can start after the hub began stopping: it spends nothing.
    if (closing()) return { ok: false, code: 'INTERRUPTED', message: 'The hub stopped before the read' };
    const name = SEARCH_NAMES[kind];
    if (!budget) return { ok: false, code: 'BAD_INPUT', message: `A ${name} search is read only with the daily search budget` };
    let taken: boolean;
    try {
      taken = await budget.take(takenAt);
    } catch (err) {
      return { ok: false, code: 'UPSTREAM_BROKEN', message: `The ${name} search count could not be taken: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!taken) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        message: `Today's ${budget.perDay} ${name} searches are used up; the read waits for its next run`,
        ...(kind === 'tiktok' ? { retryAt: nextVietnamDay(takenAt) } : {}),
      };
    }
  }
  try {
    const data = await rsshub.fetch(path, read.maxItems);
    return { ok: true, feed: mapRsshubItems(read.channel, data.items), ...(data.title ? { title: data.title } : {}) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const readerCode = kind === 'tiktok' ? tiktokReaderCodeOf(message) : null;
    if (budget && readerCode !== null && TIKTOK_NOT_SEARCHED.has(readerCode)) {
      // Best effort: a count that cannot be given back costs one search of the day, nothing more.
      await budget.refund(takenAt).catch(() => undefined);
    }
    if (closing()) return { ok: false, code: 'INTERRUPTED', message: 'The hub stopped during the read' };
    const code = err instanceof RsshubFetchError ? err.code : 'UPSTREAM_BROKEN';
    const retryAt = tiktokRetryAt(readerCode, new Date());
    return { ok: false, code, message, ...(retryAt ? { retryAt } : {}) };
  }
}

/**
 * What `readPublic` is gated by, one per hub process: the daily search budgets, and the one TikTok
 * search at a time. The reader serves one read at a time and answers `BUSY` to a second, so the hub
 * queues its own TikTok searches here; the reader's own lock is only the last guard.
 */
@Injectable()
export class PublicReadGates {
  /** Settles when the last queued TikTok search is done. */
  private tiktokTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly youtube: YoutubeSearchBudget,
    private readonly tiktok: TiktokSearchBudget,
  ) {}

  get budgets(): SearchBudgets {
    return { youtube: this.youtube, tiktok: this.tiktok };
  }

  /**
   * Runs `fn`, a read's slot and its `readPublic`: a TikTok search only after every TikTok search
   * queued before it has finished, so it takes its budget and its slot only once it can run; any
   * other read at once.
   */
  async exclusive<T>(read: Pick<PublicRead, 'channel' | 'action'>, fn: () => Promise<T>): Promise<T> {
    if (searchKindOf(read) !== 'tiktok') return fn();
    const before = this.tiktokTail;
    let release!: () => void;
    this.tiktokTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await before;
      return await fn();
    } finally {
      release();
    }
  }
}
