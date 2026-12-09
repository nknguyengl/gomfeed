import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { LlmProviderKind, LlmTask } from '@gomfeed/contracts';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';

/**
 * An LLM endpoint a workspace configured. The key (if any) is a secret named `llm.<id>`, encrypted
 * under the workspace's DEK; this table never holds it. `anthropic` has no base URL (the SDK's).
 */
export const llmProviders = pgTable(
  'llm_providers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<LlmProviderKind>().notNull(),
    name: text('name').notNull(),
    baseUrl: text('base_url'),
    model: text('model').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('llm_providers_workspace_id_id_key').on(t.workspaceId, t.id),
    check('llm_providers_kind_check', sql`${t.kind} in ('ollama', 'anthropic', 'openai_compatible')`),
    check('llm_providers_base_url_check', sql`(${t.kind} = 'anthropic') = (${t.baseUrl} is null)`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** The provider of a task; a task without a row uses the hub's default provider. Deleting the provider removes the route. */
export const llmTaskRouting = pgTable(
  'llm_task_routing',
  {
    workspaceId: uuid('workspace_id').notNull(),
    task: text('task').$type<LlmTask>().notNull(),
    providerId: uuid('provider_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.task] }),
    foreignKey({ columns: [t.workspaceId, t.providerId], foreignColumns: [llmProviders.workspaceId, llmProviders.id] }).onDelete('cascade'),
    index('llm_task_routing_provider_idx').on(t.providerId),
    check('llm_task_routing_task_check', sql`${t.task} in ('classify', 'detect', 'score', 'draft', 'suggest_industry')`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * One model call, append-only (a custom migration revokes UPDATE/DELETE/TRUNCATE): what was asked
 * (sha256 of the request, not the post), what came back (cut to 4000 characters), cost and
 * outcome. `provider_id` null: the hub's default provider; no FK, the row outlives the provider.
 */
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    task: text('task').notNull(),
    providerId: uuid('provider_id'),
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    inputSha256: text('input_sha256').notNull(),
    output: text('output'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    latencyMs: integer('latency_ms').notNull(),
    ok: boolean('ok').notNull(),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('llm_calls_workspace_created_idx').on(t.workspaceId, t.createdAt),
    check('llm_calls_output_length_check', sql`char_length(${t.output}) <= 4000`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();
