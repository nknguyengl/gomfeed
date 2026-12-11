import type { ErrorCode } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';

/**
 * Foreign-key target only: the leads module owns `leads`. Not exported, so drizzle-kit sees the
 * leads definition only.
 */
const leadRef = pgTable('leads', { workspaceId: uuid('workspace_id').notNull(), id: uuid('id').primaryKey() });

/**
 * The workspace's Telegram bot (its token is the `telegram.bot` secret). `bot_id` is unique over
 * every workspace: two long polls on one token would conflict. `updated_at` moves when the token
 * changes, which tells the running bot to restart. `last_error` never holds the token.
 */
export const telegramBots = pgTable(
  'telegram_bots',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    botId: bigint('bot_id', { mode: 'bigint' }).notNull().unique(),
    username: text('username').notNull(),
    status: text('status').default('ok').notNull(),
    /** The chat app's own words, shown only under the details; `last_error_code` says what it means. */
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code').$type<ErrorCode>(),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check('telegram_bots_status_check', sql`${t.status} in ('ok', 'unauthorized', 'conflict')`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** A Discord snowflake (uint64, decimal); stored as text since it may exceed a signed bigint. */
const snowflakeCheck = (name: string, column: AnyPgColumn) => check(name, sql`${column} ~ '^[0-9]{17,20}$'`);

/**
 * The workspace's Discord bot (its token is the `discord.bot` secret). `application_id` is unique
 * over every workspace: two gateways on one token would hear each other's interactions. Cards go to
 * members by DM; `/link` runs in `guild_id`. `no_guild`: the bot is not (or no longer) in that guild.
 * `updated_at` moves when the token or guild changes, which tells the running bot to restart.
 * `last_error` never holds the token.
 */
export const discordBots = pgTable(
  'discord_bots',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    applicationId: text('application_id').notNull().unique(),
    botUserId: text('bot_user_id').notNull(),
    username: text('username').notNull(),
    guildId: text('guild_id').notNull(),
    guildName: text('guild_name'),
    status: text('status').default('ok').notNull(),
    /** The chat app's own words, shown only under the details; `last_error_code` says what it means. */
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code').$type<ErrorCode>(),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    snowflakeCheck('discord_bots_application_id_check', t.applicationId),
    snowflakeCheck('discord_bots_bot_user_id_check', t.botUserId),
    snowflakeCheck('discord_bots_guild_id_check', t.guildId),
    check('discord_bots_status_check', sql`${t.status} in ('ok', 'unauthorized', 'no_guild')`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * The workspace's Zalo bot (its token is the `zalo.bot` secret). Zalo only notifies: members get
 * "new lead" and "new reply" messages with a web link, nothing to act on in the chat. `bot_id` (the
 * number before the token's `:`) is unique over every workspace: two polls on one token steal each
 * other's messages. `quota`: Zalo refuses messages over the bot's plan limit. `updated_at` moves when
 * the token changes, which tells the running bot to restart. `last_error` never holds the token.
 */
export const zaloBots = pgTable(
  'zalo_bots',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    botId: text('bot_id').notNull().unique(),
    name: text('name').notNull(),
    status: text('status').default('ok').notNull(),
    /** The chat app's own words, shown only under the details; `last_error_code` says what it means. */
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code').$type<ErrorCode>(),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check('zalo_bots_bot_id_check', sql`${t.botId} ~ '^[0-9]{5,25}$'`),
    check('zalo_bots_status_check', sql`${t.status} in ('ok', 'unauthorized', 'quota')`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Messages a chat bot sent about a lead. `card`: the approval card of one chat for one lead;
 * `edit_prompt`: a reply-to prompt waiting for a new draft. `message_id` null: the slot is taken
 * and the send has not finished. `rendered_version`: the lead version the card shows (for a
 * prompt, the version the edit applies to). `member_id` has no foreign key: a card outlives the
 * member it was sent to until its buttons are taken away (`revoked_at`).
 */
export const approvalCards = pgTable(
  'approval_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    channel: text('channel').notNull(),
    chatId: text('chat_id').notNull(),
    memberId: uuid('member_id').notNull(),
    kind: text('kind').notNull(),
    messageId: text('message_id'),
    renderedVersion: integer('rendered_version').notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** Failed sends or edits in a row; the card is not tried again before `retry_at`. */
    attempts: integer('attempts').notNull().default(0),
    retryAt: timestamp('retry_at', { withTimezone: true }),
    /** The chat app kept refusing it (a bad request): never tried again. */
    failedAt: timestamp('failed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leadRef.workspaceId, leadRef.id] }).onDelete('cascade'),
    uniqueIndex('approval_cards_card_key').on(t.workspaceId, t.channel, t.chatId, t.leadId).where(sql`${t.kind} = 'card'`),
    index('approval_cards_message_idx').on(t.workspaceId, t.channel, t.chatId, t.messageId),
    // Cards a sync must send or strip of their buttons, found without reading every card.
    index('approval_cards_open_idx')
      .on(t.workspaceId, t.createdAt)
      .where(sql`${t.kind} = 'card' and (${t.messageId} is null or ${t.revokedAt} is not null)`),
    check('approval_cards_channel_check', sql`${t.channel} in ('telegram', 'discord', 'zalo')`),
    check('approval_cards_kind_check', sql`${t.kind} in ('card', 'edit_prompt')`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();
