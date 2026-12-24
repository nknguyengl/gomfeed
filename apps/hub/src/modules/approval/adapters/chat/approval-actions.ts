import { Inject, Injectable } from '@nestjs/common';
import { DecideInput, DraftEditInput } from '@gomfeed/contracts';
import type { TenantDb } from '../../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../../platform/logger.ts';
import { AuditedDenial, recordDenial, type DenialAudit } from '../../../../platform/nest/audited-denial.ts';
import { TENANT_DB } from '../../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { LOGGER } from '../../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../../platform/rate-limiter.ts';
import { MemberLinks, normalizeLinkCode } from '../../../identity/index.ts';
import { LeadApproval } from '../../app/lead-approval.ts';
import { decodeScoped, type CallbackPayload } from './callback-codec.ts';
import { CardOutbox, type RecipientView } from './card-outbox.ts';
import { approvableFromChat, type CardLead } from './card-model.ts';
import { BotUnauthorized, type ChatBot, type ChatChannel } from './chat-transport.ts';
import { FailureWindow } from './failure-window.ts';

/** What the bots of every chat app answer with, whatever the app. */
export const ACTION_MESSAGES = {
  tooManyAttempts: 'Too many attempts, try later.',
  invalidCode: 'This code is invalid or has expired.',
  unlinked: 'This chat is no longer linked.',
  notLinked: 'This chat is not linked to a member.',
  slowDown: 'Slow down.',
  invalidButton: 'This button is not valid (the card may have expired); open the web app.',
  role: 'Your role cannot do this.',
  forbidden: 'You may not post with this account.',
  outOfDate: 'This card is out of date; it has been refreshed.',
  approveOnWeb: 'AI edited this draft and it is too long to show here in full; open it on the web to approve.',
  approved: 'Approved',
  skipped: 'Skipped',
  editPromptSent: 'Reply to the message below with the new draft.',
  draftUpdated: 'Draft updated.',
  editConflict: 'The lead changed meanwhile; press Edit again.',
  promptExpired: 'This edit prompt expired; press Edit on the card again.',
  failed: 'Something went wrong.',
} as const;

/** Answers to the errors `decide()` and `editDraft()` refuse with; the rest is a generic failure. */
const ERROR_ANSWERS: Partial<Record<string, string>> = {
  CONFLICT: ACTION_MESSAGES.outOfDate,
  WRITES_OFF: 'Posting is turned off on the agent of this account.',
  BUDGET_EXHAUSTED: 'This account has no free posting slot right now.',
  DUPLICATE: 'Anti-spam: this post or author already got a comment.',
  CHECKPOINT: 'The account needs a checkpoint fixed first.',
  AGENT_OFFLINE: 'No agent is online for this account.',
  FORBIDDEN: ACTION_MESSAGES.forbidden,
};

/** The answer to a button press, and what the bot does once the chat app has it. */
export interface PressResult<R> {
  /** Empty: a silent acknowledgement. */
  text: string;
  alert: boolean;
  /** Ask for a card sync soon. */
  sync?: boolean;
  /** Show this in place of the pressed card (account choice, back). */
  card?: R;
  /** Ask the member for a new draft of this lead version. */
  edit?: { lead: CardLead; memberId: string };
}

/** The edit a reply or a form answers: which lead version, for which member (null: any linked member). */
export interface DraftTarget {
  leadId: string;
  version: number;
  memberId: string | null;
  /** In the edit's transaction once the draft is saved (forgets a prompt). */
  done?: () => Promise<void>;
}

/**
 * What every chat bot does with a member's commands and button presses, whatever the app: link
 * codes with their limits, unlinking, decisions and draft edits through `LeadApproval`, with the
 * refusals in the audit log. Every database step is a short tenant transaction; the bot talks to
 * its app outside of one.
 */
@Injectable()
export class ApprovalActions {
  /**
   * Wrong link codes (well formed but not redeemable): 5 per 10 minutes per chat; the bot-wide
   * 200 per minute only stops a flood from many chats, so strangers cannot lock everyone out.
   */
  private readonly chatFailures = new FailureWindow(5, 10 * 60_000);
  private readonly botFailures = new FailureWindow(200, 60_000);
  /** Button presses: 30 per minute per chat. */
  private readonly clicks = new RateLimiter(30);
  /** Audit entries of refused codes and buttons: 1 per minute per chat, so a flood cannot fill the log. */
  private readonly audits = new RateLimiter(1);

