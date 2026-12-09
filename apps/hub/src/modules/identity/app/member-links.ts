import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { MemberLink, MemberLinkChannel } from '@gomfeed/contracts';
import { and, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { HUB_CONFIG } from '../../../platform/nest/tokens.ts';
import { hasPermissionName } from '../access-control.ts';
import { IDENTITY_EVENTS } from '../adapters/http/identity-tokens.ts';
import { member, memberLinkCodes, memberLinks, organization, user } from '../schema.ts';
import type { IdentityEvents } from './identity-events.ts';
import { generateLinkCode, hashLinkCode, LINK_CODE_TTL_MS, linkCodeKey } from './link-codes.ts';

/**
 * What a bot channel tells the link pages: its bot in the current workspace, null when there is
 * none. `unavailable`: why the bot cannot link anyone now (it is configured but not running).
 */
export type LinkChannelInfo = () => Promise<{ botUsername: string; deepLink: (code: string) => string | null; unavailable?: string; guildName?: string | null } | null>;

/** A linked chat and the member behind it, as they are now. */
export interface LinkedMember {
  memberId: string;
  userId: string;
  name: string;
  role: string;
  chatId: string;
  display: string | null;
  linkedAt: Date;
  blocked: boolean;
}

/** A link that went away (unlinked, replaced, its member left); runs in the transaction removing it. */
export type UnlinkedHandler = (tx: Tx, link: { workspaceId: string; channel: MemberLinkChannel; memberId: string; chatId: string }) => Promise<void>;

/** The permission a member needs to link a chat: the chats are for approving leads. */
const LINK_PERMISSION = 'draft:approve';

/**
 * Members' chats on bot channels, in the current tenant transaction: one-time link codes issued in
 * the web app, the link the bot makes when the code comes back, and the lookups bots act on. A
 * member leaving the workspace loses their links and codes in the removal's transaction.
 */
@Injectable()
export class MemberLinks implements OnModuleInit {
  private readonly codeKey: Buffer;
  private readonly channels = new Map<MemberLinkChannel, LinkChannelInfo>();
  private readonly unlinkedHandlers: UnlinkedHandler[] = [];

  constructor(
    private readonly tenant: TenantTx,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(IDENTITY_EVENTS) private readonly identity: IdentityEvents,
  ) {
    this.codeKey = linkCodeKey(config.HUB_KEK);
  }

  onModuleInit(): void {
    this.identity.onMemberLeaving(async (tx, event) => {
      const removed = await tx
        .delete(memberLinks)
        .where(and(eq(memberLinks.workspaceId, event.workspaceId), eq(memberLinks.memberId, event.memberId)))
        .returning({ channel: memberLinks.channel, memberId: memberLinks.memberId, chatId: memberLinks.chatId });
      await tx.delete(memberLinkCodes).where(and(eq(memberLinkCodes.workspaceId, event.workspaceId), eq(memberLinkCodes.memberId, event.memberId)));
      await this.unlinked(tx, event.workspaceId, removed);
    });
  }

  /** A bot channel hears about every link that goes away, in the transaction removing it. */
  onUnlinked(handler: UnlinkedHandler): void {
    this.unlinkedHandlers.push(handler);
  }

  private async unlinked(tx: Tx, workspaceId: string, removed: readonly { channel: string; memberId: string; chatId: string }[]): Promise<void> {
    for (const link of removed) {
      for (const handler of this.unlinkedHandlers) {
        await handler(tx, { workspaceId, channel: MemberLinkChannel.parse(link.channel), memberId: link.memberId, chatId: link.chatId });
      }
    }
  }

  /** A bot channel registers how to find its bot; a channel nobody registered has none. */
  provideChannel(channel: MemberLinkChannel, info: LinkChannelInfo): void {
    this.channels.set(channel, info);
  }

  /** The bot of `channel` in the current workspace, null when none is configured. */
  async channelInfo(channel: MemberLinkChannel): Promise<Awaited<ReturnType<LinkChannelInfo>>> {
    const info = this.channels.get(channel);
    return info ? info() : null;
  }

  /** The member's own links. */
  async list(memberId: string): Promise<MemberLink[]> {
    const rows = await this.tenant.tx
      .select({ channel: memberLinks.channel, display: memberLinks.display, createdAt: memberLinks.createdAt, blockedAt: memberLinks.blockedAt })
      .from(memberLinks)
      .where(eq(memberLinks.memberId, memberId))
      .orderBy(memberLinks.channel);
    return rows.map((row) =>
      MemberLink.parse({ channel: row.channel, display: row.display, linkedAt: row.createdAt.toISOString(), blocked: row.blockedAt !== null }),
    );
  }

  /**
   * A new code for the member, replacing their unused ones of the channel. The raw code is only
   * in the return value; the table keeps its HMAC. 400 `BAD_INPUT` when the channel has no bot,
   * 409 `CONFLICT` when its bot cannot link anyone now (Telegram rejected its token).
   */
  async createCode(memberId: string, channel: MemberLinkChannel): Promise<{ code: string; expiresAt: Date; deepLink: string | null }> {
    const bot = await this.channelInfo(channel);
    if (!bot) throw new HubHttpError(400, 'BAD_INPUT', 'No bot is connected for this channel; ask an admin to connect it');
    if (bot.unavailable) throw new HubHttpError(409, 'CONFLICT', bot.unavailable);
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    await tx
      .delete(memberLinkCodes)
      .where(and(eq(memberLinkCodes.memberId, memberId), eq(memberLinkCodes.channel, channel), isNull(memberLinkCodes.usedAt)));
    const code = generateLinkCode();
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    await tx.insert(memberLinkCodes).values({
      workspaceId,
      memberId,
      channel,
      codeHash: hashLinkCode(this.codeKey, workspaceId, channel, code),
      expiresAt,
    });
    return { code, expiresAt, deepLink: bot.deepLink(code) };
  }

  /**
   * Redeems a (normalized) code sent from `chatId`: the code is used once, even by concurrent
   * attempts, and the chat becomes the member's link of the channel (replacing the member's
   * previous chat and the chat's previous member). Null for any failure: unknown, used or expired
   * code, a member who left or lost the permission to approve.
   */
  async redeem(channel: MemberLinkChannel, chatId: string, display: string | null, code: string): Promise<LinkedMember | null> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const codeHash = hashLinkCode(this.codeKey, workspaceId, channel, code);
    const [used] = await tx
      .update(memberLinkCodes)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(memberLinkCodes.codeHash, codeHash),
          eq(memberLinkCodes.channel, channel),
          isNull(memberLinkCodes.usedAt),
          gt(memberLinkCodes.expiresAt, new Date()),
        ),
      )
      .returning({ memberId: memberLinkCodes.memberId });
    if (!used) return null;
    const [who] = await tx
      .select({ userId: member.userId, role: member.role, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.id, used.memberId), eq(member.organizationId, workspaceId)));
    if (!who || !hasPermissionName(who.role, LINK_PERMISSION)) return null;
    const replaced = await tx
      .delete(memberLinks)
      .where(and(eq(memberLinks.channel, channel), or(eq(memberLinks.memberId, used.memberId), eq(memberLinks.chatId, chatId))))
      .returning({ channel: memberLinks.channel, memberId: memberLinks.memberId, chatId: memberLinks.chatId });
    await this.unlinked(tx, workspaceId, replaced);
    const [link] = await tx
      .insert(memberLinks)
      .values({ workspaceId, memberId: used.memberId, channel, chatId, display })
      .returning({ createdAt: memberLinks.createdAt });
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: who.userId },
      action: 'member.linked',
      target: used.memberId,
      metadata: { channel, display },
    });
    return {
      memberId: used.memberId,
      userId: who.userId,
      name: who.name,
      role: who.role,
      chatId,
      display,
      linkedAt: link!.createdAt,
      blocked: false,
    };
  }

  /** Removes the member's link of the channel; false when there was none. Audited as the member. */
  async unlink(memberId: string, channel: MemberLinkChannel, actorUserId: string, via: 'web' | MemberLinkChannel): Promise<boolean> {
    const tx = this.tenant.tx;
    const removed = await tx
      .delete(memberLinks)
      .where(and(eq(memberLinks.memberId, memberId), eq(memberLinks.channel, channel)))
      .returning({ channel: memberLinks.channel, memberId: memberLinks.memberId, chatId: memberLinks.chatId });
    if (removed.length === 0) return false;
    await this.unlinked(tx, this.tenant.workspaceId, removed);
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actorUserId },
      action: 'member.unlinked',
      target: memberId,
      metadata: { channel, via },
    });
    return true;
  }

  /** The member linked to `chatId`, with their current role; null when the chat is not linked. */
  async byChat(channel: MemberLinkChannel, chatId: string): Promise<LinkedMember | null> {
    const [row] = await this.linkedMembers(channel, eq(memberLinks.chatId, chatId));
    return row ?? null;
  }

  /** Every linked member of the channel who has not blocked the bot. */
  recipients(channel: MemberLinkChannel): Promise<LinkedMember[]> {
    return this.linkedMembers(channel, isNull(memberLinks.blockedAt));
  }

  /** Every linked member of the channel, blocked ones included. */
  allLinks(channel: MemberLinkChannel): Promise<LinkedMember[]> {
    return this.linkedMembers(channel, sql`true`);
  }

  private async linkedMembers(channel: MemberLinkChannel, where: SQL): Promise<LinkedMember[]> {
    const rows = await this.tenant.tx
      .select({
        memberId: memberLinks.memberId,
        userId: member.userId,
        name: user.name,
        role: member.role,
        chatId: memberLinks.chatId,
        display: memberLinks.display,
        linkedAt: memberLinks.createdAt,
        blockedAt: memberLinks.blockedAt,
      })
      .from(memberLinks)
      .innerJoin(member, eq(member.id, memberLinks.memberId))
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(memberLinks.channel, channel), where))
      .orderBy(memberLinks.createdAt);
    return rows.map(({ blockedAt, ...row }) => ({ ...row, blocked: blockedAt !== null }));
  }

  /** Display names of members of the current workspace (a card shows who holds a lead). */
  async memberNames(memberIds: readonly string[]): Promise<Map<string, string>> {
    if (memberIds.length === 0) return new Map();
    const rows = await this.tenant.tx
      .select({ id: member.id, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, this.tenant.workspaceId), inArray(member.id, [...new Set(memberIds)])));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /** Name of the current workspace (a bot says where a chat got linked). */
  async workspaceName(): Promise<string> {
    const [row] = await this.tenant.tx.select({ name: organization.name }).from(organization).where(eq(organization.id, this.tenant.workspaceId));
    return row?.name ?? 'the workspace';
  }

  /** The user blocked the bot (true) or started it again (false). */
  async setBlocked(channel: MemberLinkChannel, chatId: string, blocked: boolean): Promise<void> {
    await this.tenant.tx
      .update(memberLinks)
      .set({ blockedAt: blocked ? new Date() : null })
      .where(and(eq(memberLinks.channel, channel), eq(memberLinks.chatId, chatId)));
  }

  /** Drops every link and code of the channel in the workspace (its bot was replaced or removed). */
  async purgeChannel(channel: MemberLinkChannel): Promise<void> {
    const tx = this.tenant.tx;
    await tx.delete(memberLinks).where(eq(memberLinks.channel, channel));
    await tx.delete(memberLinkCodes).where(eq(memberLinkCodes.channel, channel));
  }
}
