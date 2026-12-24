import { Inject, Injectable } from '@nestjs/common';
import type { MemberLinkChannel, PostAccount } from '@gomfeed/contracts';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import type { TenantDb } from '../../../../platform/db/with-tenant.ts';
import { TENANT_DB } from '../../../../platform/nest/db-tokens.ts';
import { TenantTx } from '../../../../platform/nest/tenant-transaction.ts';
import { signal } from '../../../../platform/signals.ts';
import { HUB_CONFIG, PERMISSION_CHECKER, type PermissionChecker } from '../../../../platform/nest/tokens.ts';
import { SocialAccounts } from '../../../accounts/index.ts';
import { items } from '../../../collect/system.ts';
import { MemberLinks, type LinkedMember } from '../../../identity/index.ts';
import { leads } from '../../../leads/index.ts';
import { outreachAutoAccounts } from '../../../outreach/index.ts';
import type { ApprovalActor } from '../../app/lead-approval.ts';
import { approvalCards } from '../../schema.ts';
import { encodeScoped, scopedKey, type SignButton } from './callback-codec.ts';
import { defaultAccount, planAccountChoice, planCard, planRevoked, type CardLead, type CardRecipient } from './card-model.ts';
import type { ChatBot, ChatChannel, Delivery, SyncControl } from './chat-transport.ts';

/** New cards per chat and sync at most, and per chat and hour. */
export const CARDS_PER_SYNC = 10;
export const CARDS_PER_HOUR = 20;
/** Cards sent or refreshed per sync at most; the next sync picks up the rest. */
const TASKS_PER_SYNC = 100;
/** A reserved card whose send did not finish (process gone mid-send) is sent again after this. */
const UNSENT_RETRY = sql`now() - interval '2 minutes'`;
/**
 * Lead statuses nothing more happens to on a card (a posted lead only moves on to verified). Once
 * a card shows one, its row goes, but not before it left the hourly count of the chat.
 */
const SETTLED: readonly string[] = ['posted', 'verified', 'skipped', 'stale'];
/**
 * A failed send or edit waits 2^(attempts - 1) minutes, an hour at most, before it is tried again
 * (a success resets the count). A bad request (an unknown chat, text the app cannot parse) at this
 * many failures gives the card up; other failures (network, the app down) keep being retried.
 */
const MAX_BAD_REQUESTS = 5;
/** An edit prompt nobody answered is forgotten after this. */
const PROMPT_TTL = sql`now() - interval '30 minutes'`;

/** A linked member as the bot sees them now: their role's permissions and the accounts they may post with. */
export interface RecipientView {
  link: LinkedMember;
  actor: ApprovalActor;
  canApprove: boolean;
  canEdit: boolean;
  /** Every platform; a card keeps those of its lead. */
  accounts: PostAccount[];
}

interface DueCard {
  id: string;
  leadId: string;
  chatId: string;
  memberId: string;
  messageId: string | null;
  revoked: boolean;
}

interface Task<R> {
  card: DueCard;
  /** What the card shows now, and the lead version it shows. */
  rendered: R;
  version: number;
  /** Revoked: the row goes once the message lost its buttons. */
  revoked: boolean;
}

/**
 * Approval cards of every chat app. A sync plans in one short tenant transaction (who gets which
 * new card, which cards show an old version or must lose their buttons), sends outside any
 * transaction, then writes each result in a short transaction of its own (compare-and-set on the
 * version, so a card never goes back). Network calls never happen with a transaction open.
 */
@Injectable()
export class CardOutbox {
  private readonly kek: Buffer;
  private readonly webOrigin: string;
  private readonly keys = new Map<string, Buffer>();

  constructor(
    private readonly tenant: TenantTx,
    private readonly links: MemberLinks,
    private readonly accounts: SocialAccounts,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
  ) {
    this.kek = config.HUB_KEK;
    this.webOrigin = new URL(config.BETTER_AUTH_URL).origin;
  }

