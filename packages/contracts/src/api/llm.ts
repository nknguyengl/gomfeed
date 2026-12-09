import { z } from 'zod';
import { ErrorCode } from '../errors.ts';
import { LlmProviderId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { csvOf, listQuery, withPage } from './paging.ts';

export const LLM_PROVIDER_KINDS = ['ollama', 'anthropic', 'openai_compatible'] as const;
export const LlmProviderKind = z.enum(LLM_PROVIDER_KINDS);
export type LlmProviderKind = z.infer<typeof LlmProviderKind>;

/** The tasks a workspace routes to a provider. */
export const LLM_TASKS = ['classify', 'detect', 'score', 'draft', 'suggest_industry'] as const;
export const LlmTask = z.enum(LLM_TASKS);
export type LlmTask = z.infer<typeof LlmTask>;

/** The two groups the back office counts a workspace's model calls in, for cost only. */
export const LLM_CALL_KINDS = ['classify', 'lead'] as const;
export type LlmCallKind = (typeof LLM_CALL_KINDS)[number];

/** The `llm_calls.task` values each group counts. */
export const LLM_CALL_TASKS: Readonly<Record<LlmCallKind, readonly LlmTask[]>> = {
  classify: ['classify', 'suggest_industry'],
  lead: ['detect', 'score', 'draft'],
};

/** Model suggested when an admin adds an Anthropic provider. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

export const LlmProvider = z.strictObject({
  id: LlmProviderId,
  kind: LlmProviderKind,
  name: z.string(),
  /** null for `anthropic`, which always calls the Anthropic API. */
  baseUrl: z.string().nullable(),
  model: z.string(),
  /** Last four characters of the stored key; null when no key is stored or it is too short to show. */
  keyLast4: z.string().nullable(),
  hasKey: z.boolean(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type LlmProvider = z.infer<typeof LlmProvider>;

/** `GET /api/w/:ws/llm/providers` (`llm:manage`) without `page`. Never carries a key. */
export const LlmProviderList = z.strictObject({ items: z.array(LlmProvider) });
export type LlmProviderList = z.infer<typeof LlmProviderList>;

export const LLM_PROVIDER_SORT_FIELDS = ['createdAt', 'name'] as const;

/**
 * Query of `GET /api/w/:ws/llm/providers` (see `listQuery`): oldest first unless sorted.
 * Without `page` there is no row cap.
 */
export const LlmProviderQuery = listQuery(LLM_PROVIDER_SORT_FIELDS).extend({
  kind: csvOf(LlmProviderKind).optional(),
});
export type LlmProviderQuery = z.infer<typeof LlmProviderQuery>;

/** `GET /api/w/:ws/llm/providers?page=…`. */
export const LlmProviderPage = withPage(LlmProviderList);
export type LlmProviderPage = z.infer<typeof LlmProviderPage>;

const Name = z.string().trim().min(1).max(100);
const BaseUrl = z
  .url({ protocol: /^https?$/ })
  .max(500)
  .refine((url) => !new URL(url).username && !new URL(url).password, 'no credentials in the URL')
  .refine((url) => !new URL(url).search && !new URL(url).hash, 'no query or fragment in the URL');
const Model = z.string().trim().min(1).max(200);
const ApiKey = z.string().trim().min(1).max(500);

/**
 * `POST /api/w/:ws/llm/providers` (`llm:manage`) → `LlmProvider`. `anthropic` takes no `baseUrl`
 * and needs an `apiKey`; the others need a `baseUrl` and may have a key. The hub refuses a
 * `baseUrl` with a query or fragment, and one that resolves to a private, loopback or link-local
 * address unless its origin is allowed by the hub's configuration (`BAD_INPUT`). The endpoint path
 * goes under the base's own path (`https://h/v1` → `https://h/v1/chat/completions`).
 */
export const CreateLlmProviderInput = z
  .strictObject({
    kind: LlmProviderKind,
    name: Name,
    baseUrl: BaseUrl.optional(),
    model: Model,
    apiKey: ApiKey.optional(),
  })
  .refine((p) => (p.kind === 'anthropic' ? p.baseUrl === undefined : p.baseUrl !== undefined), {
    message: 'anthropic takes no baseUrl; ollama and openai_compatible need one',
    path: ['baseUrl'],
  })
  .refine((p) => p.kind !== 'anthropic' || p.apiKey !== undefined, {
    message: 'anthropic needs an apiKey',
    path: ['apiKey'],
  });
export type CreateLlmProviderInput = z.infer<typeof CreateLlmProviderInput>;

/**
 * `PATCH /api/w/:ws/llm/providers/:id` (`llm:manage`) → `LlmProvider`: at least one field.
 * `apiKey: null` removes the stored key (refused for `anthropic`). The kind never changes.
 */
export const UpdateLlmProviderInput = z
  .strictObject({
    name: Name.optional(),
    baseUrl: BaseUrl.optional(),
    model: Model.optional(),
    apiKey: ApiKey.nullable().optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'nothing to change');
export type UpdateLlmProviderInput = z.infer<typeof UpdateLlmProviderInput>;

/**
 * `DELETE /api/w/:ws/llm/providers/:id` (`llm:manage`) → 204. Routes that used it fall back to
 * the hub's default provider.
 */

/**
 * `GET`/`PUT /api/w/:ws/llm/routing` (`llm:manage`): the provider each task uses. A task routed to
 * null (or missing) uses the hub's default provider, when the hub has one.
 */
export const LlmRouting = z.strictObject({
  routes: z.strictObject({
    classify: LlmProviderId.nullable(),
    detect: LlmProviderId.nullable(),
    score: LlmProviderId.nullable(),
    draft: LlmProviderId.nullable(),
    /** Optional in a save: a client that predates the task leaves it on the hub default. */
    suggest_industry: LlmProviderId.nullable().default(null),
  }),
  /** The hub's model of each task; null when the hub has none (the task, routed to null, does not run). */
  hubModels: z.strictObject({
    classify: z.string().nullable(),
    detect: z.string().nullable(),
    score: z.string().nullable(),
    draft: z.string().nullable(),
    suggest_industry: z.string().nullable(),
  }),
});
export type LlmRouting = z.infer<typeof LlmRouting>;

export const LlmRoutingInput = LlmRouting.pick({ routes: true });
export type LlmRoutingInput = z.infer<typeof LlmRoutingInput>;

/**
 * `POST /api/w/:ws/llm/providers/:id/test` (`llm:manage`): one small JSON completion. A failed call
 * is a 200 with `ok: false`; the message never repeats the key.
 */
export const LlmTestResult = z.strictObject({
  ok: z.boolean(),
  latencyMs: z.number().int().min(0),
  errorCode: ErrorCode.nullable(),
  message: z.string().nullable(),
});
export type LlmTestResult = z.infer<typeof LlmTestResult>;
