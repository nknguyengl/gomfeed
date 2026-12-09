import { AsyncLocalStorage } from 'node:async_hooks';
import type { Tx } from './with-tenant.ts';

/**
 * The tenant transaction the current request or job runs in. Kept here, free of Nest, so that
 * `withTenant` can refuse to open a second transaction inside one (two connections per request)
 * and `TenantTx` can hand the transaction to services.
 */
export interface TenantFrame {
  workspaceId: string;
  tx: Tx;
  /** Work to start once the transaction has committed; only the request interceptor runs it. */
  afterCommit?: (() => void)[];
}

export const tenantFrame = new AsyncLocalStorage<TenantFrame>();
