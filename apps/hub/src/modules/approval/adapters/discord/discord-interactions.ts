import { Inject, Injectable } from '@nestjs/common';
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ChannelType,
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  Routes,
  TextInputStyle,
  type APIApplicationCommandInteractionDataOption,
  type APIChatInputApplicationCommandInteraction,
  type APIInteraction,
  type APIInteractionResponse,
  type APIMessageComponentInteraction,
  type APIModalSubmitInteraction,
  type RESTPostAPIApplicationGuildCommandsJSONBody,
} from 'discord-api-types/v10';
import type { Logger } from '../../../../platform/logger.ts';
import { LOGGER } from '../../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../../platform/rate-limiter.ts';
import { normalizeLinkCode } from '../../../identity/index.ts';
import { ACTION_MESSAGES, ApprovalActions, type PressResult } from '../chat/approval-actions.ts';
import type { CallbackPayload } from '../chat/callback-codec.ts';
import { ephemeral, NO_MENTIONS, type DiscordMessage } from './card-render.ts';
import { DiscordCards, type DiscordBotHandle } from './discord-cards.ts';
import { discordErrorText } from './discord-api.ts';

/** Discord fails an interaction not answered within 3 s; a slower answer is logged. */
const ACK_WARN_MS = 2_500;
/** Opening the edit form must be the first answer, so its checks get 2 s, each statement 1.5 s. */
const EDIT_BUDGET_MS = 2_000;
const EDIT_STATEMENT_MS = 1_500;
/** The longest draft a Discord form can hold; a longer one is edited on the web. */
export const MODAL_DRAFT_MAX = 4_000;
/** `custom_id` of the form's text input. */
export const DRAFT_INPUT_ID = 'draft';

export const DISCORD_MESSAGES = {
  ownServerOnly: 'This bot only works in its own server.',
  dmOnly: 'Use the buttons of the cards in your DMs with the bot.',
  unknownCommand: 'Unknown command.',
  busy: 'Busy, press Edit again.',
  draftTooLong: (url: string) => `This draft is too long to edit here; edit it on the web: ${url}`,
} as const;

/** The guild commands of every workspace bot: `/link code:<code>` and `/unlink`. */
export const GUILD_COMMANDS: RESTPostAPIApplicationGuildCommandsJSONBody[] = [
  {
    type: ApplicationCommandType.ChatInput,
    name: 'link',
    description: 'Link your Discord account to your workspace member, to get approval cards by DM',
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: 'code',
        description: 'The link code from your profile page in the web app',
        required: true,
        min_length: 8,
        max_length: 16,
      },
    ],
  },
  { type: ApplicationCommandType.ChatInput, name: 'unlink', description: 'Stop getting approval cards from this bot' },
];

/** Who sent an interaction: the user, from `member.user` in a guild and `user` in a DM. */
/** Buttons and forms work in the DM with the bot only (not in a server, not in a group DM). */
function inDm(interaction: APIInteraction): boolean {
  return interaction.guild_id === undefined && interaction.channel?.type === ChannelType.DM;
}

function userOf(interaction: APIInteraction): { id: string; display: string } | null {
  const user = interaction.member?.user ?? interaction.user;
  if (!user) return null;
  return { id: user.id, display: user.global_name ?? user.username };
}

/** The value of the form's draft input, wherever the form nests it (action row or label). */
export function draftValue(components: readonly unknown[]): string | null {
  for (const component of components) {
    if (typeof component !== 'object' || component === null) continue;
    const node = component as { custom_id?: unknown; value?: unknown; components?: unknown; component?: unknown };
    if (node.custom_id === DRAFT_INPUT_ID && typeof node.value === 'string') return node.value;
    const nested = Array.isArray(node.components) ? node.components : node.component !== undefined ? [node.component] : [];
    const found = draftValue(nested);
    if (found !== null) return found;
  }
  return null;
}

/**
 * Commands and button presses of a workspace's Discord bot. The first answer to every interaction
 * goes out before any database step (Discord gives 3 s): a deferral, or a refusal decided from the
 * signature alone. Only the edit form, which must be the first answer, waits on its checks, within
 * a 2 s budget. Results follow as ephemeral follow-ups; a card's buttons change in place.
 */
@Injectable()
export class DiscordInteractions {
  /**
   * Slash commands other than `/link` with a well-formed code (those have limits of their own):
   * at most one a minute per user, as Telegram handles chatter; the rest of a flood is told to
   * slow down without touching the database.
   */
  private readonly chatter = new RateLimiter(1);

