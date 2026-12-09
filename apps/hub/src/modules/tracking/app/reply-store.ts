import { Injectable } from '@nestjs/common';
import { Reply, UNSEEN_REPLIES_CAP, type MarkRepliesSeen, type ReplyPage, type ReplyQuery } from '@gomfeed/contracts';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { items } from '../../collect/system.ts';
import { MemberLinks } from '../../identity/index.ts';
import { postedComments } from '../../outreach/system.ts';
import { commentReplies } from '../schema.ts';

/** `first_seen_at` in UTC with microseconds: exact, so a page boundary never skips or repeats a reply. */
const firstSeenText = sql<string>`to_char(${commentReplies.firstSeenAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Page position: the last reply's first-seen time and id. */
const Cursor = z.tuple([z.string().refine((s) => CURSOR_TIME.test(s) && !Number.isNaN(Date.parse(s))), z.uuid()]);
type Cursor = z.infer<typeof Cursor>;

const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString('base64url');

function decodeCursor(raw: string): Cursor {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through: a cursor is opaque, anything we did not issue is bad input.
  }
  throw new HubHttpError(400, 'BAD_INPUT', 'Invalid cursor');
}

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

/** Replies of the current workspace for the replies screen: the list, the unseen count, marking seen. */
@Injectable()
export class ReplyStore {
  constructor(
    private readonly tenant: TenantTx,
    private readonly links: MemberLinks,
  ) {}

  /** Newest first. */
  async list(query: ReplyQuery): Promise<ReplyPage> {
    const where: SQL[] = [];
    if (query.unseen) where.push(isNull(commentReplies.seenAt));
    if (query.cursor) {
      const [at, id] = decodeCursor(query.cursor);
      where.push(sql`(${commentReplies.firstSeenAt}, ${commentReplies.id}) < (${at}::timestamptz, ${id}::uuid)`);
    }
    const rows = await this.tenant.tx
      .select({
        reply: commentReplies,
        firstSeenText,
        comment: { text: postedComments.text, url: postedComments.commentUrl, postedAt: postedComments.postedAt },
        post: { url: items.url, author: items.author },
      })
      .from(commentReplies)
      .innerJoin(postedComments, eq(postedComments.id, commentReplies.postedCommentId))
      .innerJoin(items, and(eq(items.workspaceId, postedComments.workspaceId), eq(items.id, postedComments.itemId)))
      .where(and(...where))
      .orderBy(desc(commentReplies.firstSeenAt), desc(commentReplies.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const names = await this.links.memberNames(page.flatMap((row) => (row.reply.seenBy ? [row.reply.seenBy] : [])));
    const last = page.at(-1);
    return {
      replies: page.map(({ reply, comment, post }) =>
        Reply.parse({
          id: reply.id,
          leadId: reply.leadId,
          platform: reply.platform,
          author: reply.author,
          authorUrl: reply.authorUrl,
          text: reply.text,
          url: reply.url,
          publishedAt: iso(reply.publishedAt),
          firstSeenAt: reply.firstSeenAt.toISOString(),
          seenAt: iso(reply.seenAt),
          seenByName: reply.seenBy ? (names.get(reply.seenBy) ?? null) : null,
          comment: { text: comment.text ?? '', url: comment.url, postedAt: comment.postedAt.toISOString() },
          post,
        }),
      ),
      nextCursor: rows.length > query.limit && last ? encodeCursor([last.firstSeenText, last.reply.id]) : null,
    };
  }

  /** Replies nobody marked seen, counted up to UNSEEN_REPLIES_CAP. */
  async unseenCount(): Promise<number> {
    const { rows } = await this.tenant.tx.execute<{ count: number }>(sql`
      select count(*)::int as count from (
        select 1 from comment_replies where seen_at is null limit ${UNSEEN_REPLIES_CAP}) unseen`);
    return rows[0]?.count ?? 0;
  }

  /**
   * Marks the listed replies, or every reply first seen up to `upTo`, seen by `memberId`. Replies
   * seen already keep who saw them first. `upTo` is compared at millisecond precision, as the
   * list shows the times, so "mark all seen" covers the newest reply listed.
   */
  async markSeen(input: MarkRepliesSeen, memberId: string): Promise<number> {
    const which =
      'ids' in input
        ? inArray(commentReplies.id, [...new Set(input.ids)])
        : sql`date_trunc('milliseconds', ${commentReplies.firstSeenAt}) <= ${input.upTo}::timestamptz`;
    const updated = await this.tenant.tx
      .update(commentReplies)
      .set({ seenAt: sql`now()`, seenBy: memberId })
      .where(and(which, isNull(commentReplies.seenAt)))
      .returning({ id: commentReplies.id });
    return updated.length;
  }
}
