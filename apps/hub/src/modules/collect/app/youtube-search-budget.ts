import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { POOL_DB, type PoolDb } from '../../../platform/db/with-pool.ts';

/**
 * YouTube searches the hub makes in one day at most. Google gives `search.list` its own bucket of
 * 100 calls a day; this leaves room for an operator's checks and a retry.
 */
export const YOUTUBE_SEARCH_PER_DAY = 60;

/**
 * TikTok searches the hub asks the reader for in one Vietnamese day at most. Above the catalog's
 * 40 TikTok sources: a feed's schedule moves by ±20 %, so one day can hold two of its reads.
 */
export const TIKTOK_SEARCH_PER_DAY = 48;

/** Gates the reads that spend a counted search; `readPublic` asks it before a YouTube or TikTok search. */
export interface SearchBudget {
  /** Searches the day allows. */
  readonly perDay: number;
  /** Takes one search of `now`'s day: false when the day's ceiling is reached (and nothing is taken). */
  take(now?: Date): Promise<boolean>;
  /** Gives back one search of `now`'s day, for a read refused before it searched; never below zero. */
  refund(now?: Date): Promise<void>;
}

/**
 * A day's search count in a hub-wide table `(day date primary key, searches int)`, the day taken
 * in `zone`. Raised in one conditional statement, so concurrent reads never pass the ceiling.
 */
class DailySearchCount implements SearchBudget {
  private readonly table: ReturnType<typeof sql.identifier>;

  constructor(
    private readonly db: PoolDb,
    table: 'youtube_search_days' | 'tiktok_search_days',
    readonly perDay: number,
    private readonly zone: string,
  ) {
    this.table = sql.identifier(table);
  }

  private dayOf(now: Date) {
    return sql`(${now.toISOString()}::timestamptz at time zone ${this.zone})::date`;
  }

  take(now: Date = new Date()): Promise<boolean> {
    return this.db.withPool(async (tx) => {
      const result = await tx.execute(sql`
        insert into ${this.table} as d (day, searches)
        values (${this.dayOf(now)}, 1)
        on conflict (day) do update set searches = d.searches + 1 where d.searches < ${this.perDay}
        returning d.searches`);
      return (result.rowCount ?? 0) > 0;
    });
  }

  refund(now: Date = new Date()): Promise<void> {
    return this.db.withPool(async (tx) => {
      await tx.execute(sql`update ${this.table} set searches = searches - 1 where day = ${this.dayOf(now)} and searches > 0`);
    });
  }
}

/** The day's YouTube searches, in `youtube_search_days`. Google's quota day resets at midnight Pacific time. */
@Injectable()
export class YoutubeSearchBudget extends DailySearchCount {
  constructor(@Inject(POOL_DB) db: PoolDb) {
    super(db, 'youtube_search_days', YOUTUBE_SEARCH_PER_DAY, 'America/Los_Angeles');
  }
}

/** The day's TikTok searches, in `tiktok_search_days`, counted by the Vietnamese day. */
@Injectable()
export class TiktokSearchBudget extends DailySearchCount {
  constructor(@Inject(POOL_DB) db: PoolDb) {
    super(db, 'tiktok_search_days', TIKTOK_SEARCH_PER_DAY, 'Asia/Ho_Chi_Minh');
  }
}