  constructor(
    private readonly actions: ApprovalActions,
    private readonly cards: DiscordCards,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** One `INTERACTION_CREATE` of the bot's gateway; `receivedAt` is when it arrived. */
  async handle(bot: DiscordBotHandle, interaction: APIInteraction, receivedAt: number): Promise<void> {
    // Another application's interaction never reaches this bot's code (see the unique application id).
    if (interaction.application_id !== bot.applicationId) return;
    switch (interaction.type) {
      case InteractionType.ApplicationCommand:
        if (interaction.data.type === ApplicationCommandType.ChatInput) {
          await this.command(bot, interaction as APIChatInputApplicationCommandInteraction, receivedAt);
        }
        return;
      case InteractionType.MessageComponent:
        await this.button(bot, interaction, receivedAt);
        return;
      case InteractionType.ModalSubmit:
        await this.formSubmit(bot, interaction, receivedAt);
        return;
      default:
        return;
    }
  }

  private async command(bot: DiscordBotHandle, interaction: APIChatInputApplicationCommandInteraction, receivedAt: number): Promise<void> {
    const user = userOf(interaction);
    if (!user) return;
    const name = interaction.data.name;
    const ownGuild = interaction.guild_id === bot.guildId;
    const code = name === 'link' ? codeOption(interaction.data.options) : '';
    if (!(ownGuild && name === 'link' && normalizeLinkCode(code) !== null) && !this.chatter.take(`${bot.workspaceId}:${user.id}`)) {
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(ACTION_MESSAGES.slowDown) });
      return;
    }
    if (!ownGuild) {
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(DISCORD_MESSAGES.ownServerOnly) });
      return;
    }
    if (name !== 'link' && name !== 'unlink') {
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(DISCORD_MESSAGES.unknownCommand) });
      return;
    }
    const deferred = await this.respond(bot, interaction, receivedAt, {
      type: InteractionResponseType.DeferredChannelMessageWithSource,
      data: { flags: MessageFlags.Ephemeral },
    });
    if (!deferred) return;
    const chat = this.cards.discord;
    let text: string;
    if (name === 'link') {
      text = (await this.actions.link(chat, bot.workspaceId, user.id, code, user.display)).text;
    } else {
      text = (await this.actions.unlink(chat, bot.workspaceId, user.id)).text;
    }
    await this.unblock(bot, user.id);
    await this.editOriginal(bot, interaction, { content: text, allowed_mentions: NO_MENTIONS });
  }

  private async button(bot: DiscordBotHandle, interaction: APIMessageComponentInteraction, receivedAt: number): Promise<void> {
    const user = userOf(interaction);
    if (!user) return;
    if (!inDm(interaction)) {
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(DISCORD_MESSAGES.dmOnly) });
      return;
    }
    const chat = this.cards.discord;
    const checked = this.actions.verify(chat, bot, user.id, interaction.data.custom_id);
    if ('refused' in checked) {
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(checked.refused.text) });
      if (checked.badSignature) await this.actions.auditBadSignature(chat, bot.workspaceId, user.id);
      return;
    }
    if (checked.payload.action === 'edit') {
      await this.openEditForm(bot, interaction, receivedAt, user.id, checked.payload);
      return;
    }
    const deferred = await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.DeferredMessageUpdate });
    if (!deferred) return;
    await this.unblock(bot, user.id);
    const result: PressResult<DiscordMessage> = await this.actions.act(chat, bot, user.id, checked.payload);
    if (result.card) await this.editOriginal(bot, interaction, { embeds: result.card.embeds, components: result.card.components, allowed_mentions: NO_MENTIONS });
    if (result.text !== '') await this.followUp(bot, interaction, result.text);
    if (result.sync) bot.requestSync();
  }

  /**
   * Edit: the form must be Discord's first answer, so the checks (link, role, lead version) run
   * first, within the budget. Out of budget, the member is told to press again.
   */
  private async openEditForm(bot: DiscordBotHandle, interaction: APIMessageComponentInteraction, receivedAt: number, userId: string, payload: CallbackPayload): Promise<void> {
    const chat = this.cards.discord;
    let timer: NodeJS.Timeout | undefined;
    const outOfTime = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, EDIT_BUDGET_MS - (Date.now() - receivedAt)));
    });
    const checking = this.actions.act(chat, bot, userId, payload, EDIT_STATEMENT_MS);
    // A check that ends after the budget is dropped; a failure of it was logged by `act`.
    checking.catch(() => undefined);
    const result = await Promise.race([checking, outOfTime]).finally(() => clearTimeout(timer));
    let answer: APIInteractionResponse;
    if (result === null) answer = { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(DISCORD_MESSAGES.busy) };
    else if (result.edit) {
      const draft = result.edit.lead.draftText ?? '';
      answer =
        draft.length > MODAL_DRAFT_MAX
          ? { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(DISCORD_MESSAGES.draftTooLong(this.cards.outbox.webUrl(bot.workspaceId, result.edit.lead.id))) }
          : {
              type: InteractionResponseType.Modal,
              data: {
                // The pressed button's own signed payload: the form answers that lead version, for this chat.
                custom_id: interaction.data.custom_id,
                title: 'Edit draft',
                components: [
                  {
                    type: ComponentType.ActionRow,
                    components: [
                      {
                        type: ComponentType.TextInput,
                        custom_id: DRAFT_INPUT_ID,
                        style: TextInputStyle.Paragraph,
                        label: 'Draft',
                        max_length: MODAL_DRAFT_MAX,
                        required: true,
                        ...(draft === '' ? {} : { value: draft }),
                      },
                    ],
                  },
                ],
              },
            };
    } else answer = { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(result.text) };
    await this.respond(bot, interaction, receivedAt, answer);
    await this.unblock(bot, userId);
    if (result?.sync) bot.requestSync();
  }

  private async formSubmit(bot: DiscordBotHandle, interaction: APIModalSubmitInteraction, receivedAt: number): Promise<void> {
    const user = userOf(interaction);
    if (!user) return;
    if (!inDm(interaction)) {
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(DISCORD_MESSAGES.dmOnly) });
      return;
    }
    const chat = this.cards.discord;
    const checked = this.actions.verify(chat, bot, user.id, interaction.data.custom_id);
    const payload = 'payload' in checked && checked.payload.action === 'edit' ? checked.payload : null;
    if (!payload) {
      const text = 'refused' in checked ? checked.refused.text : ACTION_MESSAGES.invalidButton;
      await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.ChannelMessageWithSource, data: ephemeral(text) });
      if ('refused' in checked && checked.badSignature) await this.actions.auditBadSignature(chat, bot.workspaceId, user.id);
      return;
    }
    const deferred = await this.respond(bot, interaction, receivedAt, { type: InteractionResponseType.DeferredMessageUpdate });
    if (!deferred) return;
    await this.unblock(bot, user.id);
    const text = draftValue(interaction.data.components) ?? '';
    const result = await this.actions.editDraft(chat, bot.workspaceId, user.id, text, async () => ({
      leadId: payload.leadId,
      version: payload.version,
      memberId: null,
    }));
    await this.followUp(bot, interaction, result.text === ACTION_MESSAGES.editConflict ? ACTION_MESSAGES.outOfDate : result.text);
    // A refused edit may be refused because the card is out of date: refreshing it is harmless.
    bot.requestSync();
  }

  /** A message from a user the bot could not DM: it can again (Discord delivered their interaction). */
  private async unblock(bot: DiscordBotHandle, userId: string): Promise<void> {
    try {
      if (await this.actions.unblock(this.cards.discord, bot.workspaceId, userId)) bot.requestSync();
    } catch (err) {
      this.logger.warn({ err, workspaceId: bot.workspaceId }, 'discord: unblocking a member failed');
    }
  }

  /** The first answer to an interaction. False when Discord did not take it (expired, network). */
  private async respond(bot: DiscordBotHandle, interaction: APIInteraction, receivedAt: number, body: APIInteractionResponse): Promise<boolean> {
    try {
      await bot.answers.post(Routes.interactionCallback(interaction.id, interaction.token), { auth: false, body });
      return true;
    } catch (err) {
      this.logger.warn({ workspaceId: bot.workspaceId, error: discordErrorText(err) }, 'discord: answering an interaction failed');
      return false;
    } finally {
      const ackMs = Date.now() - receivedAt;
      if (ackMs > ACK_WARN_MS) this.logger.warn({ workspaceId: bot.workspaceId, ackMs, type: interaction.type }, 'discord: slow interaction answer');
    }
  }

  private async editOriginal(bot: DiscordBotHandle, interaction: APIInteraction, body: object): Promise<void> {
    try {
      await bot.answers.patch(Routes.webhookMessage(bot.applicationId, interaction.token, '@original'), { auth: false, body });
    } catch (err) {
      this.logger.warn({ workspaceId: bot.workspaceId, error: discordErrorText(err) }, 'discord: editing an interaction answer failed');
    }
  }

  private async followUp(bot: DiscordBotHandle, interaction: APIInteraction, text: string): Promise<void> {
    try {
      await bot.answers.post(Routes.webhook(bot.applicationId, interaction.token), { auth: false, body: ephemeral(text) });
    } catch (err) {
      this.logger.warn({ workspaceId: bot.workspaceId, error: discordErrorText(err) }, 'discord: sending an interaction follow-up failed');
    }
  }
}

function codeOption(options: readonly APIApplicationCommandInteractionDataOption[] | undefined): string {
  const option = options?.find((o) => o.name === 'code');
  return option && option.type === ApplicationCommandOptionType.String ? option.value : '';
}