  /**
   * A tenant transaction of `workspaceId` with the request-style frame set (for module services).
   * `statementTimeoutMs` bounds every statement of it (lock waits included), for a person waiting.
   */
  inTenant<T>(workspaceId: string, fn: () => Promise<T>, statementTimeoutMs?: number): Promise<T> {
    return this.tenantDb.withTenant(workspaceId, async (tx) => {
      if (statementTimeoutMs !== undefined) await tx.execute(sql`select set_config('statement_timeout', ${`${Math.trunc(statementTimeoutMs)}ms`}, true)`);
      return this.tenant.run(workspaceId, tx, fn);
    });
  }

  /** The workspace's button key of the chat app. */
  key(channel: ChatChannel<ChatBot, unknown>, workspaceId: string): Buffer {
    const id = `${channel.keyInfo}:${workspaceId}`;
    let key = this.keys.get(id);
    if (!key) {
      key = scopedKey(this.kek, workspaceId, channel.keyInfo);
      this.keys.set(id, key);
    }
    return key;
  }

  /** Signs buttons for one chat of the bot. */
  signer<B extends ChatBot>(channel: ChatChannel<B, unknown>, bot: B, chatId: string): SignButton {
    const key = this.key(channel, bot.workspaceId);
    return (payload) => encodeScoped(key, payload, { chatId, botId: bot.botId, ids: channel.ids });
  }

  /** In a tenant transaction: what the linked member may do, from their current role. */
  async view(channel: MemberLinkChannel, link: LinkedMember): Promise<RecipientView> {
    return this.withAccounts(this.roleView(channel, link));
  }

  /** The view with the accounts the member may post with (none without the right to approve). */
  private async withAccounts(view: RecipientView): Promise<RecipientView> {
    return view.canApprove ? { ...view, accounts: await this.accounts.postAccounts(view.actor) } : view;
  }

  /** What the member's role allows, without their accounts. */
  private roleView(channel: MemberLinkChannel, link: LinkedMember): RecipientView {
    const can = (permission: string) => this.can(link.role, permission);
    const actor: ApprovalActor = {
      memberId: link.memberId,
      userId: link.userId,
      mayTakeOver: can('lead:configure'),
      admin: can('socialAccount:manage'),
      channel,
    };
    const canApprove = can('draft:approve');
    return { link, actor, canApprove, canEdit: can('draft:edit'), accounts: [] };
  }

  /** In a tenant transaction: the auto-post account of each platform. */
  async autoAccounts(): Promise<Map<string, string>> {
    const rows = await this.tenant.tx.select({ platform: outreachAutoAccounts.platform, accountId: outreachAutoAccounts.accountId }).from(outreachAutoAccounts);
    return new Map(rows.map((row) => [row.platform, row.accountId]));
  }

  /** In a tenant transaction: the leads as cards show them. */
  async cardLeads(ids: readonly string[]): Promise<Map<string, CardLead>> {
    if (ids.length === 0) return new Map();
    const rows = await this.tenant.tx
      .select({
        id: leads.id,
        version: leads.version,
        status: leads.status,
        score: leads.score,
        draftText: leads.draftText,
        draftNeedsReview: leads.draftNeedsReview,
        assigneeMemberId: leads.assigneeMemberId,
        channel: items.channel,
        author: items.author,
        postText: items.text,
        postUrl: items.url,
      })
      .from(leads)
      .innerJoin(items, and(eq(items.workspaceId, leads.workspaceId), eq(items.id, leads.itemId)))
      .where(inArray(leads.id, [...new Set(ids)]));
    const names = await this.links.memberNames(rows.flatMap((row) => (row.assigneeMemberId ? [row.assigneeMemberId] : [])));
    return new Map(
      rows.map((row) => [row.id, { ...row, assigneeName: row.assigneeMemberId ? (names.get(row.assigneeMemberId) ?? 'another member') : null }]),
    );
  }

