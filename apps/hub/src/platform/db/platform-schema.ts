import { sql } from 'drizzle-orm';
import { bigint, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organizationRef } from './organization-ref.ts';
import { tenantPolicy } from './tenant-policy.ts';

export { hubApp } from './tenant-policy.ts';

/** One data-encryption key per workspace and version, wrapped (AES-256-GCM) with the env KEK. */
export const workspaceKeys = pgTable(
  'workspace_keys',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    keyVersion: integer('key_version').notNull(),
    /** base64(iv | tag | ciphertext) of the 32-byte DEK. */
    wrappedDek: text('wrapped_dek').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.keyVersion] }), tenantPolicy(t.workspaceId)],
).enableRLS();

export const secrets = pgTable(
  'secrets',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    ciphertext: text('ciphertext').notNull(),
    iv: text('iv').notNull(),
    tag: text('tag').notNull(),
    keyVersion: integer('key_version').notNull(),
    /** Last four characters, the only part of the value the UI may show. Empty for short values. */
    last4: text('last4').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.name] }), tenantPolicy(t.workspaceId)],
).enableRLS();

/**
 * Append-only: hub_app and hub_system lose UPDATE/DELETE/TRUNCATE in a custom migration.
 * No FK to organization so the trail survives workspace deletion. `workspace_id` is null for
 * system-wide actions, which only hub_system (BYPASSRLS) can write.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id'),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    target: text('target'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default(sql`'{}'::jsonb`).notNull(),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('audit_log_workspace_id_at_idx').on(t.workspaceId, t.at),
    // The back office reads the trail across workspaces by time.
    index('audit_log_at_idx').on(t.at),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * The hub's signal log: one row per finished read, classified batch, lead screening, scored lead,
 * lead notice, agent status change, model calls of other tasks, ops notice and threshold alert.
 * Rows are written only through `signals.emit` (SECURITY DEFINER), in the transaction that did the
 * work, which also NOTIFYs `hub_signals`. RLS is forced with no policy: hub_app can neither read nor
 * change the log; the back office reads it as hub_system. No foreign keys: a row outlives what it
 * names. Kept `SIGNAL_RETENTION_DAYS` days.
 */
export const signalEvents = pgTable(
  'signal_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
    kind: text('kind').notNull(),
    severity: text('severity').notNull(),
    workspaceId: uuid('workspace_id'),
    industryId: uuid('industry_id'),
    channel: text('channel'),
    /** The signal's other fields, as the contract names them. */
    payload: jsonb('payload').$type<Record<string, unknown>>().default(sql`'{}'::jsonb`).notNull(),
  },
  (t) => [index('signal_events_at_idx').on(t.at)],
).enableRLS();

/**
 * Threshold alerts open right now (`signals.alert-tick` computes them each minute): clearing an
 * alert deletes its row, so the table holds only what is still wrong. `key` names the alert
 * (`reads:facebook`, `agent:<id>`, `llm:classify`, `reads:silent`); `facts` holds the numbers and
 * short names behind it. RLS is forced with no policy: only hub_system reads and writes it.
 */
export const signalAlerts = pgTable('signal_alerts', {
  key: text('key').primaryKey(),
  severity: text('severity').notNull(),
  facts: jsonb('facts').$type<Record<string, number | string>>().default(sql`'{}'::jsonb`).notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}).enableRLS();
