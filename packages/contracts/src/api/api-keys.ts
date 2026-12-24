import { z } from 'zod';
import { ApiKeyId, MemberId } from '../ids.ts';
import { Timestamp } from './common.ts';

/**
 * What an API key may do, within the current role of the member who made it: `read` leads and
 * sources, `draft` change the text of a draft, `mark` a lead skipped or posted by hand (neither
 * can be undone).
 */
export const API_KEY_SCOPES = ['read', 'draft', 'mark'] as const;
export const ApiKeyScope = z.enum(API_KEY_SCOPES);
export type ApiKeyScope = z.infer<typeof ApiKeyScope>;

/** Working keys a member may hold in a workspace. */
export const API_KEYS_PER_MEMBER = 10;

/** Leads one key may mark in a day of the workspace's time zone: a mark cannot be undone. */
export const LEAD_MARKS_PER_DAY = 30;

const API_KEY_MAX_DAYS = 365;

/** Every key reads; the other scopes are asked for one by one. */
const Scopes = z
  .array(ApiKeyScope)
  .min(1)
  .max(API_KEY_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, 'scopes must not repeat')
  .refine((scopes) => scopes.includes('read'), 'every key has the read scope');

export const ApiKey = z.strictObject({
  id: ApiKeyId,
  name: z.string(),
  scopes: z.array(ApiKeyScope),
  /** The first characters of the key, to tell keys apart; not enough to use one. */
  hint: z.string(),
  memberId: MemberId,
  memberName: z.string(),
  /** The caller made this key. */
  mine: z.boolean(),
  createdAt: Timestamp,
  /** null: until it is revoked. An expired key stays listed until it is revoked. */
  expiresAt: Timestamp.nullable(),
  /** Accurate to the minute; null: never used. */
  lastUsedAt: Timestamp.nullable(),
});
export type ApiKey = z.infer<typeof ApiKey>;

/**
 * `GET /api/w/:ws/api-keys` (`workspace:read`): the caller's keys, newest first; with
 * `apiKey:manage` every member's. Revoked keys are not listed.
 */
export const ApiKeyList = z.strictObject({ items: z.array(ApiKey) });
export type ApiKeyList = z.infer<typeof ApiKeyList>;

/** `POST /api/w/:ws/api-keys` (`workspace:read`) → 201 `CreatedApiKey`; 409 `CONFLICT` at `API_KEYS_PER_MEMBER`. */
export const CreateApiKeyInput = z.strictObject({
  name: z.string().trim().min(1).max(80).refine((s) => !s.includes('\u0000'), 'Must not contain NUL characters'),
  scopes: Scopes.default(['read']),
  /** null: until it is revoked. */
  expiresInDays: z.number().int().min(1).max(API_KEY_MAX_DAYS).nullable(),
});
export type CreateApiKeyInput = z.infer<typeof CreateApiKeyInput>;

/** `secret` is the whole key (`gfk_…`), answered this once: the hub keeps only its hash. */
export const CreatedApiKey = z.strictObject({ key: ApiKey, secret: z.string() });
export type CreatedApiKey = z.infer<typeof CreatedApiKey>;

/**
 * `DELETE /api/w/:ws/api-keys/:id` (`workspace:read` for one's own key, `apiKey:manage` for any)
 * → 204. The key stops working at once; 404 for a key already revoked or not the caller's to see.
 */
