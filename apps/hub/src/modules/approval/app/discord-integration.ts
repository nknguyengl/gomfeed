import { Inject, Injectable } from '@nestjs/common';
import { DiscordIntegration } from '@gomfeed/contracts';
import { Routes, type APIApplication, type APIGuild, type APIUser } from 'discord-api-types/v10';
import { and, eq, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { secrets as secretRows } from '../../../platform/db/platform-schema.ts';
import type { TenantDb, Tx } from '../../../platform/db/with-tenant.ts';
import { TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { HUB_CONFIG, LOGGER, SECRETS } from '../../../platform/nest/tokens.ts';
import type { Logger } from '../../../platform/logger.ts';
import type { Secrets } from '../../../platform/secrets.ts';
import { sqlStateOf, UNIQUE_VIOLATION } from '../../agents/index.ts';
import { MemberLinks } from '../../identity/index.ts';
import { discordErrorText, discordRest, discordStatus, type DiscordRest } from '../adapters/discord/discord-api.ts';
import { approvalCards, discordBots } from '../schema.ts';

/** Name of the workspace secret holding the bot token. */
export const DISCORD_SECRET = 'discord.bot';
/** NOTIFY channel the Discord leader listens on; the payload is a workspace id. */
export const DISCORD_NOTIFY_CHANNEL = 'hub_discord';

const APPLICATION_CONSTRAINT = 'discord_bots_application_id_unique';

const constraintOf = (err: unknown): string | undefined => {
  let current: unknown = err;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const constraint = (current as Error & { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
};

/** The OAuth2 link that adds the bot to the guild, with its slash commands and no permission. */
export function inviteUrl(applicationId: string, guildId: string): string {
  const query = new URLSearchParams({
    client_id: applicationId,
    scope: 'bot applications.commands',
    permissions: '0',
    guild_id: guildId,
    disable_guild_select: 'true',
  });
  return `https://discord.com/oauth2/authorize?${query.toString()}`;
}

interface BotIdentity {
  applicationId: string;
  botUserId: string;
  username: string;
  guildName: string | null;
}

/**
 * The workspace's Discord bot, configured by an admin: the token is checked with Discord (outside
 * any transaction), then stored as a secret next to the bot's ids and its guild. The running bots
 * hear about every change through `pg_notify`, sent in the same transaction so it arrives only
 * once the change is committed.
 */
@Injectable()
export class DiscordIntegrations {
  private readonly apiRoot: string;

  constructor(
    private readonly tenant: TenantTx,
    private readonly links: MemberLinks,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.apiRoot = config.HUB_DISCORD_API_ROOT;
  }

  /** The bot of the current workspace, without its token (only the stored last four characters). */
  async get(): Promise<DiscordIntegration> {
    const tx = this.tenant.tx;
    const [bot] = await tx.select().from(discordBots);
    if (!bot) {
      return {
        configured: false,
        status: null,
        botUsername: null,
        applicationId: null,
        guildId: null,
        guildName: null,
        tokenLast4: null,
        lastError: null,
        lastErrorCode: null,
        updatedAt: null,
        inviteUrl: null,
      };
    }
    const [secret] = await tx.select({ last4: secretRows.last4 }).from(secretRows).where(eq(secretRows.name, DISCORD_SECRET));
    return DiscordIntegration.parse({
      configured: true,
      status: bot.status,
      botUsername: bot.username,
      applicationId: bot.applicationId,
      guildId: bot.guildId,
      guildName: bot.guildName,
      tokenLast4: secret?.last4 ?? null,
      lastError: bot.lastError,
      lastErrorCode: bot.lastErrorCode,
      updatedAt: bot.updatedAt.toISOString(),
      inviteUrl: inviteUrl(bot.applicationId, bot.guildId),
    });
  }

  /** Asks Discord who the token belongs to, and whether the bot is in the guild. No transaction is open. */
  private async whoIs(token: string, guildId: string): Promise<BotIdentity> {
    const rest = discordRest(token, { apiRoot: this.apiRoot, use: 'check' });
    try {
      const me = (await rest.get(Routes.user())) as APIUser;
      const app = (await rest.get(Routes.currentApplication())) as APIApplication;
      if (!me.bot) throw new HubHttpError(400, 'BAD_INPUT', 'Discord rejected this token');
      return { applicationId: app.id, botUserId: me.id, username: me.username, guildName: await this.guildName(rest, guildId, token) };
    } catch (err) {
      if (err instanceof HubHttpError) throw err;
      if (discordStatus(err) === 401) throw new HubHttpError(400, 'BAD_INPUT', 'Discord rejected this token');
      this.logger.warn({ error: discordErrorText(err, token) }, 'discord token check failed');
      throw new HubHttpError(502, 'UPSTREAM_BROKEN', 'Discord could not be reached, retry shortly');
    } finally {
      rest.close();
    }
  }

  /** The guild's name, null when the bot is not in it (not invited yet, kicked, or no such guild). */
  private async guildName(rest: DiscordRest, guildId: string, token: string): Promise<string | null> {
    try {
      const guild = (await rest.get(Routes.guild(guildId))) as APIGuild;
      return guild.name;
    } catch (err) {
      const status = discordStatus(err);
      if (status === 403 || status === 404) return null;
      this.logger.warn({ error: discordErrorText(err, token) }, 'discord guild check failed');
      throw err;
    }
  }

  /**
   * Connects (or replaces) the workspace's bot. Runs without a request transaction (`@TenantOnly`):
   * the token is checked first, then one transaction stores it. Another application than before
   * drops every Discord link, code and card: those DMs were with the old bot. Another guild with
   * the same bot keeps them.
   */
  async put(workspaceId: string, userId: string, token: string, guildId: string): Promise<DiscordIntegration> {
    const bot = await this.whoIs(token, guildId);
    const status = bot.guildName === null ? 'no_guild' : 'ok';
    try {
      return await this.tenantDb.withTenant(workspaceId, (tx) =>
        this.tenant.run(workspaceId, tx, async () => {
          const [previous] = await tx.select({ applicationId: discordBots.applicationId }).from(discordBots).for('update');
          const replaced = previous !== undefined && previous.applicationId !== bot.applicationId;
          const fields = {
            applicationId: bot.applicationId,
            botUserId: bot.botUserId,
            username: bot.username,
            guildId,
            guildName: bot.guildName,
            status,
          };
          await this.secrets.put(tx, { workspaceId, name: DISCORD_SECRET, value: token, actor: { type: 'user', id: userId } });
          await tx
            .insert(discordBots)
            .values({ workspaceId, ...fields })
            .onConflictDoUpdate({
              target: discordBots.workspaceId,
              set: { ...fields, lastError: null, lastErrorCode: null, lastErrorAt: null, updatedAt: sql`now()` },
            });
          if (replaced) await this.purge(tx);
          await recordAudit(tx, {
            workspaceId,
            actor: { type: 'user', id: userId },
            action: 'discord.bot_configured',
            target: 'discord',
            metadata: { applicationId: bot.applicationId, username: bot.username, guildId, status, replaced },
          });
          await notifyDiscord(tx, workspaceId);
          return this.get();
        }),
      );
    } catch (err) {
      if (sqlStateOf(err) === UNIQUE_VIOLATION && constraintOf(err) === APPLICATION_CONSTRAINT) {
        throw new HubHttpError(409, 'CONFLICT', 'This bot is already connected to another workspace');
      }
      throw err;
    }
  }

  /** Disconnects the bot: its token, every Discord link, code and card of the workspace go too. */
  async remove(userId: string): Promise<void> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const [bot] = await tx.delete(discordBots).returning({ applicationId: discordBots.applicationId, username: discordBots.username });
    await tx.delete(secretRows).where(and(eq(secretRows.workspaceId, workspaceId), eq(secretRows.name, DISCORD_SECRET)));
    await this.purge(tx);
    if (bot) {
      await recordAudit(tx, {
        workspaceId,
        actor: { type: 'user', id: userId },
        action: 'discord.bot_removed',
        target: 'discord',
        metadata: { applicationId: bot.applicationId, username: bot.username },
      });
    }
    await notifyDiscord(tx, workspaceId);
  }

  private async purge(tx: Tx): Promise<void> {
    await tx.delete(approvalCards).where(eq(approvalCards.channel, 'discord'));
    await this.links.purgeChannel('discord');
  }
}

/** Tells the Discord leader to look at the workspace again, once the transaction commits. */
export async function notifyDiscord(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_notify(${DISCORD_NOTIFY_CHANNEL}, ${workspaceId})`);
}
