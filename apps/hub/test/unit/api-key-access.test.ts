import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createApiKeyAccess } from '../../src/modules/identity/app/api-key-access.ts';
import type { TenantDb } from '../../src/platform/db/with-tenant.ts';
import type { Logger } from '../../src/platform/logger.ts';

function access(query: () => Promise<{ rows: unknown[] }>) {
  const error = vi.fn();
  const keys = createApiKeyAccess({ query } as unknown as pg.Pool, {} as TenantDb, { error } as unknown as Logger);
  return { keys, error };
}

describe('revoking the keys of a user whose password changed', () => {
  it('tries again after a passing database fault', async () => {
    const query = vi.fn<() => Promise<{ rows: unknown[] }>>().mockRejectedValueOnce(new Error('connection lost')).mockResolvedValue({ rows: [] });
    const { keys, error } = access(query);
    await keys.revokeAll('user-1', 'password_reset');
    expect(query).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });

  it('fails the reset and tells the operator whose keys still work when the fault stays', async () => {
    const { keys, error } = access(() => Promise.reject(new Error('connection lost')));
    await expect(keys.revokeAll('user-1', 'password_reset')).rejects.toThrow('connection lost');
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }), expect.any(String));
  });
});