  constructor(
    private readonly cards: CardOutbox,
    private readonly links: MemberLinks,
    private readonly approval: LeadApproval,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Takes one audit slot of the chat (1 per minute), for refusals strangers can repeat at will. */
  auditSlot(chat: ChatChannel<ChatBot, unknown>, workspaceId: string, key: string): boolean {
    return this.audits.take(`${chat.channel}:${workspaceId}:${key}`);
  }

  /** A message from a chat that had become unreachable: the user can be messaged again. True when it was. */
  async unblock(chat: ChatChannel<ChatBot, unknown>, workspaceId: string, chatId: string): Promise<boolean> {
    return this.cards.inTenant(workspaceId, async () => {
      const link = await this.links.byChat(chat.channel, chatId);
      if (!link?.blocked) return false;
      await this.links.setBlocked(chat.channel, chatId, false);
      return true;
    });
  }

  /** A link code sent from a chat; `display` is how the web app shows the chat. */
  async link(
    chat: ChatChannel<ChatBot, unknown>,
    workspaceId: string,
    chatId: string,
    raw: string,
    display: string | null,
  ): Promise<{ text: string; linked: boolean; workspace?: string; member?: string }> {
    const chatKey = `${chat.channel}:${workspaceId}:${chatId}`;
    const botKey = `${chat.channel}:${workspaceId}`;
    if (this.chatFailures.exhausted(chatKey) || this.botFailures.exhausted(botKey)) return { text: ACTION_MESSAGES.tooManyAttempts, linked: false };
    const code = normalizeLinkCode(raw);
    const linked = code
      ? await this.cards.inTenant(workspaceId, async () => {
          const link = await this.links.redeem(chat.channel, chatId, display, code);
          return link ? { name: link.name, workspace: await this.links.workspaceName() } : null;
        })
      : null;
    if (!linked) {
      // A malformed code cannot guess a real one: only well-formed codes count as attempts.
      if (code) {
        this.chatFailures.record(chatKey);
        this.botFailures.record(botKey);
      }
      if (this.auditSlot(chat, workspaceId, `${chatId}:link`)) {
        await recordDenial(this.tenantDb, this.logger, workspaceId, {
          actor: systemActor(chat),
          action: 'member.link_failed',
          target: null,
          metadata: { channel: chat.channel, chatId },
        });
      }
      return { text: ACTION_MESSAGES.invalidCode, linked: false };
    }
    return {
      text: `Linked to ${linked.workspace} as ${linked.name}. New leads to approve will show up here.`,
      linked: true,
      workspace: linked.workspace,
      member: linked.name,
    };
  }

  /** Removes the link of a chat; its cards lose their buttons on the next sync. */
  async unlink(chat: ChatChannel<ChatBot, unknown>, workspaceId: string, chatId: string): Promise<{ text: string; removed: boolean }> {
    const removed = await this.cards.inTenant(workspaceId, async () => {
      const link = await this.links.byChat(chat.channel, chatId);
      return link ? this.links.unlink(link.memberId, chat.channel, link.userId, chat.channel) : false;
    });
    return { text: removed ? ACTION_MESSAGES.unlinked : ACTION_MESSAGES.notLinked, removed };
  }

  /**
   * A button press from a chat: at most 30 a minute per chat, a signature bound to the chat and the
   * bot, then the decision. Refusals are audited once the click's transaction is gone.
   */
  async press<B extends ChatBot, R>(chat: ChatChannel<B, R>, bot: B, chatId: string, data: string | undefined): Promise<PressResult<R>> {
    const checked = this.verify(chat, bot, chatId, data);
    if ('refused' in checked) {
      if (checked.badSignature) await this.auditBadSignature(chat, bot.workspaceId, chatId);
      return checked.refused;
    }
    return this.act(chat, bot, chatId, checked.payload);
  }

  /**
   * The first half of a press, without the database: the chat's rate limit, then the signature.
   * A bad signature is logged here; `auditBadSignature` records it (once the app has its answer).
   */
  verify<B extends ChatBot>(
    chat: ChatChannel<B, unknown>,
    bot: B,
    chatId: string,
    data: string | undefined,
  ): { payload: CallbackPayload } | { refused: PressResult<never>; badSignature: boolean } {
    if (!this.clicks.take(`${chat.channel}:${bot.workspaceId}:${chatId}`)) return { refused: { text: ACTION_MESSAGES.slowDown, alert: false }, badSignature: false };
    const payload = data ? decodeScoped(this.cards.key(chat, bot.workspaceId), data, { chatId, botId: bot.botId, ids: chat.ids }) : null;
    if (payload) return { payload };
    this.logger.warn({ workspaceId: bot.workspaceId, chatId }, `${chat.channel} button with a bad signature`);
    return { refused: { text: ACTION_MESSAGES.invalidButton, alert: true }, badSignature: true };
  }

  /** Audits a button with a bad signature, at most once a minute per chat. */
  async auditBadSignature(chat: ChatChannel<ChatBot, unknown>, workspaceId: string, chatId: string): Promise<void> {
    if (!this.auditSlot(chat, workspaceId, `${chatId}:button`)) return;
    await recordDenial(this.tenantDb, this.logger, workspaceId, {
      actor: systemActor(chat),
      action: 'lead.decide_denied',
      target: null,
      metadata: { reason: 'signature', channel: chat.channel, chatId },
    });
  }

  /**
   * The second half of a press: the link, the role and the decision, in one tenant transaction.
   * `statementTimeoutMs` bounds its statements (a person waits on the answer). Refusals are
   * audited once the transaction is gone.
   */
  async act<B extends ChatBot, R>(chat: ChatChannel<B, R>, bot: B, chatId: string, payload: CallbackPayload, statementTimeoutMs?: number): Promise<PressResult<R>> {
    const { denial, ...result } = await this.click(chat, bot, chatId, payload, statementTimeoutMs);
    if (denial) await recordDenial(this.tenantDb, this.logger, bot.workspaceId, denial);
    return result;
  }

  /** The click's checks and decision, in one tenant transaction (rolled back on any refusal). */
  private async click<B extends ChatBot, R>(
    chat: ChatChannel<B, R>,
    bot: B,
    chatId: string,
    payload: CallbackPayload,
    statementTimeoutMs?: number,
  ): Promise<PressResult<R> & { denial?: DenialAudit }> {
    const edit = payload.action === 'edit';
    const action = edit ? 'lead.draft_edit_denied' : 'lead.decide_denied';
    try {
      return await this.cards.inTenant(bot.workspaceId, async (): Promise<PressResult<R> & { denial?: DenialAudit }> => {
        const link = await this.links.byChat(chat.channel, chatId);
        if (!link) return { text: ACTION_MESSAGES.notLinked, alert: true, denial: denied(chat, action, payload.leadId, chatId, { reason: 'unlinked' }) };
        const view = await this.cards.view(chat.channel, link);
        const permission = edit ? 'draft:edit' : 'draft:approve';
        if (!(edit ? view.canEdit : view.canApprove)) {
          return { text: ACTION_MESSAGES.role, alert: true, denial: roleDenial(chat, action, permission, payload.leadId, view) };
        }
        switch (payload.action) {
          case 'approve':
          case 'skip': {
            const input = DecideInput.safeParse(
              payload.action === 'approve' ? { action: 'approve', version: payload.version, accountId: payload.accountId } : { action: 'skip', version: payload.version },
            );
            if (!input.success) return { text: ACTION_MESSAGES.invalidButton, alert: true };
            if (payload.action === 'approve') {
              // Buttons outlive their card's text: the hub decides again whether the member saw all of the draft.
              const lead = (await this.cards.cardLeads([payload.leadId])).get(payload.leadId);
              if (lead && lead.version === payload.version && !approvableFromChat(lead)) return { text: ACTION_MESSAGES.approveOnWeb, alert: true, sync: true };
            }
            await this.approval.decide(view.actor, payload.leadId, input.data);
            return { text: payload.action === 'approve' ? ACTION_MESSAGES.approved : ACTION_MESSAGES.skipped, alert: false, sync: true };
          }
          case 'edit':
          case 'accounts':
          case 'back': {
            const lead = (await this.cards.cardLeads([payload.leadId])).get(payload.leadId);
            if (!lead || lead.version !== payload.version) return { text: ACTION_MESSAGES.outOfDate, alert: true, sync: true };
            if (payload.action === 'edit') return { text: ACTION_MESSAGES.editPromptSent, alert: false, edit: { lead, memberId: link.memberId } };
            const card = this.cards.render(chat, bot, lead, view, await this.cards.autoAccounts(), payload.action === 'accounts' ? 'accounts' : 'card');
            return { text: '', alert: false, card };
          }
        }
      }, statementTimeoutMs);
    } catch (err) {
      const refusal = this.refusal(chat, bot.workspaceId, err);
      return { text: refusal.text, alert: true, denial: refusal.denial, sync: refusal.code === 'CONFLICT' };
    }
  }

  /**
   * A new draft from a chat. `target` runs in the edit's transaction and finds the lead version
   * the member edits (null: the prompt is gone). True in `updated` once the draft is saved.
   */
  async editDraft(
    chat: ChatChannel<ChatBot, unknown>,
    workspaceId: string,
    chatId: string,
    text: string,
    target: () => Promise<DraftTarget | null>,
  ): Promise<{ text: string; updated: boolean }> {
    let denial: DenialAudit | undefined;
    let answer: string;
    try {
      answer = await this.cards.inTenant(workspaceId, async () => {
        const prompt = await target();
        if (!prompt) return ACTION_MESSAGES.promptExpired;
        const link = await this.links.byChat(chat.channel, chatId);
        if (!link || (prompt.memberId !== null && link.memberId !== prompt.memberId)) {
          denial = denied(chat, 'lead.draft_edit_denied', prompt.leadId, chatId, { reason: 'unlinked' });
          return ACTION_MESSAGES.notLinked;
        }
        const view = await this.cards.view(chat.channel, link);
        if (!view.canEdit) {
          denial = roleDenial(chat, 'lead.draft_edit_denied', 'draft:edit', prompt.leadId, view);
          return ACTION_MESSAGES.role;
        }
        const input = DraftEditInput.safeParse({ version: prompt.version, text });
        if (!input.success) return input.error.issues[0]?.message ?? 'This draft is not valid.';
        await this.approval.editDraft(view.actor, prompt.leadId, input.data);
        await prompt.done?.();
        return ACTION_MESSAGES.draftUpdated;
      });
    } catch (err) {
      const refusal = this.refusal(chat, workspaceId, err);
      denial = refusal.denial;
      answer = refusal.code === 'CONFLICT' ? ACTION_MESSAGES.editConflict : refusal.text;
    }
    if (denial) await recordDenial(this.tenantDb, this.logger, workspaceId, denial);
    return { text: answer, updated: answer === ACTION_MESSAGES.draftUpdated };
  }

  /** What a refused or failed decision tells the member; a rejected token goes on up. */
  private refusal(chat: ChatChannel<ChatBot, unknown>, workspaceId: string, err: unknown): { text: string; code?: string; denial?: DenialAudit } {
    if (err instanceof BotUnauthorized) throw err;
    if (err instanceof AuditedDenial) return { text: ACTION_MESSAGES.forbidden, code: 'FORBIDDEN', denial: err.audit };
    if (err instanceof HubHttpError) {
      const known = ERROR_ANSWERS[err.code];
      if (known) return { text: known, code: err.code };
      if (err.code === 'BAD_INPUT' && err.getStatus() === 400) return { text: err.message, code: err.code };
    }
    this.logger.error({ workspaceId, error: chat.errorText(err) }, `${chat.channel} action failed`);
    return { text: ACTION_MESSAGES.failed };
  }
}

const systemActor = (chat: ChatChannel<ChatBot, unknown>) => ({ type: 'system', id: chat.channel }) as const;

function denied(chat: ChatChannel<ChatBot, unknown>, action: string, leadId: string, chatId: string, metadata: Record<string, unknown>): DenialAudit {
  return { actor: systemActor(chat), action, target: leadId, metadata: { ...metadata, channel: chat.channel, chatId } };
}

function roleDenial(chat: ChatChannel<ChatBot, unknown>, action: string, permission: string, leadId: string, view: RecipientView): DenialAudit {
  return {
    actor: { type: 'user', id: view.link.userId },
    action,
    target: leadId,
    metadata: { reason: 'role', permission, role: view.link.role, memberId: view.link.memberId, channel: chat.channel },
  };
}
