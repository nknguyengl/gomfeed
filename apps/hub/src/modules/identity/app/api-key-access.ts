import { setTimeout } from 'node:timers/promises';
import { ApiKeyScope } from '@gomfeed/contracts';
import { and, eq, lt, isNull, or, sql } from 'drizzle-orm';
import type pg from 'pg';
import { recordAudit } from '../../../platform/audit.ts';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import type { ApiKeyAuthenticator } from '../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../platform/rate-limiter.ts';
import { apiKeys } from '../schema.ts';
import { apiKeySecretMatches, parseApiKeyBearer } from './api-key-secret.ts';

/** Refused keys per client address and minute; a used-up address waits, its good keys included. */
export const API_KEY_FAILURES_PER_MINUTE = 30;
/** Requests one key may make per minute. */
export const API_KEY_REQUESTS_PER_MINUTE = 120;
const REVOKE_ATTEMPTS = 3;
const REVOKE_RETRY_MS = 200;

interface ApiKeyAuthRow {
  workspace_id: string;
  member_id: string;
  user_id: string;
  role: string;
  scopes: string[];
  secret_hash: string;
  stale: boolean;
}

/** How the user's password was replaced: with a reset link, or by the signed-in user. */
export type PasswordChange = 'password_reset' | 'password_changed';

export interface ApiKeyAccess {
  authenticate: ApiKeyAuthenticator;
  /** Revokes the user's keys in every workspace, each noted in its workspace's audit log. */
  revokeAll(userId: string, reason: PasswordChange): Promise<void>;
}

/**
 * API keys before any tenant is known, through the `lookup.*` definer functions. The row is read
 * at every request, so a revoked key, a member who left or a changed role counts at once.
 */
export function createApiKeyAccess(pool: pg.Pool, tenantDb: TenantDb, logger: Logger): ApiKeyAccess {
  const failures = new RateLimiter(API_KEY_FAILURES_PER_MINUTE);
  const requests = new RateLimiter(API_KEY_REQUESTS_PER_MINUTE);

  async function verify(authorization: string | undefined) {
    const bearer = parseApiKeyBearer(authorization);
    if (!bearer) return null;
    const { rows } = await pool.query<ApiKeyAuthRow>(
      'select workspace_id, member_id, user_id, role, scopes, secret_hash, stale from lookup.api_key_auth($1)',
      [bearer.keyId],
    );
    const row = rows[0];
    return row && apiKeySecretMatches(bearer.secret, row.secret_hash) ? { keyId: bearer.keyId, row } : null;
  }

  /**
   * The password is changed by the time this runs, and a reset link is used up: a passing database
   * fault must not leave the old keys working, so it is tried again before the request fails.
   */
  async function revokeKeys(userId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await pool.query<{ workspace_id: string; key_id: string }>('select workspace_id, key_id from lookup.revoke_user_api_keys($1)', [userId]);
      } catch (err) {
        if (attempt === REVOKE_ATTEMPTS) {
          logger.error({ err, userId }, 'could not revoke the API keys of a user whose password changed');
          throw err;
        }
        await setTimeout(REVOKE_RETRY_MS * attempt);
      }
    }
  }

  return {
    async authenticate({ headers, ip }) {
      if (failures.exhausted(ip)) throw new HubHttpError(429, 'RATE_LIMITED', 'Too many refused API keys from this address, retry in a minute');
      const verified = await verify(headers.authorization);
      if (!verified) {
        failures.take(ip);
        return null;
      }
      const { keyId, row } = verified;
      if (!requests.take(keyId)) throw new HubHttpError(429, 'RATE_LIMITED', 'This API key makes too many requests, retry in a minute');
      if (row.stale) {
        await tenantDb.withTenant(row.workspace_id, (tx) =>
          tx
            .update(apiKeys)
            .set({ lastUsedAt: sql`now()` })
            .where(and(eq(apiKeys.id, keyId), or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, sql`now() - interval '1 minute'`)))),
        );
      }
      return {
        keyId,
        workspaceId: row.workspace_id,
        memberId: row.member_id,
        userId: row.user_id,
        role: row.role,
        scopes: row.scopes.map((scope) => ApiKeyScope.parse(scope)),
      };
    },

    async revokeAll(userId, reason) {
      const { rows } = await revokeKeys(userId);
      for (const row of rows) {
        try {
          await tenantDb.withTenant(row.workspace_id, (tx) =>
            recordAudit(tx, {
              workspaceId: row.workspace_id,
              actor: { type: 'user', id: userId },
              action: 'api_key.revoked',
              target: row.key_id,
              metadata: { reason },
            }),
          );
        } catch (err) {
          // The keys are revoked already; a missing audit entry must not fail the request.
          logger.error({ err, workspaceId: row.workspace_id }, 'could not record a revoked API key in the audit log');
        }
      }
    },
  };
}