  /** The card of `lead` for the recipient's chat; `accounts`: the account list opened by "Other account…". */
  render<B extends ChatBot, R>(
    channel: ChatChannel<B, R>,
    bot: B,
    lead: CardLead,
    view: RecipientView,
    auto: ReadonlyMap<string, string>,
    mode: 'card' | 'accounts' = 'card',
  ): R {
    const accounts = view.accounts.filter((account) => account.platform === lead.channel);
    const recipient: CardRecipient = {
      memberId: view.link.memberId,
      canApprove: view.canApprove,
      canEdit: view.canEdit,
      mayTakeOver: view.actor.mayTakeOver,
      accounts,
      defaultAccount: defaultAccount(accounts, auto.get(lead.channel) ?? null),
    };
    const webUrl = this.webUrl(bot.workspaceId, lead.id);
    const plan = mode === 'accounts' ? planAccountChoice(lead, recipient, webUrl) : planCard(lead, recipient, webUrl);
    return channel.render(plan, this.signer(channel, bot, view.link.chatId));
  }

  webUrl(workspaceId: string, leadId: string): string {
    return `${this.webOrigin}/w/${workspaceId}/leads/${leadId}`;
  }

  /**
   * Sends the new cards and refreshes the changed ones of the workspace. Throws `BotUnauthorized`
   * when the app rejects the token; any other failure of one card puts it off (see `MAX_BAD_REQUESTS`).
   * Stopping lets the card in flight finish and record its result; an abort drops it (a card sent
   * but not recorded is sent again).
   */
  async sync<B extends ChatBot, R>(channel: ChatChannel<B, R>, bot: B, control: SyncControl): Promise<void> {
    if (control.stopping) return;
    const tasks = await this.inTenant(bot.workspaceId, () => this.plan(channel, bot));
    const blocked = new Set<string>();
    for (const task of tasks) {
      if (control.stopping) return;
      if (blocked.has(task.card.chatId)) continue;
      // A revoked card never sent has nothing to take buttons from.
      const delivery: Delivery =
        task.revoked && task.card.messageId === null
          ? { kind: 'gone' }
          : task.card.messageId === null
            ? await channel.transport.send(bot, task.card.chatId, task.rendered, control.signal)
            : await channel.transport.edit(bot, task.card.chatId, task.card.messageId, task.rendered, control.signal);
      if (control.signal.aborted && delivery.kind !== 'sent') return;
      if (delivery.kind === 'blocked') blocked.add(task.card.chatId);
      await this.inTenant(bot.workspaceId, () =>
        delivery.kind === 'failed' ? this.putOff(task, delivery.badRequest) : this.record(channel.channel, task, delivery),
      );
    }
  }

  /** Who gets which card now; reserves the new ones (rows without a message yet). */
  private async plan<B extends ChatBot, R>(channel: ChatChannel<B, R>, bot: B): Promise<Task<R>[]> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const name = channel.channel;
    await tx.delete(approvalCards).where(and(eq(approvalCards.kind, 'edit_prompt'), lt(approvalCards.createdAt, PROMPT_TTL)));
    // Cards nothing will change again: settled ones showing their final state, and given-up ones
    // of a settled lead or a revoked card (a given-up card of an open lead stays, so it is not
    // reserved again).
    const settled = sql`l.status in (${sql.join(
      SETTLED.map((status) => sql`${status}`),
      sql`, `,
    )})`;
    await tx.execute(sql`
      delete from approval_cards c using leads l
      where c.workspace_id = ${workspaceId} and c.channel = ${name} and c.kind = 'card' and c.created_at < now() - interval '1 hour'
        and l.workspace_id = c.workspace_id and l.id = c.lead_id
        and (
          (c.message_id is not null and c.revoked_at is null and c.failed_at is null and ${settled} and c.rendered_version >= l.version)
          or (c.failed_at is not null and (${settled} or c.revoked_at is not null))
        )`);
    const allLinks = await this.links.allLinks(name);
    const byChat = new Map(allLinks.map((link) => [link.chatId, link]));
    const views = new Map<string, RecipientView>();
    for (const link of allLinks) if (!link.blocked) views.set(link.chatId, this.roleView(name, link));

