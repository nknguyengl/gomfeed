import { Inject, Injectable } from '@nestjs/common';
import { ZaloIntegration } from '@gomfeed/contracts';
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
import { zaloClient, zaloErrorCode, zaloErrorText, type ZaloBotInfo } from '../adapters/zalo/zalo-api.ts';
import { approvalCards, zaloBots } from '../schema.ts';

/** Name of the workspace secret holding the bot token. */
export const ZALO_SECRET = 'zalo.bot';
/** NOTIFY channel the Zalo leader listens on; the payload is a workspace id. */
export const ZALO_NOTIFY_CHANNEL = 'hub_zalo';

const BOT_ID_CONSTRAINT = 'zalo_bots_bot_id_unique';
const NAME_MAX = 100;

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
 * The workspace's Zalo bot, configured by an admin: the token is checked with Zalo (outside any
 * transaction), then stored as a secret next to the bot's id and name. The running bots hear about
 * every change through `pg_notify`, sent in the same transaction.
 */
@Injectable()
export class ZaloIntegrations {
  private readonly apiRoot: string;

  constructor(
    private readonly tenant: TenantTx,
    private readonly links: MemberLinks,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.apiRoot = config.HUB_ZALO_API_ROOT;
  }

  /** The bot of the current workspace, without its token (only the stored last four characters). */
  async get(): Promise<ZaloIntegration> {
    const tx = this.tenant.tx;
    const [bot] = await tx.select().from(zaloBots);
    if (!bot) return { configured: false, botId: null, botName: null, tokenLast4: null, status: null, lastError: null, lastErrorCode: null, updatedAt: null };
    const [secret] = await tx.select({ last4: secretRows.last4 }).from(secretRows).where(eq(secretRows.name, ZALO_SECRET));
    return ZaloIntegration.parse({
      configured: true,
      botId: bot.botId,
      botName: bot.name,
      tokenLast4: secret?.last4 ?? null,
      status: bot.status,
      lastError: bot.lastError,
      lastErrorCode: bot.lastErrorCode,
      updatedAt: bot.updatedAt.toISOString(),
    });
  }

  /** Asks Zalo who the token belongs to. No transaction is open: this waits on the network. */
  private async whoIs(token: string): Promise<ZaloBotInfo> {
    try {
      return await zaloClient(token, { apiRoot: this.apiRoot, interactive: true }).getMe();
    } catch (err) {
      const code = zaloErrorCode(err);
      if (code === 401 || code === 404) throw new HubHttpError(400, 'BAD_INPUT', 'Zalo rejected this token');
      this.logger.warn({ error: zaloErrorText(err, token) }, 'zalo token check failed');
      throw new HubHttpError(502, 'UPSTREAM_BROKEN', 'Zalo could not be reached, retry shortly');
    }
  }

  /**
   * Connects (or replaces) the workspace's bot. Runs without a request transaction (`@TenantOnly`):
   * the token is checked first, then one transaction stores it. A different bot than before drops
   * every Zalo link, code and notice: those chats were with the old bot.
   */
  async put(workspaceId: string, userId: string, token: string): Promise<ZaloIntegration> {
    const me = await this.whoIs(token);
    // The token starts with the bot's id: one that does not is not this bot's token.
    const botId = me.id;
    if (!/^\d{5,25}$/.test(botId) || !token.startsWith(`${botId}:`)) throw new HubHttpError(400, 'BAD_INPUT', 'Zalo rejected this token');
    const name = (me.displayName?.trim() || me.accountName?.trim() || botId).slice(0, NAME_MAX);
    try {
      return await this.tenantDb.withTenant(workspaceId, (tx) =>
        this.tenant.run(workspaceId, tx, async () => {
          const [previous] = await tx.select({ botId: zaloBots.botId }).from(zaloBots).for('update');
          const replaced = previous !== undefined && previous.botId !== botId;
          await this.secrets.put(tx, { workspaceId, name: ZALO_SECRET, value: token, actor: { type: 'user', id: userId } });
          await tx
            .insert(zaloBots)
            .values({ workspaceId, botId, name })
            .onConflictDoUpdate({
              target: zaloBots.workspaceId,
              set: { botId, name, status: 'ok', lastError: null, lastErrorCode: null, lastErrorAt: null, updatedAt: sql`now()` },
            });
          if (replaced) await this.purge(tx);
          await recordAudit(tx, {
            workspaceId,
            actor: { type: 'user', id: userId },
            action: 'zalo.bot_configured',
            target: 'zalo',
            metadata: { botId, name, replaced },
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

  /** Disconnects the bot: its token, every Zalo link, code and notice of the workspace go too. */
  async remove(userId: string): Promise<void> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const [bot] = await tx.delete(zaloBots).returning({ botId: zaloBots.botId, name: zaloBots.name });
    await tx.delete(secretRows).where(and(eq(secretRows.workspaceId, workspaceId), eq(secretRows.name, ZALO_SECRET)));
    await this.purge(tx);
    if (bot) {
      await recordAudit(tx, {
        workspaceId,
        actor: { type: 'user', id: userId },
        action: 'zalo.bot_removed',
        target: 'zalo',
        metadata: { botId: bot.botId, name: bot.name },
      });
    }
    await notify(tx, workspaceId);
  }

  private async purge(tx: Tx): Promise<void> {
    await tx.delete(approvalCards).where(eq(approvalCards.channel, 'zalo'));
    await this.links.purgeChannel('zalo');
  }
}

/** Tells the Zalo leader to look at the workspace again, once the transaction commits. */
export async function notify(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_notify(${ZALO_NOTIFY_CHANNEL}, ${workspaceId})`);
}
