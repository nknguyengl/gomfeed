import type { Channel, ErrorCode, ReadWarningCode, SourceParams } from '@gomfeed/contracts';
import { Injectable } from '@nestjs/common';
import { RsshubFetchError, type RsshubFetcher } from '../adapters/rsshub-client.ts';
import { mapRsshubItems, type MappedFeed } from '../domain/item-mapping.ts';
import { rsshubPathOf } from '../domain/rsshub-routes.ts';
import { YoutubeSearchBudget, type SearchBudget } from './youtube-search-budget.ts';

/**
 * What a read produced: the mapped feed, or why there is none. `retryAt`: when a failed read is
 * worth trying again, sooner or later than its schedule would say. `empty`: why an agent read has
 * no rows, when the page told.
 */
export type ReadOutcome = { ok: true; feed: MappedFeed; title?: string; empty?: ReadWarningCode } | { ok: false; code: ErrorCode; message: string; retryAt?: Date };

export interface PublicRead {
  channel: Channel;
  action: string;
  params: SourceParams;
  maxItems: number;
}

/** The day's counted searches, one budget per searching kind. */
export interface SearchBudgets {
  youtube?: SearchBudget;
}

/** True when a read spends a counted search: a YouTube keyword search. */
const isYoutubeSearch = (read: Pick<PublicRead, 'channel' | 'action'>): boolean => read.channel === 'youtube' && read.action === 'search';

/**
 * One anonymous read through RSSHub, mapped to collected items; shared by workspace runs and pool
 * reads, which each keep their own bookkeeping. The caller holds an RSSHub slot. `closing`: the hub
 * is stopping, so a failure is reported as an interrupted read rather than a broken route.
 * `budgets`: the daily YouTube search count, one taken before a search reaches Google; such a read
 * is refused without its budget, and answers `RATE_LIMITED` once the day's are used up (it waits
 * for its next run).
 */
export async function readPublic(rsshub: RsshubFetcher, read: PublicRead, closing: () => boolean, budgets: SearchBudgets = {}): Promise<ReadOutcome> {
  const path = rsshubPathOf(read.channel, read.action, read.params);
  if (!path) return { ok: false, code: 'BAD_INPUT', message: `Nothing to read for ${read.channel}.${read.action} with these params` };
  if (isYoutubeSearch(read)) {
    const budget = budgets.youtube;
    if (!budget) return { ok: false, code: 'BAD_INPUT', message: 'A YouTube search is read only with the daily search budget' };
    let taken: boolean;
    try {
      taken = await budget.take(new Date());
    } catch (err) {
      return { ok: false, code: 'UPSTREAM_BROKEN', message: `The YouTube search count could not be taken: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!taken) return { ok: false, code: 'RATE_LIMITED', message: `Today's ${budget.perDay} YouTube searches are used up; the read waits for its next run` };
  }
  try {
    const data = await rsshub.fetch(path, read.maxItems);
    return { ok: true, feed: mapRsshubItems(read.channel, data.items), ...(data.title ? { title: data.title } : {}) };
  } catch (err) {
    if (closing()) return { ok: false, code: 'INTERRUPTED', message: 'The hub stopped during the read' };
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, code: err instanceof RsshubFetchError ? err.code : 'UPSTREAM_BROKEN', message };
  }
}

/** What `readPublic` is gated by, one per hub process: the daily search budgets. */
@Injectable()
export class PublicReadGates {
  constructor(private readonly youtube: YoutubeSearchBudget) {}

  get budgets(): SearchBudgets {
    return { youtube: this.youtube };
  }
}
