import { Inject, Injectable } from '@nestjs/common';
import type { MemberLinkChannel } from '@gomfeed/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { TenantTx } from '../../../../platform/nest/tenant-transaction.ts';
import { PERMISSION_CHECKER, type PermissionChecker } from '../../../../platform/nest/tokens.ts';
import { MemberLinks, type LinkedMember } from '../../../identity/index.ts';
import { replyNotifications } from '../../../tracking/system.ts';
import { CardOutbox } from './card-outbox.ts';
import type { ChatBot, ChatChannel, Delivery, SyncControl } from './chat-transport.ts';
import { replyNotice } from './reply-notice.ts';

/** Reply notices per chat and hour at most; the rest wait (the web list shows every reply anyway). */
export const NOTICES_PER_HOUR = 20;
/** Notices sent per sync at most; the next sync picks up the rest. */
export const NOTICES_PER_SYNC = 50;
/**
 * A failed send waits 2^(attempts - 1) minutes, an hour at most (see `CardOutbox`); a bad request
 * at this many failures gives the notice up.
 */
const MAX_BAD_REQUESTS = 5;
/** The permission a member needs to hear of replies (the replies are on leads). */
const READ_PERMISSION = 'lead:read';

interface Task<R> {
  id: string;
  chatId: string;
  rendered: R;
}

/**
 * Reply notices of every chat app, from `reply_notifications` (the tracker queues them). Like the
 * card outbox: plans in one short tenant transaction, sends outside any transaction, writes each
 * result in a short transaction of its own. Delivery is at least once: a notice sent but not
 * recorded (the process gone in between) is sent again.
 */
@Injectable()
export class ReplyOutbox {
  constructor(
    private readonly tenant: TenantTx,
    private readonly cards: CardOutbox,
    private readonly links: MemberLinks,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
  ) {}

  /**
   * Sends the workspace's due reply notices on the bot's app. Throws `BotUnauthorized` when the
   * app rejects the token; any other failure puts the notice off. Stopping lets the notice in
   * flight finish and record its result.
   */
  async sync<B extends ChatBot, R>(channel: ChatChannel<B, R>, bot: B, control: SyncControl): Promise<void> {
    if (control.stopping) return;
    const tasks = await this.cards.inTenant(bot.workspaceId, () => this.plan(channel, bot));
    const blocked = new Set<string>();
    for (const task of tasks) {
      if (control.stopping) return;
      if (blocked.has(task.chatId)) continue;
      const delivery = await channel.transport.send(bot, task.chatId, task.rendered, control.signal);
      if (control.signal.aborted && delivery.kind !== 'sent') return;
      if (delivery.kind === 'blocked') blocked.add(task.chatId);
      await this.cards.inTenant(bot.workspaceId, () => this.record(channel.channel, task, delivery));
    }
  }

  /**
   * The notices to send now, rendered; forgets those whose member has no chat left (the tracker's
   * tick forgets old rows, whether a bot runs or not).
   */
  private async plan<B extends ChatBot, R>(channel: ChatChannel<B, R>, bot: B): Promise<Task<R>[]> {
    const tx = this.tenant.tx;
    const name = channel.channel;
    const linked = new Map<string, LinkedMember>();
    for (const link of await this.links.allLinks(name)) {
      if (this.can(link.role, READ_PERMISSION)) linked.set(link.memberId, link);
    }
    // A member who unlinked the app, left, or may no longer read leads gets none of their notices.
    const keep = [...linked.keys()].map((id) => sql`${id}::uuid`);
    await tx.execute(sql`
      delete from reply_notifications
      where channel = ${name} and sent_at is null ${keep.length > 0 ? sql`and member_id not in (${sql.join(keep, sql`, `)})` : sql``}`);
    const counts = await tx
      .select({ memberId: replyNotifications.memberId, count: sql<number>`count(*)::int` })
      .from(replyNotifications)
      .where(and(eq(replyNotifications.channel, name), sql`${replyNotifications.sentAt} > now() - interval '1 hour'`))
      .groupBy(replyNotifications.memberId);
    const sentLastHour = new Map(counts.map((row) => [row.memberId, row.count]));
    // Each chat gets what is left of its hourly limit, in SQL: a chat at its limit (or blocked, its
    // notices waiting as they are) never fills the batch and holds the others back. One put off or
    // given up is not due.
    const room = [...linked.values()]
      .filter((link) => !link.blocked)
      .map((link) => ({ memberId: link.memberId, left: NOTICES_PER_HOUR - (sentLastHour.get(link.memberId) ?? 0) }))
      .filter((member) => member.left > 0)
      .map((member) => sql`(${member.memberId}::uuid, ${member.left}::int)`);
    if (room.length === 0) return [];
    const { rows: due } = await tx.execute<{
      id: string;
      memberId: string;
      leadId: string;
      platform: string;
      author: string;
      text: string;
      replyUrl: string | null;
      postUrl: string;
    }>(sql`
      select d.id, d.member_id as "memberId", r.lead_id as "leadId", r.platform, r.author, r.text, r.url as "replyUrl", i.url as "postUrl"
      from (
        select n.id, n.member_id, n.reply_id, n.created_at, room.left_this_hour,
          row_number() over (partition by n.member_id order by n.created_at, n.id) as nth
        from reply_notifications n
        join (values ${sql.join(room, sql`, `)}) as room(member_id, left_this_hour) on room.member_id = n.member_id
        where n.channel = ${name} and n.sent_at is null and n.failed_at is null and (n.retry_at is null or n.retry_at <= now())
      ) d
      join comment_replies r on r.id = d.reply_id
      join posted_comments p on p.id = r.posted_comment_id
      join items i on i.workspace_id = p.workspace_id and i.id = p.item_id
      where d.nth <= d.left_this_hour
      order by d.created_at, d.id
      limit ${NOTICES_PER_SYNC}`);
    return due.map((row) => ({
      id: row.id,
      chatId: linked.get(row.memberId)!.chatId,
      rendered: channel.renderNotice(
        replyNotice({
          platform: row.platform,
          author: row.author,
          text: row.text,
          replyUrl: row.replyUrl,
          postUrl: row.postUrl,
          leadUrl: this.cards.webUrl(bot.workspaceId, row.leadId),
        }),
      ),
    }));
  }

  /** Writes what a send did, in its own transaction. */
  private async record<R>(channel: MemberLinkChannel, task: Task<R>, delivery: Delivery): Promise<void> {
    const tx = this.tenant.tx;
    switch (delivery.kind) {
      case 'sent':
        await tx.update(replyNotifications).set({ sentAt: sql`now()`, attempts: 0, retryAt: null }).where(eq(replyNotifications.id, task.id));
        return;
      case 'blocked':
        // The notices wait for the chat to be reachable again (a `/start`, or the DMs reopened).
        await this.links.setBlocked(channel, task.chatId, true);
        return;
      case 'gone':
        // A new message has nothing to be gone from; nothing is left to send for this row.
        await tx.delete(replyNotifications).where(eq(replyNotifications.id, task.id));
        return;
      case 'failed':
        await tx
          .update(replyNotifications)
          .set({
            attempts: sql`${replyNotifications.attempts} + 1`,
            retryAt: sql`now() + least(interval '1 minute' * power(2, ${replyNotifications.attempts}), interval '1 hour')`,
            failedAt: delivery.badRequest ? sql`case when ${replyNotifications.attempts} + 1 >= ${MAX_BAD_REQUESTS} then now() end` : null,
          })
          .where(eq(replyNotifications.id, task.id));
    }
  }
}