    const reserved: string[] = [];
    for (const view of views.values()) {
      if (view.canApprove) reserved.push(...(await this.reserve(name, view.link)));
    }

    // Three kinds of due card, oldest first. Cards of a blocked chat wait (as they are) until the
    // user can be messaged again, and a card put off or given up is not due: neither can fill a sync.
    // The revoked and unsent kinds are found through `approval_cards_open_idx`; the out-of-date
    // kind compares with the lead, so it reads the workspace's remaining cards (kept few by the
    // cleanup above).
    const blockedChats = allLinks.filter((link) => link.blocked).map((link) => sql`${link.chatId}`);
    const notBlocked = blockedChats.length > 0 ? sql`and c.chat_id not in (${sql.join(blockedChats, sql`, `)})` : sql``;
    const reservedIds = reserved.length > 0 ? sql`(${sql.join(reserved.map((id) => sql`${id}::uuid`), sql`, `)})` : null;
    const unsent = reservedIds ? sql`(c.updated_at < ${UNSENT_RETRY} or c.id in ${reservedIds})` : sql`c.updated_at < ${UNSENT_RETRY}`;
    // The cards reserved now go first, so old due cards never hold back new ones. Each branch puts
    // them first too: cut from its limit, a reserved card would only be due again after UNSENT_RETRY.
    const first = (id: SQL) => (reservedIds ? sql`(${id} in ${reservedIds}) desc, ` : sql``);
    const branch = (where: SQL, join: SQL = sql``) => sql`(
      select c.id, c.lead_id, c.chat_id, c.member_id, c.message_id, c.revoked_at is not null as revoked, c.created_at
      from approval_cards c ${join}
      where c.workspace_id = ${workspaceId} and c.channel = ${name} and c.kind = 'card'
        and c.failed_at is null and (c.retry_at is null or c.retry_at <= now()) ${notBlocked} and ${where}
      order by ${first(sql`c.id`)}c.created_at limit ${TASKS_PER_SYNC})`;
    const order = sql`${first(sql`id`)}created_at`;
    const { rows: due } = await tx.execute<{
      id: string;
      lead_id: string;
      chat_id: string;
      member_id: string;
      message_id: string | null;
      revoked: boolean;
    }>(sql`
      select id, lead_id, chat_id, member_id, message_id, revoked from (
        ${branch(sql`c.rendered_version < l.version`, sql`join leads l on l.workspace_id = c.workspace_id and l.id = c.lead_id`)}
        union
        ${branch(sql`c.revoked_at is not null`)}
        union
        ${branch(sql`c.message_id is null and ${unsent}`)}
      ) due
      order by ${order}
      limit ${TASKS_PER_SYNC}`);
    if (due.length === 0) return [];

