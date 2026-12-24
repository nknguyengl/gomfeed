import { Inject, Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { TenantTx } from '../../platform/nest/tenant-transaction.ts';
import { JOBS } from '../../platform/nest/tokens.ts';
import { AccountsModule, SocialAccounts } from '../accounts/index.ts';
import { MemberLinks } from '../identity/index.ts';
import { LeadsModule, LeadStore } from '../leads/index.ts';
import { OutreachModule, type OutreachOptions } from '../outreach/index.ts';
import { DecideController } from './adapters/http/decide-controller.ts';
import { DiscordIntegrationController } from './adapters/http/discord-integration-controller.ts';
import { TelegramIntegrationController } from './adapters/http/telegram-integration-controller.ts';
import { ZaloIntegrationController } from './adapters/http/zalo-integration-controller.ts';
import { ApprovalActions } from './adapters/chat/approval-actions.ts';
import { CardOutbox } from './adapters/chat/card-outbox.ts';
import { ReplyOutbox } from './adapters/chat/reply-outbox.ts';
import { DISCORD_OPTIONS, DiscordBots, type DiscordOptions } from './adapters/discord/discord-bots.ts';
import { DiscordCards } from './adapters/discord/discord-cards.ts';
import { DiscordInteractions } from './adapters/discord/discord-interactions.ts';
import { CardSync } from './adapters/telegram/card-sync.ts';
import { TELEGRAM_OPTIONS, TelegramBots, type TelegramOptions } from './adapters/telegram/telegram-bots.ts';
import { TelegramUpdates } from './adapters/telegram/telegram-updates.ts';
import { ZaloCards } from './adapters/zalo/zalo-channel.ts';
import { ZALO_OPTIONS, ZaloBots, type ZaloOptions } from './adapters/zalo/zalo-bots.ts';
import { ZaloUpdates } from './adapters/zalo/zalo-updates.ts';
import { WebApprovalChannel } from './adapters/web/web-approval-channel.ts';
import { APPROVAL_CHANNELS, type ApprovalChannel } from './app/approval-channel.ts';
import { AutoPoster } from './app/auto-post.ts';
import { LeadApproval } from './app/lead-approval.ts';
import { DiscordIntegrations } from './app/discord-integration.ts';
import { TelegramIntegrations } from './app/telegram-integration.ts';
import { ZaloIntegrations } from './app/zalo-integration.ts';
import { approvalCards, discordBots, telegramBots, zaloBots } from './schema.ts';

/**
 * An approval needs its account: deleting the account takes its approvals back first (its
 * queued writes are cancelled right after, which gives their slots back). Auto-post runs every minute.
 */
@Injectable()
class ApprovalLifecycle implements OnModuleInit {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    private readonly accounts: SocialAccounts,
    private readonly leads: LeadStore,
    private readonly autoPoster: AutoPoster,
    private readonly links: MemberLinks,
    private readonly tenant: TenantTx,
  ) {}

  onModuleInit(): void {
    // The link page's deep link opens the workspace's bot with the code.
    this.links.provideChannel('telegram', async () => {
      const [bot] = await this.tenant.tx.select({ username: telegramBots.username, status: telegramBots.status }).from(telegramBots);
      if (!bot) return null;
      return {
        botUsername: bot.username,
        deepLink: (code: string) => `https://t.me/${bot.username}?start=${code}`,
        ...(bot.status === 'unauthorized' ? { unavailable: 'Telegram rejected the bot token; ask an admin to connect the bot again' } : {}),
      };
    });
    // Discord has no deep link: the member types `/link CODE` in the workspace's server.
    this.links.provideChannel('discord', async () => {
      const [bot] = await this.tenant.tx
        .select({ username: discordBots.username, status: discordBots.status, guildName: discordBots.guildName })
        .from(discordBots);
      if (!bot) return null;
      const unavailable =
        bot.status === 'unauthorized'
          ? 'Discord rejected the bot token; ask an admin to connect the bot again'
          : bot.status === 'no_guild'
            ? 'The bot is not in the server; ask an admin to invite it'
            : undefined;
      return { botUsername: bot.username, deepLink: () => null, guildName: bot.guildName, ...(unavailable ? { unavailable } : {}) };
    });
    // Zalo has no deep link with a code: the member sends `/link CODE` to the bot.
    this.links.provideChannel('zalo', async () => {
      const [bot] = await this.tenant.tx.select({ name: zaloBots.name, status: zaloBots.status }).from(zaloBots);
      if (!bot) return null;
      return {
        botUsername: bot.name,
        deepLink: () => null,
        ...(bot.status === 'unauthorized' ? { unavailable: 'Zalo rejected the bot token; ask an admin to connect the bot again' } : {}),
      };
    });
    // A link that goes away takes the buttons of its chat's cards (the next sync edits them) and its edit prompts.
    this.links.onUnlinked(async (tx, link) => {
      const own = and(eq(approvalCards.workspaceId, link.workspaceId), eq(approvalCards.channel, link.channel), eq(approvalCards.chatId, link.chatId));
      await tx.delete(approvalCards).where(and(own, eq(approvalCards.kind, 'edit_prompt')));
      await tx.update(approvalCards).set({ revokedAt: new Date() }).where(and(own, eq(approvalCards.kind, 'card')));
    });
    this.accounts.onRemoving(async (accountId) => {
      await this.leads.revokeAccountApprovals(accountId);
    });
    this.jobs.register({
      schedules: [defineSchedule({ name: 'outreach.auto-post', cron: '* * * * *', run: (context) => this.autoPoster.run(context).then(() => undefined) })],
    });
  }
}

/**
 * Approval: members edit drafts and approve or skip leads through one `decide()`, with holder,
 * version and account checks; an approval holds a write budget slot and queues the comment
 * (outreach, imported here only), and auto-post approves through the same path. Decisions reach members through the approval channels (the web app), and linked
 * members get approval cards from the workspace's Telegram and Discord bots, and notices (with a
 * web link, nothing to act on) from its Zalo bot.
 */
@Module({})
export class ApprovalModule {
  static register(
    outreach?: OutreachOptions,
    telegram: TelegramOptions | false = {},
    discord: DiscordOptions | false = {},
    zalo: ZaloOptions | false = {},
  ): DynamicModule {
    return {
      module: ApprovalModule,
      imports: [LeadsModule.register(), AccountsModule.register(), OutreachModule.register(outreach)],
      controllers: [DecideController, TelegramIntegrationController, DiscordIntegrationController, ZaloIntegrationController],
      providers: [
        LeadApproval,
        TelegramIntegrations,
        CardOutbox,
        ReplyOutbox,
        ApprovalActions,
        CardSync,
        TelegramUpdates,
        TelegramBots,
        { provide: TELEGRAM_OPTIONS, useValue: telegram },
        DiscordIntegrations,
        DiscordCards,
        DiscordInteractions,
        DiscordBots,
        { provide: DISCORD_OPTIONS, useValue: discord },
        ZaloIntegrations,
        ZaloCards,
        ZaloUpdates,
        ZaloBots,
        { provide: ZALO_OPTIONS, useValue: zalo },
        AutoPoster,
        ApprovalLifecycle,
        WebApprovalChannel,
        { provide: APPROVAL_CHANNELS, useFactory: (web: WebApprovalChannel): readonly ApprovalChannel[] => [web], inject: [WebApprovalChannel] },
      ],
      exports: [LeadApproval],
    };
  }
}
