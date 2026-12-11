import { Inject, Injectable } from '@nestjs/common';
import { TelegramIntegration } from '@gomfeed/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { Api } from 'grammy';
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
import { telegramBot, telegramErrorCode, telegramErrorText } from '../adapters/telegram/telegram-api.ts';
import { approvalCards, telegramBots } from '../schema.ts';

/** Name of the workspace secret holding the bot token. */
export const TELEGRAM_SECRET = 'telegram.bot';
/** NOTIFY channel the Telegram leader listens on; the payload is a workspace id. */
export const TELEGRAM_NOTIFY_CHANNEL = 'hub_telegram';

const BOT_ID_CONSTRAINT = 'telegram_bots_bot_id_unique';

const constraintOf = (err: unknown): string | undefined => {
  let current: unknown = err;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const constraint = (current as Error & { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
};

/**
 * The workspace's Telegram bot, configured by an admin: the token is checked with Telegram
 * (outside any transaction), then stored as a secret next to the bot's id and name. The running
 * bots hear about every change through `pg_notify`, sent in the same transaction so it arrives
 * only once the change is committed.
 */
@Injectable()
export class TelegramIntegrations {
  private readonly apiRoot: string;

  constructor(
    private readonly tenant: TenantTx,
    private readonly links: MemberLinks,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.apiRoot = config.HUB_TELEGRAM_API_ROOT;
  }

  /** The bot of the current workspace, without its token (only the stored last four characters). */
  async get(): Promise<TelegramIntegration> {
    const tx = this.tenant.tx;
    const [bot] = await tx.select().from(telegramBots);
    if (!bot) return { configured: false, botId: null, botUsername: null, tokenLast4: null, status: null, lastError: null, lastErrorCode: null, updatedAt: null };
    const [secret] = await tx.select({ last4: secretRows.last4 }).from(secretRows).where(eq(secretRows.name, TELEGRAM_SECRET));
    return TelegramIntegration.parse({
      configured: true,
      botId: bot.botId.toString(),
      botUsername: bot.username,
      tokenLast4: secret?.last4 ?? null,
      status: bot.status,
      lastError: bot.lastError,
      lastErrorCode: bot.lastErrorCode,
      updatedAt: bot.updatedAt.toISOString(),
    });
  }

  /** Asks Telegram who the token belongs to. No transaction is open: this waits on the network. */
  private async whoIs(token: string): Promise<Awaited<ReturnType<Api['getMe']>>> {
    try {
      return await telegramBot(token, { apiRoot: this.apiRoot, interactive: true }).api.getMe();
    } catch (err) {
      const code = telegramErrorCode(err);
      if (code === 401 || code === 404) throw new HubHttpError(400, 'BAD_INPUT', 'Telegram rejected this token');
      this.logger.warn({ error: telegramErrorText(err, token) }, 'telegram token check failed');
      throw new HubHttpError(502, 'UPSTREAM_BROKEN', 'Telegram could not be reached, retry shortly');
    }
  }

  /**
   * Connects (or replaces) the workspace's bot. Runs without a request transaction (`@TenantOnly`):
   * the token is checked first, then one transaction stores it. A different bot than before
   * drops every Telegram link, code and card: those chats were with the old bot.
   */
  async put(workspaceId: string, userId: string, token: string): Promise<TelegramIntegration> {
    const me = await this.whoIs(token);
    // Every bot has a username; a token whose owner has none is not a bot token.
    const username = me.username;
    if (!me.is_bot || !username) throw new HubHttpError(400, 'BAD_INPUT', 'Telegram rejected this token');
    const botId = BigInt(me.id);
    try {
      return await this.tenantDb.withTenant(workspaceId, (tx) =>
        this.tenant.run(workspaceId, tx, async () => {
          const [previous] = await tx.select({ botId: telegramBots.botId }).from(telegramBots).for('update');
          const replaced = previous !== undefined && previous.botId !== botId;
          const row: typeof telegramBots.$inferInsert = { workspaceId, botId, username };
          await this.secrets.put(tx, { workspaceId, name: TELEGRAM_SECRET, value: token, actor: { type: 'user', id: userId } });
          await tx
            .insert(telegramBots)
            .values(row)
            .onConflictDoUpdate({
              target: telegramBots.workspaceId,
              set: { botId, username, status: 'ok', lastError: null, lastErrorCode: null, lastErrorAt: null, updatedAt: sql`now()` },
            });
          if (replaced) await this.purge(tx);
          await recordAudit(tx, {
            workspaceId,
            actor: { type: 'user', id: userId },
            action: 'telegram.bot_configured',
            target: 'telegram',
            metadata: { botId: botId.toString(), username, replaced },
          });
          await notify(tx, workspaceId);
          return this.get();
        }),
      );
    } catch (err) {
      if (sqlStateOf(err) === UNIQUE_VIOLATION && constraintOf(err) === BOT_ID_CONSTRAINT) {
        throw new HubHttpError(409, 'CONFLICT', 'This bot is already connected to another workspace');
      }
      throw err;
    }
  }

  /** Disconnects the bot: its token, every Telegram link, code and card of the workspace go too. */
  async remove(userId: string): Promise<void> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const [bot] = await tx.delete(telegramBots).returning({ botId: telegramBots.botId, username: telegramBots.username });
    await tx.delete(secretRows).where(and(eq(secretRows.workspaceId, workspaceId), eq(secretRows.name, TELEGRAM_SECRET)));
    await this.purge(tx);
    if (bot) {
      await recordAudit(tx, {
        workspaceId,
        actor: { type: 'user', id: userId },
        action: 'telegram.bot_removed',
        target: 'telegram',
        metadata: { botId: bot.botId.toString(), username: bot.username },
      });
    }
    await notify(tx, workspaceId);
  }

  private async purge(tx: Tx): Promise<void> {
    await tx.delete(approvalCards).where(eq(approvalCards.channel, 'telegram'));
    await this.links.purgeChannel('telegram');
  }
}

/** Tells the Telegram leader to look at the workspace again, once the transaction commits. */
export async function notify(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_notify(${TELEGRAM_NOTIFY_CHANNEL}, ${workspaceId})`);
}