    const cardLeads = await this.cardLeads(due.map((card) => card.lead_id));
    const auto = await this.autoAccounts();
    // Accounts are read only for the chats that get a card now, once each.
    const withAccounts = new Map<string, RecipientView>();
    const tasks: Task<R>[] = [];
    for (const row of due) {
      const lead = cardLeads.get(row.lead_id);
      if (!lead) continue;
      const link = byChat.get(row.chat_id);
      const role = views.get(row.chat_id);
      const revoked = row.revoked || !link || !role || link.memberId !== row.member_id;
      const card: DueCard = { id: row.id, leadId: row.lead_id, chatId: row.chat_id, memberId: row.member_id, messageId: row.message_id, revoked };
      let rendered: R;
      if (revoked || !role) rendered = channel.render(planRevoked(lead, this.webUrl(bot.workspaceId, lead.id)), () => '');
      else {
        let view = withAccounts.get(row.chat_id);
        if (!view) {
          view = await this.withAccounts(role);
          withAccounts.set(row.chat_id, view);
        }
        rendered = this.render(channel, bot, lead, view, auto);
      }
      tasks.push({ card, rendered, version: lead.version, revoked });
    }
    return tasks;
  }

  /** New cards for the member's chat: drafted since the link, nobody else holds them, within the limits. */
  private async reserve(channel: MemberLinkChannel, link: LinkedMember): Promise<string[]> {
    const tx = this.tenant.tx;
    const [sentLastHour] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(approvalCards)
      .where(
        and(
          eq(approvalCards.channel, channel),
          eq(approvalCards.chatId, link.chatId),
          eq(approvalCards.kind, 'card'),
          gt(approvalCards.createdAt, sql`now() - interval '1 hour'`),
        ),
      );
    const room = Math.min(CARDS_PER_SYNC, CARDS_PER_HOUR - (sentLastHour?.count ?? 0));
    if (room <= 0) return [];
    const fresh = await tx
      .select({ id: leads.id, version: leads.version })
      .from(leads)
      .where(
        and(
          inArray(leads.status, ['drafted', 'pending_approval']),
          isNotNull(leads.draftText),
          gt(leads.draftedAt, link.linkedAt),
          or(isNull(leads.assigneeMemberId), eq(leads.assigneeMemberId, link.memberId)),
          sql`not exists (select 1 from ${approvalCards} where ${approvalCards.leadId} = ${leads.id} and ${approvalCards.channel} = ${channel} and ${approvalCards.chatId} = ${link.chatId} and ${approvalCards.kind} = 'card')`,
        ),
      )
      .orderBy(sql`${leads.score} desc nulls last`, asc(leads.draftedAt), asc(leads.id))
      .limit(room);
    if (fresh.length === 0) return [];
    const rows = await tx
      .insert(approvalCards)
      .values(
        fresh.map((lead) => ({
          workspaceId: this.tenant.workspaceId,
          leadId: lead.id,
          channel,
          chatId: link.chatId,
          memberId: link.memberId,
          kind: 'card',
          renderedVersion: lead.version,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: approvalCards.id });
    return rows.map((row) => row.id);
  }

  /** A failed send or edit: tried again later, or given up after `MAX_BAD_REQUESTS` bad requests. */
  private async putOff<R>(task: Task<R>, badRequest: boolean): Promise<void> {
    await this.tenant.tx
      .update(approvalCards)
      .set({
        attempts: sql`${approvalCards.attempts} + 1`,
        retryAt: sql`now() + least(interval '1 minute' * power(2, ${approvalCards.attempts}), interval '1 hour')`,
        failedAt: badRequest ? sql`case when ${approvalCards.attempts} + 1 >= ${MAX_BAD_REQUESTS} then now() end` : null,
      })
      .where(eq(approvalCards.id, task.card.id));
  }

  /** Writes what a send did, in its own transaction. */
  private async record<R>(channel: MemberLinkChannel, task: Task<R>, delivery: Exclude<Delivery, { kind: 'failed' }>): Promise<void> {
    const tx = this.tenant.tx;
    if (delivery.kind === 'blocked') {
      await this.links.setBlocked(channel, task.card.chatId, true);
      // Cards never sent are forgotten: they are picked again (within the limits) once the user
      // can be messaged again, instead of waiting out the retry delay of unsent cards.
      await tx
        .delete(approvalCards)
        .where(and(eq(approvalCards.channel, channel), eq(approvalCards.chatId, task.card.chatId), eq(approvalCards.kind, 'card'), isNull(approvalCards.messageId)));
      return;
    }
    if (delivery.kind === 'gone' || task.revoked) {
      await tx.delete(approvalCards).where(eq(approvalCards.id, task.card.id));
      return;
    }
    // Compare-and-set: a card never goes back to an older version than it shows.
    const saved = await tx
      .update(approvalCards)
      .set({ messageId: delivery.messageId, renderedVersion: task.version, attempts: 0, retryAt: null, updatedAt: sql`now()` })
      .where(and(eq(approvalCards.id, task.card.id), sql`${approvalCards.renderedVersion} <= ${task.version}`))
      .returning({ id: approvalCards.id });
    // A card's first send is the lead notice; later sends only edit the message.
    if (saved.length > 0 && task.card.messageId === null) {
      await signal(tx, { kind: 'notice', workspaceId: this.tenant.workspaceId, via: channel });
    }
  }
}
