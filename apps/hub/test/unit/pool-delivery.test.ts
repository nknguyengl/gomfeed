import { describe, expect, it } from 'vitest';
import { PoolDelivery } from '../../src/modules/collect/app/pool-delivery.ts';
import type { LlmRouter } from '../../src/modules/llm/index.ts';
import type { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';

describe('PoolDelivery', () => {
  it('delivers nothing while the hub has no classify model', async () => {
    // No transaction is touched: the tenant frame would throw if it were.
    const tenant = {
      get tx(): never {
        throw new Error('no transaction expected');
      },
    } as unknown as TenantTx;
    const router = { forHub: () => null } as unknown as LlmRouter;
    expect(await new PoolDelivery(tenant, router).deliver()).toEqual({ delivered: false, fetched: 0, new: 0, updated: 0 });
  });
});
